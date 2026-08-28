# =============================================================
# import_10_wfair_template_accent_chair.ps1
# Phase D · Workflow 2 起点：Wayfair Accent Chair 模板 → template_versions / marketplace_fields
#
# 实测结构（7 个 sheet）：
#   "54 - Accent Chairs"  主 sheet，7 行表头，数据从第 8 行，134 列
#     行1 FIELD_KEY / 行2 GROUP / 行3 REQUIREMENT / 行4 DISPLAY_NAME /
#     行5 HELP / 行6 DATA_TYPE(格式提示) / 行7 DEFAULT(示例默认值)
#   Additional Cartons/Images/Videos/Documents/Chemicals  子 sheet，6 行表头，数据从第 7 行
#     （没有 DEFAULT 行）
#   Valid Values  参考 sheet：每列是一个受控词表，列头文本对应主/子 sheet 的 display_name
#     （可能带编号后缀，如 "Toxicity 1" -> "Toxicity"，需要去尾号匹配）
#
# 只做 Accent Chair 这一个类目，先把整条链路做实，其余类目复制这套脚本即可。
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\MP Templates Example\Wayfair\WFAIR_NewItemSetup_202607 - Accent Chair.xlsx"
$fileName = "WFAIR_NewItemSetup_202607 - Accent Chair.xlsx"

# -------------------------------------------------------------
# ① source_files
# -------------------------------------------------------------
Write-Host "=== source_files ===" -ForegroundColor Cyan
$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('MARKETPLACE_TEMPLATE', $(SqlStr $fileName), $(SqlStr $fileHash),
        'KNOWN', 'WFAIR_TEMPLATE_PARSER', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$sourceFileId = $r.data[0].id
Write-Host "source_files.id = $sourceFileId" -ForegroundColor Green

# -------------------------------------------------------------
# ② marketplace_id / marketplace_categories
# -------------------------------------------------------------
$sql = "select id from marketplaces where marketplace_code='WFAIR';"
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
$wfairId = $r.data[0].id

Write-Host "`n=== marketplace_categories ===" -ForegroundColor Cyan
$sql = @"
insert into marketplace_categories (marketplace_id, external_category_code, category_name, internal_category_code)
values ($(SqlStr $wfairId)::uuid, '54', 'Accent Chairs', 'UPH_ACCENT_CHAIR')
on conflict (marketplace_id, external_category_code, category_name) do update set internal_category_code = excluded.internal_category_code
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$categoryId = $r.data[0].id
Write-Host "marketplace_categories.id = $categoryId" -ForegroundColor Green

# -------------------------------------------------------------
# ③ template_versions
# -------------------------------------------------------------
Write-Host "`n=== template_versions ===" -ForegroundColor Cyan
$sheetDefs = @(
  @{ name = "54 - Accent Chairs";   role = "PRIMARY"; cardinality = "ONE_PER_ITEM";  data_start_row = 8; header_rows = 7; seq = 1 }
  @{ name = "Additional Cartons";   role = "CHILD";   cardinality = "MANY_PER_ITEM"; data_start_row = 7; header_rows = 6; seq = 2; link_field_key = "core::supplierPartNumber" }
  @{ name = "Additional Images";    role = "CHILD";   cardinality = "MANY_PER_ITEM"; data_start_row = 7; header_rows = 6; seq = 3; link_field_key = "core::supplierPartNumber" }
  @{ name = "Additional Videos";    role = "CHILD";   cardinality = "MANY_PER_ITEM"; data_start_row = 7; header_rows = 6; seq = 4; link_field_key = "core::supplierPartNumber" }
  @{ name = "Additional Documents"; role = "CHILD";   cardinality = "MANY_PER_ITEM"; data_start_row = 7; header_rows = 6; seq = 5; link_field_key = "core::supplierPartNumber" }
  @{ name = "Additional Chemicals"; role = "CHILD";   cardinality = "MANY_PER_ITEM"; data_start_row = 7; header_rows = 6; seq = 6; link_field_key = "core::supplierPartNumber" }
  @{ name = "Valid Values";         role = "REFERENCE"; cardinality = "N_A";          data_start_row = 2; header_rows = 1; seq = 90 }
)
$sheetsJson = ($sheetDefs | ConvertTo-Json -Compress -Depth 5)
$rowRoles = @{ "1"="FIELD_KEY"; "2"="GROUP"; "3"="REQUIREMENT"; "4"="DISPLAY_NAME"; "5"="HELP"; "6"="DATA_TYPE"; "7"="DEFAULT" }
$rowRolesJson = ($rowRoles | ConvertTo-Json -Compress)

$sql = @"
insert into template_versions
  (template_code, version, marketplace_id, marketplace_category_id, source_file_id, file_name,
   output_format, key_strategy, row_roles, sheets, parse_profile, status)
values
  ('WFAIR_ACCENT_CHAIR', 1, $(SqlStr $wfairId)::uuid, $(SqlStr $categoryId)::uuid, $(SqlStr $sourceFileId)::uuid, $(SqlStr $fileName),
   'XLSX', 'CODE_ROW', $(SqlStr $rowRolesJson)::jsonb, $(SqlStr $sheetsJson)::jsonb, 'WFAIR_TEMPLATE_PARSER', 'ACTIVE')
on conflict (template_code, version) do update set
  sheets = excluded.sheets, row_roles = excluded.row_roles, source_file_id = excluded.source_file_id
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
$templateVersionId = $r.data[0].id
Write-Host "template_versions.id = $templateVersionId" -ForegroundColor Green

# -------------------------------------------------------------
# ④ marketplace_fields · 逐 sheet 逐列镜像
# -------------------------------------------------------------
function Normalize-Requirement($raw) {
  switch ("$raw".Trim()) {
    "Required"     { return "MANDATORY" }
    "Conditional"  { return "CONDITIONAL" }
    "Recommended"  { return "RECOMMENDED" }
    "Additional"   { return "OPTIONAL" }
    default        { return $null }
  }
}
function Normalize-DataType($raw, $isMulti) {
  $r = "$raw".Trim()
  if ($r -match "^Yes or No") { return "BOOL" }
  if ($r -match "^(Select|Please choose)") { if ($isMulti) { return "MULTI_ENUM" } else { return "ENUM" } }
  if ($r -eq "Text") { return "TEXT" }
  if ($r -match "^(Number|Numeric)") { return "NUMBER" }
  return "TEXT"
}

$colLetterCache = @{}
function ColLetter($n) {
  if ($colLetterCache.ContainsKey($n)) { return $colLetterCache[$n] }
  $s = ""; $x = $n
  while ($x -gt 0) { $m = ($x - 1) % 26; $s = [char](65 + $m) + $s; $x = [int](($x - $m - 1) / 26) }
  $colLetterCache[$n] = $s
  return $s
}

$fieldRows = New-Object System.Collections.Generic.List[string]
$fieldCountBySheet = @{}
$displayNameIndex = @{}   # normalized display_name -> list of "sheet||col"

foreach ($sd in $sheetDefs) {
  if ($sd.role -eq "REFERENCE") { continue }
  $sheetName = $sd.name
  Write-Host "  解析 sheet: $sheetName" -ForegroundColor DarkCyan
  $rows = Read-XlsxSheet -Path $filePath -SheetName $sheetName
  $maxCol = 0
  foreach ($k in $rows[0].Keys) { if ($k -gt $maxCol) { $maxCol = $k } }

  $seenKey = @{}
  $n = 0
  for ($c = 1; $c -le $maxCol; $c++) {
    $fieldKey = "$($rows[0][$c])".Trim()
    if (-not $fieldKey) { continue }
    $n++

    $group        = "$($rows[1][$c])".Trim()
    $reqRaw       = "$($rows[2][$c])".Trim()
    $displayName  = "$($rows[3][$c])".Trim()
    $help         = "$($rows[4][$c])".Trim()
    $dtRaw        = "$($rows[5][$c])".Trim()
    $defaultVal   = if ($sd.header_rows -ge 7) { "$($rows[6][$c])".Trim() } else { $null }

    $isMulti = ($help -match "semicolon" -or $dtRaw -match "semicolon" -or $help -match "separate each value")
    $reqLevel = Normalize-Requirement $reqRaw
    $dataType = Normalize-DataType $dtRaw $isMulti

    if (-not $seenKey.ContainsKey($fieldKey)) { $seenKey[$fieldKey] = 0 }
    $seenKey[$fieldKey]++
    $instance = $seenKey[$fieldKey]

    $normDisplay = ($displayName -replace '\s+\d+$', '').Trim().ToLower()
    if ($normDisplay) {
      if (-not $displayNameIndex.ContainsKey($normDisplay)) { $displayNameIndex[$normDisplay] = New-Object System.Collections.Generic.List[string] }
      [void]$displayNameIndex[$normDisplay].Add("$sheetName||$c")
    }

    $fieldRows.Add(@"
($(SqlStr $templateVersionId)::uuid, $(SqlStr $wfairId)::uuid, $(SqlStr $categoryId)::uuid,
 $(SqlStr $sheetName), $c, $(SqlStr (ColLetter $c)),
 $(SqlStr $fieldKey), $instance,
 $(SqlStr $displayName), $(SqlStr $group), $(SqlStr $help),
 $(SqlStr $dtRaw), $(SqlStr $dataType),
 $(SqlStr $reqRaw), $(if ($reqLevel) { SqlStr $reqLevel } else { "NULL" }),
 $($isMulti.ToString().ToLower()), $(if ($isMulti) { "';'" } else { "NULL" }),
 $(SqlStr $defaultVal))
"@.Trim())
  }
  $fieldCountBySheet[$sheetName] = $n
  Write-Host "    -> $n 列"
}

Write-Host "`n共解析 $($fieldRows.Count) 个字段位置" -ForegroundColor Cyan

$batchSize = 80
$total = $fieldRows.Count
$inserted = 0
for ($x = 0; $x -lt $total; $x += $batchSize) {
  $chunk = $fieldRows.GetRange($x, [Math]::Min($batchSize, $total - $x))
  $sql = @"
insert into marketplace_fields
  (template_version_id, marketplace_id, marketplace_category_id,
   sheet_name, column_index, column_letter,
   field_key, field_instance,
   display_name, field_group, help_text,
   data_type_raw, data_type,
   requirement_raw, requirement_level,
   is_multi_value, value_delimiter,
   default_value)
select v.template_version_id, v.marketplace_id, v.marketplace_category_id,
       v.sheet_name, v.column_index, v.column_letter,
       v.field_key, v.field_instance,
       v.display_name, v.field_group, v.help_text,
       v.data_type_raw, v.data_type,
       v.requirement_raw, v.requirement_level,
       v.is_multi_value, v.value_delimiter,
       v.default_value
from (values $($chunk -join ",`n")) as v(
  template_version_id, marketplace_id, marketplace_category_id,
  sheet_name, column_index, column_letter,
  field_key, field_instance,
  display_name, field_group, help_text,
  data_type_raw, data_type,
  requirement_raw, requirement_level,
  is_multi_value, value_delimiter,
  default_value)
on conflict (template_version_id, sheet_name, column_index) do update set
  field_key = excluded.field_key, field_instance = excluded.field_instance,
  display_name = excluded.display_name, field_group = excluded.field_group, help_text = excluded.help_text,
  data_type_raw = excluded.data_type_raw, data_type = excluded.data_type,
  requirement_raw = excluded.requirement_raw, requirement_level = excluded.requirement_level,
  is_multi_value = excluded.is_multi_value, value_delimiter = excluded.value_delimiter,
  default_value = excluded.default_value;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "批次 $x 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  marketplace_fields: $inserted / $total"
}

# -------------------------------------------------------------
# ⑤ Valid Values -> allowed_values（按去尾号后的 display_name 匹配）
# -------------------------------------------------------------
Write-Host "`n=== Valid Values -> allowed_values ===" -ForegroundColor Cyan
$vv = Read-XlsxSheet -Path $filePath -SheetName "Valid Values"
$maxVvCol = 0
foreach ($k in $vv[0].Keys) { if ($k -gt $maxVvCol) { $maxVvCol = $k } }

$matched = 0; $unmatched = New-Object System.Collections.Generic.List[string]
for ($c = 1; $c -le $maxVvCol; $c++) {
  $header = "$($vv[0][$c])".Trim()
  if (-not $header) { continue }
  $values = New-Object System.Collections.Generic.List[string]
  for ($i = 1; $i -lt $vv.Count; $i++) {
    $v = "$($vv[$i][$c])".Trim()
    if ($v) { [void]$values.Add($v) }
  }
  if ($values.Count -eq 0) { continue }

  $key = $header.ToLower()
  if (-not $displayNameIndex.ContainsKey($key)) { [void]$unmatched.Add($header); continue }

  $valuesJson = ($values | ConvertTo-Json -Compress)
  foreach ($loc in $displayNameIndex[$key]) {
    $parts = $loc -split '\|\|'
    $sn = $parts[0]; $ci = $parts[1]
    $sql = @"
update marketplace_fields set allowed_values = $(SqlStr $valuesJson)::jsonb
where template_version_id = $(SqlStr $templateVersionId)::uuid and sheet_name = $(SqlStr $sn) and column_index = $ci;
"@
    $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
    if ($r.ok) { $matched++ }
  }
}
Write-Host "回填 allowed_values：$matched 个字段位置命中"
if ($unmatched.Count -gt 0) {
  Write-Host "Valid Values 里没找到对应字段的表头（不影响主流程，仅供后续人工核对）：" -ForegroundColor Yellow
  $unmatched | ForEach-Object { "  $_" }
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
Write-Host "template_version_id = $templateVersionId" -ForegroundColor Green
