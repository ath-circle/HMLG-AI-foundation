# =============================================================
# import_09_workflow1.ps1
# Phase C · Workflow 1：New Arrival → 批次 → batch_items
#   ① 建 batch（目标平台：Wayfair）
#   ② New Arrival 的 source_records（非 REPEAT_MARKER）→ batch_items
#   ③ 覆盖度校验：产品存在？MBS 数据齐？M 型套装组件全？属性有没有？
#   ④ 选品匹配：按 selection_rules 判定 ADD_ALL/DO_NOT_ADD/QUALIFIED_ONLY
#      QUALIFIED_ONLY 的具体条件判断（尺寸/包装/其他）本次不做自动判定，
#      统一先标 NEEDS_REVIEW 交人工——这是诚实的分工边界，不是漏做。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$sql = "select id from marketplaces where marketplace_code='WFAIR';"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$wfairId = $r.data[0].id

$sql = "select id from source_files where source_type='NEW_ARRIVAL' order by uploaded_at desc limit 1;"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "找不到 NEW_ARRIVAL 源文件" -ForegroundColor Red; exit 1 }
$sourceFileId = $r.data[0].id

# -------------------------------------------------------------
# ① 建批次
# -------------------------------------------------------------
Write-Host "=== 建批次 ===" -ForegroundColor Cyan
$batchCode = "WFAIR-NL-" + (Get-Date -Format "yyyyMMdd-HHmmss")
$sql = @"
insert into batches (batch_code, batch_type, marketplace_id, new_arrival_source_file_id, status, current_stage, config_snapshot)
values ($(SqlStr $batchCode), 'NEW_LISTING', $(SqlStr $wfairId)::uuid, $(SqlStr $sourceFileId)::uuid,
        'IN_PROGRESS', 'WF1_VALIDATE',
        jsonb_build_object('selection_rules','HOMELEGANCE_SELECTION_GUIDE_v1'))
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$batchId = $r.data[0].id
Write-Host "batch_code=$batchCode  batch_id=$batchId" -ForegroundColor Green

# -------------------------------------------------------------
# ② New Arrival source_records → batch_items
# -------------------------------------------------------------
Write-Host "`n=== 生成 batch_items ===" -ForegroundColor Cyan
$sql = @"
insert into batch_items
  (batch_id, source_record_id, model_number, product_id, product_data_version,
   master_number, item_role, internal_category_code,
   product_info_status, catalog_model_status, catalog_master_status, attribute_status,
   workflow1_status)
select
  $(SqlStr $batchId)::uuid, sr.id, sr.model_number, p.id, p.data_version,
  null, p.mbs_type, p.internal_category_code,
  case when p.id is not null then 'FOUND' else 'MISSING' end,
  case when p.mbs_type is not null then 'FOUND' else 'MISSING' end,
  case when p.mbs_type = 'M' then
         case when exists(select 1 from product_relations rel where rel.parent_product_id = p.id) then 'FOUND' else 'MISSING' end
       else 'N/A' end,
  case when exists(select 1 from product_attributes a where a.product_id = p.id) then 'FOUND' else 'MISSING' end,
  case
    when p.id is null then 'BLOCKED'
    when p.mbs_type = 'M' and not exists(select 1 from product_relations rel where rel.parent_product_id = p.id) then 'BLOCKED'
    else 'VALIDATED'
  end
from source_records sr
left join product_info_master p on p.model_number = sr.model_number
where sr.source_file_id = $(SqlStr $sourceFileId)::uuid
  and sr.block_role <> 'REPEAT_MARKER';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ③ 写 batch_issues（覆盖度问题）
# -------------------------------------------------------------
Write-Host "`n=== 记录覆盖度异常 ===" -ForegroundColor Cyan
$sql = @"
insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
select $(SqlStr $batchId)::uuid, bi.id, 'WF1', 'MODEL_NOT_IN_CATALOG', 'BLOCKING',
       '型号 ' || bi.model_number || ' 在 product_info_master 里找不到，需要先跑 Workflow 0 补数据'
from batch_items bi
where bi.batch_id = $(SqlStr $batchId)::uuid and bi.product_info_status = 'MISSING';

insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
select $(SqlStr $batchId)::uuid, bi.id, 'WF1', 'CATALOG_MASTER_MISSING', 'BLOCKING',
       '型号 ' || bi.model_number || ' 是套装(M)，但在 product_relations 里找不到组件展开'
from batch_items bi
where bi.batch_id = $(SqlStr $batchId)::uuid and bi.item_role = 'M' and bi.catalog_master_status = 'MISSING';
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ④ 选品匹配
# 通过 category_crosswalk 把 internal_category_code 翻回 (internal_category, internal_item_type)
# 文本对，再去匹配 selection_rules。
# -------------------------------------------------------------
Write-Host "`n=== 选品规则匹配 ===" -ForegroundColor Cyan
$sql = @"
with cw as (
  select distinct internal_category_code, internal_category, internal_item_type
  from category_crosswalk where internal_category_code is not null and internal_category is not null
),
matched as (
  select bi.id as batch_item_id, sr.id as rule_id, sr.selection_mode
  from batch_items bi
  join cw on cw.internal_category_code = bi.internal_category_code
  join selection_rules sr
       on sr.marketplace_id = (select marketplace_id from batches where id = bi.batch_id)
      and sr.internal_category = cw.internal_category
      and sr.internal_item_type = cw.internal_item_type
      and sr.status = 'ACTIVE'
  where bi.batch_id = $(SqlStr $batchId)::uuid
    and bi.workflow1_status = 'VALIDATED'
)
update batch_items bi set
  selection_rule_id = m.rule_id,
  selection_result = case m.selection_mode
    when 'ADD_ALL' then 'SELECTED'
    when 'DO_NOT_ADD' then 'NOT_SELECTED'
    when 'QUALIFIED_ONLY' then 'NEEDS_REVIEW'
  end
from matched m
where bi.id = m.batch_item_id;

-- 没匹配上规则的（分类没对齐，或该分类不在选品指南里）标记待人工判断
update batch_items set selection_result = 'NEEDS_REVIEW'
where batch_id = $(SqlStr $batchId)::uuid and workflow1_status = 'VALIDATED' and selection_result is null;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# 没匹配到规则的，补一条诊断 issue（区分"完全没匹配"和"QUALIFIED_ONLY 需要人工"）
$sql = @"
insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
select $(SqlStr $batchId)::uuid, bi.id, 'WF1', 'SELECTION_RULE_NOT_FOUND', 'WARNING',
       '型号 ' || bi.model_number || '（分类码 ' || coalesce(bi.internal_category_code,'(空)') || '）没有匹配到任何选品规则'
from batch_items bi
where bi.batch_id = $(SqlStr $batchId)::uuid and bi.workflow1_status='VALIDATED'
  and bi.selection_result = 'NEEDS_REVIEW' and bi.selection_rule_id is null;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap

# -------------------------------------------------------------
# ⑤ 汇总
# -------------------------------------------------------------
Write-Host "`n=== 批次汇总 ===" -ForegroundColor Cyan
$sumSql = @"
select
  count(*) as total,
  count(*) filter (where workflow1_status='BLOCKED') as blocked,
  count(*) filter (where workflow1_status='VALIDATED') as validated,
  count(*) filter (where selection_result='SELECTED') as selected,
  count(*) filter (where selection_result='NOT_SELECTED') as not_selected,
  count(*) filter (where selection_result='NEEDS_REVIEW') as needs_review
from batch_items where batch_id = $(SqlStr $batchId)::uuid;
"@
$r = Invoke-SbSql -SqlText $sumSql -EnvMap $envMap
if ($r.ok) { $r.data[0] | ConvertTo-Json }

$updSql = @"
update batches set
  item_count = (select count(*) from batch_items where batch_id=$(SqlStr $batchId)::uuid),
  selected_count = (select count(*) from batch_items where batch_id=$(SqlStr $batchId)::uuid and selection_result='SELECTED'),
  error_count = (select count(*) from batch_items where batch_id=$(SqlStr $batchId)::uuid and workflow1_status='BLOCKED'),
  current_stage = 'WF1_REVIEW', updated_at = now()
where id = $(SqlStr $batchId)::uuid;
"@
Invoke-SbSql -SqlText $updSql -EnvMap $envMap | Out-Null

Write-Host "`n=== 完成 ===" -ForegroundColor Green
Write-Host "batch_id = $batchId" -ForegroundColor Green
