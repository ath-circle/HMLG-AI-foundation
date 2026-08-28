# =============================================================
# import_12_wfair_execute_accent_chair_pilot.ps1
# Phase D · Workflow 2 收尾：对一个真实产品(4208GRN-1)实际跑一遍
#   effective_mapping_rules() -> batch_field_values
#
# 这是一次性的「手工执行器」，不是可复用的通用引擎（那是更大的工作量，
# 留给下一步）。目的是证明 mapping_rules 这套配置本身描述得对：
# 拿真实产品事实按规则跑一遍，能产出跟真实 Excel 格子完全对应的值，
# 并且每个值都能靠 mapping_rule_id 追溯回是哪条规则算出来的。
# GENERATED（Marketing Copy）不实际调 LLM API，跳过并记一条 issue，
# 不编造文案。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$batchItemId  = "ed04497b-a64c-4d3e-ad50-263081aae0e6"   # 4208GRN-1 在 Phase C 批次里的 batch_item
$productId    = "c7fdf8e2-b456-4bc9-a93f-6d376887aa80"
$templateVersionId = "e195bc1a-1630-4e22-b139-009ff953dc3c"
$mappingSetId = "859c133d-91bc-4c2f-875c-209e0e728552"
$batchId      = "c12dde7c-3136-41bd-9b6e-4a9021f0b8c8"

# -------------------------------------------------------------
# ① 打上接触点②③（batch_item 记录这次用的模板版本 + 映射集）
# -------------------------------------------------------------
Write-Host "=== 更新 batch_item 的模板/映射版本 ===" -ForegroundColor Cyan
$sql = @"
update batch_items set template_version_id = $(SqlStr $templateVersionId)::uuid, mapping_set_id = $(SqlStr $mappingSetId)::uuid
where id = $(SqlStr $batchItemId)::uuid;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "完成" -ForegroundColor Green

# -------------------------------------------------------------
# ② 拉真实产品事实
# -------------------------------------------------------------
Write-Host "`n=== 拉产品事实 ===" -ForegroundColor Cyan
$sql = @"
select model_number, description, long_description, collection_name, product_type,
       fabric_color, fabric_content, fabric_type, country_of_origin,
       cbf, gross_weight, net_weight, setup_size_raw, carton_dimension_raw, features
from product_info_master where id = $(SqlStr $productId)::uuid;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok -or $r.data.Count -eq 0) { Write-Host "取不到产品：$($r.error)" -ForegroundColor Red; exit 1 }
$masterRow = $r.data[0]

$sql = @"
select cf.field_code, coalesce(a.value_text, a.value_number::text) as v
from product_attributes a join canonical_fields cf on cf.id = a.canonical_field_id
where a.product_id = $(SqlStr $productId)::uuid;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$attrFacts = @{}
foreach ($row in $r.data) { $attrFacts[$row.field_code] = $row.v }

$sql = @"
select source_url, sequence_no from product_assets
where product_id = $(SqlStr $productId)::uuid and asset_type = 'PRODUCT'
order by sequence_no;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$assets = $r.data
Write-Host "主档字段 + $($attrFacts.Count) 个属性 + $($assets.Count) 张图片"

function GetFact($fieldCode) {
  if ($masterRow.PSObject.Properties.Name -contains $fieldCode) { return $masterRow.$fieldCode }
  if ($attrFacts.ContainsKey($fieldCode)) { return $attrFacts[$fieldCode] }
  return $null
}

# -------------------------------------------------------------
# ③ 拉 effective_mapping_rules + marketplace_fields 位置索引
# -------------------------------------------------------------
Write-Host "`n=== 拉规则 ===" -ForegroundColor Cyan
$sql = "select * from effective_mapping_rules('$mappingSetId') order by sequence_no;"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$rules = $r.data
Write-Host "$($rules.Count) 条生效规则"

# sheet 逻辑名 -> 物理 sheet_name（PRIMARY 需要从 template_versions.sheets 解出真实名字）
$sql = "select sheets from template_versions where id = '$templateVersionId';"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$sheetDefs = $r.data[0].sheets
$primarySheetName = ($sheetDefs | Where-Object { $_.role -eq "PRIMARY" })[0].name
function ResolveSheet($targetSheet) { if ($targetSheet -eq "PRIMARY") { return $primarySheetName } else { return $targetSheet } }

$sql = "select id, sheet_name, column_index, field_key, field_instance, data_type from marketplace_fields where template_version_id = '$templateVersionId';"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$fieldIndex = @{}
foreach ($f in $r.data) { $fieldIndex["$($f.sheet_name)||$($f.field_key)||$($f.field_instance)"] = $f }

# -------------------------------------------------------------
# ④ 逐条规则套用变换，攒批量 INSERT
# -------------------------------------------------------------
Write-Host "`n=== 执行映射 ===" -ForegroundColor Cyan
$valueRows = New-Object System.Collections.Generic.List[string]
$skippedGenerated = New-Object System.Collections.Generic.List[string]
$unresolved = New-Object System.Collections.Generic.List[string]

foreach ($rule in $rules) {
  $sheetName = ResolveSheet $rule.target_sheet
  $sourceRefs = @($rule.source_refs)

  if ($rule.source_type -eq "GENERATED") {
    [void]$skippedGenerated.Add("$($rule.target_field_key) (prompt=$($rule.prompt_version_id))")
    continue
  }

  if ($rule.source_type -eq "ASSET") {
    $expand = $rule.expand_config
    if (-not $expand) {
      # 单值：主图
      if ($assets.Count -eq 0) { continue }
      $mf = $fieldIndex["$sheetName||$($rule.target_field_key)||$($rule.target_field_instance)"]
      if (-not $mf) { [void]$unresolved.Add("$sheetName/$($rule.target_field_key)"); continue }
      $val = $assets[0].source_url
      $factsJson = (@{ asset_seq = $assets[0].sequence_no } | ConvertTo-Json -Compress)
      $valueRows.Add(@"
($(SqlStr $batchItemId)::uuid, $(SqlStr $mf.id)::uuid, $(SqlStr $rule.rule_id)::uuid,
 $(SqlStr $sheetName), 0, $($rule.target_field_instance), 'ASSET',
 $(SqlStr $factsJson)::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr $val))
"@.Trim())
    } else {
      $skip = if ($expand.skip) { [int]$expand.skip } else { 0 }
      $max  = if ($expand.max)  { [int]$expand.max }  else { 999 }
      $slice = $assets | Select-Object -Skip $skip -First $max
      $rowIdx = 0
      foreach ($a in $slice) {
        $mf = $fieldIndex["$sheetName||$($rule.target_field_key)||$($rule.target_field_instance)"]
        if (-not $mf) { [void]$unresolved.Add("$sheetName/$($rule.target_field_key)"); $rowIdx++; continue }
        $val = $a.source_url
        $factsJson = (@{ asset_seq = $a.sequence_no } | ConvertTo-Json -Compress)
        $valueRows.Add(@"
($(SqlStr $batchItemId)::uuid, $(SqlStr $mf.id)::uuid, $(SqlStr $rule.rule_id)::uuid,
 $(SqlStr $sheetName), $rowIdx, $($rule.target_field_instance), 'ASSET',
 $(SqlStr $factsJson)::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr $val))
"@.Trim())
        $rowIdx++
      }
    }
    continue
  }

  if ($rule.source_type -eq "CANONICAL" -and $rule.target_field_key -eq "core::supplierPartNumber" -and $rule.expand_config) {
    # Additional Images 行上的 link 字段：跟着图片行数重复
    $expand = $rule.expand_config
    $skip = if ($expand.skip) { [int]$expand.skip } else { 0 }
    $max  = if ($expand.max)  { [int]$expand.max }  else { 999 }
    $slice = $assets | Select-Object -Skip $skip -First $max
    $mf = $fieldIndex["$sheetName||$($rule.target_field_key)||$($rule.target_field_instance)"]
    if (-not $mf) { [void]$unresolved.Add("$sheetName/$($rule.target_field_key)"); continue }
    $val = $masterRow.model_number
    for ($rowIdx = 0; $rowIdx -lt $slice.Count; $rowIdx++) {
      $factsJson = (@{ model_number = $val } | ConvertTo-Json -Compress)
      $valueRows.Add(@"
($(SqlStr $batchItemId)::uuid, $(SqlStr $mf.id)::uuid, $(SqlStr $rule.rule_id)::uuid,
 $(SqlStr $sheetName), $rowIdx, $($rule.target_field_instance), 'CANONICAL',
 $(SqlStr $factsJson)::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr ($val | ConvertTo-Json -Compress))::jsonb, $(SqlStr $val))
"@.Trim())
    }
    continue
  }

  # 普通单行字段：STATIC / CANONICAL(PASSTHROUGH/TEXT_TEMPLATE/REGEX_EXTRACT/LOOKUP/SPLIT_TO_SLOTS)
  $mf = $fieldIndex["$sheetName||$($rule.target_field_key)||$($rule.target_field_instance)"]
  if (-not $mf) { [void]$unresolved.Add("$sheetName/$($rule.target_field_key)"); continue }

  $facts = @{}
  foreach ($ref in $sourceRefs) { $facts[$ref] = GetFact $ref }
  $val = $null
  $blocked = $false
  $blockReason = $null

  switch ($rule.source_type) {
    "STATIC" { $val = $rule.static_value }
    "CANONICAL" {
      switch ($rule.transform_code) {
        "PASSTHROUGH" { $val = $facts[$sourceRefs[0]] }
        "TEXT_TEMPLATE" {
          $tpl = $rule.transform_config.template
          $val = $tpl
          foreach ($k in $facts.Keys) { $val = $val -replace [regex]::Escape("{$k}"), "$($facts[$k])" }
        }
        "REGEX_EXTRACT" {
          $pattern = $rule.transform_config.pattern
          $group = [int]$rule.transform_config.group
          $src = "$($facts[$sourceRefs[0]])"
          $m = [regex]::Match($src, $pattern)
          if ($m.Success) { $val = $m.Groups[$group].Value } else { $blocked = $true; $blockReason = "REGEX_NO_MATCH: $src vs $pattern" }
        }
        "SPLIT_TO_SLOTS" {
          $idx = [int]$rule.transform_config.index
          $arr = $facts[$sourceRefs[0]]
          if ($arr -is [System.Array] -and $idx -lt $arr.Count) { $val = $arr[$idx] }
          else { $blocked = $true; $blockReason = "SLOT_$idx empty" }
        }
        "LOOKUP" {
          $raw = "$($facts[$sourceRefs[0]])"
          $sqlVm = "select target_value from value_mappings where mapping_set_id = '$mappingSetId' and target_field_key = $(SqlStr $rule.target_field_key) and source_value = $(SqlStr $raw) and active limit 1;"
          $rvm = Invoke-SbSql -SqlText $sqlVm -EnvMap $envMap
          if ($rvm.ok -and $rvm.data.Count -gt 0) { $val = $rvm.data[0].target_value }
          else { $blocked = $true; $blockReason = "VALUE_UNMAPPED: $raw" }
        }
        default { $blocked = $true; $blockReason = "unsupported transform $($rule.transform_code)" }
      }
    }
  }

  if ($blocked) {
    [void]$unresolved.Add("$sheetName/$($rule.target_field_key) -> $blockReason")
    continue
  }

  $valueType = if ($rule.source_type -eq "STATIC") { "STATIC" } elseif ($rule.transform_code -eq "PASSTHROUGH") { "CANONICAL" } else { "COMPUTED" }
  $factsJson = ($facts | ConvertTo-Json -Compress -Depth 5)
  $valJson = ("$val" | ConvertTo-Json -Compress)
  $valueRows.Add(@"
($(SqlStr $batchItemId)::uuid, $(SqlStr $mf.id)::uuid, $(SqlStr $rule.rule_id)::uuid,
 $(SqlStr $sheetName), 0, $($rule.target_field_instance), $(SqlStr $valueType),
 $(SqlStr $factsJson)::jsonb, $(SqlStr $valJson)::jsonb, $(SqlStr $valJson)::jsonb, $(SqlStr "$val"))
"@.Trim())
}

Write-Host "算出 $($valueRows.Count) 个值，跳过 GENERATED $($skippedGenerated.Count) 个，无法解析 $($unresolved.Count) 个"
if ($unresolved.Count -gt 0) { $unresolved | ForEach-Object { "  未解析: $_" } }

# -------------------------------------------------------------
# ⑤ 写 batch_field_values
# -------------------------------------------------------------
Write-Host "`n=== 写入 batch_field_values ===" -ForegroundColor Cyan
$batchSize = 40
for ($x = 0; $x -lt $valueRows.Count; $x += $batchSize) {
  $chunk = $valueRows.GetRange($x, [Math]::Min($batchSize, $valueRows.Count - $x))
  $sql = @"
insert into batch_field_values
  (batch_item_id, marketplace_field_id, mapping_rule_id,
   sheet_key, row_index, field_instance, value_type,
   source_facts, system_value, final_value, export_text)
values $($chunk -join ",`n")
on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id) do update set
  mapping_rule_id = excluded.mapping_rule_id, value_type = excluded.value_type,
  source_facts = excluded.source_facts, system_value = excluded.system_value,
  final_value = excluded.final_value, export_text = excluded.export_text;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "批次 $x 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  Write-Host "  写入 $([Math]::Min($x+$batchSize,$valueRows.Count)) / $($valueRows.Count)"
}

# -------------------------------------------------------------
# ⑥ GENERATED 字段的诚实占位 issue
# -------------------------------------------------------------
if ($skippedGenerated.Count -gt 0) {
  $sql = @"
insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
values ($(SqlStr $batchId)::uuid, $(SqlStr $batchItemId)::uuid, 'WF2', 'AI_GENERATION_PENDING', 'INFO',
        'Marketing Copy 等 GENERATED 字段本次未实际调用 LLM API，规则已接线（prompt_versions 已建），等 Phase E 接入真实调用');
"@
  Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null
}

$sql = "update batch_items set workflow2_status = 'NEEDS_REVIEW' where id = $(SqlStr $batchItemId)::uuid;"
Invoke-SbSql -SqlText $sql -EnvMap $envMap | Out-Null

Write-Host "`n=== 完成 ===" -ForegroundColor Green
