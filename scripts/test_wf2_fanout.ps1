# =============================================================
# test_wf2_fanout.ps1
# 用一份「模拟 LLM 返回」验证 wf2_write_result 的扇出逻辑。
# 不需要 API Key —— LLM 调用是标准 HTTP，真正需要验证的是
# output_path 解析、字段解析、upsert 与人工覆盖保护。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$r = Invoke-SbSql -SqlText "select id from batches where batch_code like 'TEST-WF2-%' order by created_at desc limit 1;" -EnvMap $envMap
$batchId = $r.data[0].id
Write-Host "batch_id = $batchId" -ForegroundColor Cyan

$r = Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $batchId)::uuid, 1) as p;" -EnvMap $envMap
$item = $r.data[0].p[0]
if (-not $item) { Write-Host "没有待生成条目" -ForegroundColor Yellow; exit 0 }
Write-Host "测试条目: $($item.model_number)  ($($item.batch_item_id))" -ForegroundColor Cyan

# 模拟一份符合 output_schema 的返回
$mock = @{
  product_name    = "Lavon Dark Gray Velvet 360-Degree Swivel Accent Chair"
  product_description = "MOCK romance copy paragraph one.`n`nMOCK paragraph two."
  feature_bullets = @(
    "MOCK bullet 1 - seat height 18.5 in",
    "MOCK bullet 2 - velvet upholstery",
    "MOCK bullet 3 - 300 lb weight capacity",
    "MOCK bullet 4 - 360-degree swivel",
    "MOCK bullet 5 - assembly required"
  )
} | ConvertTo-Json -Depth 6 -Compress

Write-Host ""
Write-Host "=== 第一次写入 ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'MOCK RAW OUTPUT'), $(SqlStr $mock)::jsonb) as written;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  写入 $($r.data[0].written) 个字段值" -ForegroundColor Green

Write-Host ""
Write-Host "=== 落库结果（7 个字段应各就各位） ===" -ForegroundColor Cyan
$sql = @"
select mf.column_index, mf.display_name, bfv.export_text, bfv.qa_status,
       pv.prompt_code, pv.version
from batch_field_values bfv
join marketplace_fields mf on mf.id = bfv.marketplace_field_id
left join prompt_versions pv on pv.id = bfv.prompt_version_id
where bfv.batch_item_id = $(SqlStr $item.batch_item_id)::uuid
order by mf.column_index;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  $r.data | ForEach-Object {
    "  c$($_.column_index) $($_.display_name)".PadRight(30) + " = $($_.export_text)"
  }
} else { Write-Host $r.error -ForegroundColor Red }

Write-Host ""
Write-Host "=== 模拟人工覆盖 Product Name ===" -ForegroundColor Cyan
$sql = @"
update batch_field_values
set override_value = '"HUMAN EDITED NAME"'::jsonb,
    final_value    = '"HUMAN EDITED NAME"'::jsonb,
    export_text    = 'HUMAN EDITED NAME',
    user_decision  = 'OVERRIDE'
where batch_item_id = $(SqlStr $item.batch_item_id)::uuid
  and marketplace_field_id = (select id from marketplace_fields where field_key='core::productName' limit 1);
"@
Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null
Write-Host "  已覆盖" -ForegroundColor Green

Write-Host ""
Write-Host "=== 重跑生成（改一下 mock 值），验证不会覆盖人工修改 ===" -ForegroundColor Cyan
# 条目已是 GENERATED，wf2_next_items 不会再返回它；直接再调一次 write_result
$mock2 = @{
  product_name    = "REGENERATED NAME - SHOULD NOT WIN"
  product_description = "REGENERATED romance - should replace (no override)"
  feature_bullets = @("REGEN 1","REGEN 2","REGEN 3","REGEN 4","REGEN 5")
} | ConvertTo-Json -Depth 6 -Compress

$r = Invoke-SbSql -SqlText "select wf2_write_result($(SqlStr $item.batch_item_id)::uuid, $(SqlStr 'MOCK RAW 2'), $(SqlStr $mock2)::jsonb) as written;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  重写 $($r.data[0].written) 个字段值"

Write-Host ""
Write-Host "=== 验收：人工值保住了吗？ ===" -ForegroundColor Cyan
$sql = @"
select mf.display_name,
       bfv.export_text as final_shown,
       bfv.system_value #>> '{}' as ai_value,
       bfv.override_value #>> '{}' as human_value,
       bfv.user_decision
from batch_field_values bfv
join marketplace_fields mf on mf.id = bfv.marketplace_field_id
where bfv.batch_item_id = $(SqlStr $item.batch_item_id)::uuid
  and mf.field_key in ('core::productName','featureDescription::romanceCopy')
order by mf.column_index;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) { $r.data | ConvertTo-Json -Depth 4 } else { Write-Host $r.error -ForegroundColor Red }

Write-Host ""
Write-Host "=== batch_items.ai_responses 留档 ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select workflow2_status, ai_responses->>'last_raw' as last_raw from batch_items where id=$(SqlStr $item.batch_item_id)::uuid;" -EnvMap $envMap
if ($r.ok) { $r.data | ConvertTo-Json } else { Write-Host $r.error -ForegroundColor Red }
