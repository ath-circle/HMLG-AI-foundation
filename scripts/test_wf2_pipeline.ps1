# =============================================================
# test_wf2_pipeline.ps1
# 不经过 Edge Function，直接验证 wf2_* 三个函数。
# 重点看：事实白名单有没有真的挡住 pi_extra、EAV 属性有没有进来、
#        规则有没有解析到正确的模板字段。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

Write-Host "=== 找几个 Accent Chair 型号做样本 ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select model_number from product_info_master where internal_category_code='UPH_ACCENT_CHAIR' and long_description is not null order by model_number limit 3;" -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
$models = $r.data | ForEach-Object { $_.model_number }
$models | ForEach-Object { "  $_" }

# 故意混一个不存在的型号，验证 Situation 2
$models += "FAKE-NOT-EXIST-1"
Write-Host "  FAKE-NOT-EXIST-1  (故意加的，验证 Product Not Found)" -ForegroundColor Yellow

$modelArray = "array[" + (($models | ForEach-Object { SqlStr $_ }) -join ",") + "]::text[]"
$batchCode = "TEST-WF2-" + (Get-Date -Format "yyyyMMdd-HHmmss")

Write-Host ""
Write-Host "=== wf2_prepare_batch ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select wf2_prepare_batch($(SqlStr $batchCode), 'WFAIR', $modelArray) as batch_id;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$batchId = $r.data[0].batch_id
Write-Host "  batch_id = $batchId" -ForegroundColor Green

Write-Host ""
Write-Host "=== 条目状态 ===" -ForegroundColor Cyan
$sql = @"
select bi.model_number, bi.workflow2_status, bi.item_role, bi.internal_category_code,
       ms.mapping_code, tv.template_code,
       bi.product_info_status, bi.attribute_status
from batch_items bi
left join mapping_sets ms on ms.id = bi.mapping_set_id
left join template_versions tv on tv.id = bi.template_version_id
where bi.batch_id = $(SqlStr $batchId)::uuid
order by bi.model_number;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  $r.data | ForEach-Object {
    "  $($_.model_number)".PadRight(20) + " wf2=$($_.workflow2_status)".PadRight(18) +
    " set=$($_.mapping_code)".PadRight(22) + " tpl=$($_.template_code)"
  }
} else { Write-Host $r.error -ForegroundColor Red }

Write-Host ""
Write-Host "=== wf2_next_items (limit 1) ===" -ForegroundColor Cyan
$r = Invoke-SbSql -SqlText "select wf2_next_items($(SqlStr $batchId)::uuid, 1) as payload;" -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$payload = $r.data[0].payload
$payload | ConvertTo-Json -Depth 8

Write-Host ""
Write-Host "=== 白名单验收 ===" -ForegroundColor Cyan
$sql = @"
with ctx as (select wf2_next_items($(SqlStr $batchId)::uuid, 1) -> 0 as item)
select
  (select count(*) from jsonb_object_keys((select item->'facts' from ctx))) as fact_keys,
  (select count(*) from jsonb_object_keys((select item->'attributes' from ctx))) as attr_keys,
  ((select item->'facts' from ctx) ? 'additional_product_info') as leaked_pi_extra,
  ((select item->'facts' from ctx) ? 'internal_only_info')      as leaked_internal,
  ((select item->'facts' from ctx) ? 'long_description')        as has_long_desc,
  ((select item->'facts' from ctx) ? 'features')                as has_features,
  (select item->'has_required_facts' from ctx)                  as has_required,
  (select jsonb_array_length(item->'rules') from ctx)           as rule_count;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) { $r.data[0] | ConvertTo-Json } else { Write-Host $r.error -ForegroundColor Red }

Write-Host ""
Write-Host "batch_id 供后续测试: $batchId" -ForegroundColor Yellow
