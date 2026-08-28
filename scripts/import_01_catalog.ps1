# =============================================================
# import_01_catalog.ps1
# Workflow 0 · Phase A.1 · Website Export → Catalog sheet
#   → source_files / product_info_master / product_identifiers(UPC)
#   → product_attributes（解析 Additional Dimension 1-10 + Feature 里的承重/组装/旋转）
#
# 用法：
#   .\import_01_catalog.ps1                 完整跑（4938 行）
#   .\import_01_catalog.ps1 -Limit 20       只跑前 20 行，用于验证 SQL 正确性
# =============================================================
param(
  [int]$Limit = 0,
  [int]$BatchSize = 200
)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\Export Product Download Sheet(from website dashboard).xlsx"
if (-not (Test-Path $filePath)) { throw "找不到文件：$filePath" }

Write-Host "=== 读取 Catalog sheet ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Catalog"
$sortedRowNums = $rows.Keys 2>$null   # not used; $rows is List, index 0-based by add order matching sheet row order
$headerMap = Get-HeaderMap -Rows $rows -HeaderRowIndex 0
Write-Host "总行数（含表头）：$($rows.Count)　字段数：$($headerMap.Count)"

# -------------------------------------------------------------
# 标签别名字典：镜像 11_seed.sql 里已经种进数据库的那 24 条
# -------------------------------------------------------------
$aliasMap = @{
  "seat height"                          = @{ code = "seat_height";              unit = "in" }
  "seat depth"                           = @{ code = "seat_depth";               unit = "in" }
  "seat width"                           = @{ code = "seat_width";               unit = "in" }
  "seat length"                          = @{ code = "seat_width";               unit = "in" }
  "arm height"                           = @{ code = "arm_height";               unit = "in" }
  "arm width"                            = @{ code = "arm_width";                unit = "in" }
  "doorway width"                        = @{ code = "doorway_width";            unit = "in" }
  "leg height"                           = @{ code = "leg_height";               unit = "in" }
  "headboard width"                      = @{ code = "headboard_width";          unit = "in" }
  "headboard height"                     = @{ code = "headboard_height";         unit = "in" }
  "footboard width"                      = @{ code = "footboard_width";          unit = "in" }
  "footboard height"                     = @{ code = "footboard_height";         unit = "in" }
  "rail to floor"                        = @{ code = "rail_to_floor";            unit = "in" }
  "drawer interior"                      = @{ code = "drawer_interior";          unit = "in" }
  "shelf interior"                       = @{ code = "shelf_interior";           unit = "in" }
  "weight capacity"                      = @{ code = "weight_capacity";          unit = "lb" }
  "weight capacity/seat"                 = @{ code = "weight_capacity";          unit = "lb" }
  "required back clearance to recline"   = @{ code = "required_back_clearance";  unit = "in" }
  "fully reclined length"                = @{ code = "fully_reclined_length";    unit = "in" }
  "fully reclined height"                = @{ code = "fully_reclined_height";    unit = "in" }
  "pillow dimension"                     = @{ code = "pillow_dimension";         unit = "in" }
  "pillow dimensions"                    = @{ code = "pillow_dimension";         unit = "in" }
  "apron to floor"                       = @{ code = "rail_to_floor";            unit = "in" }
  "floor to apron"                       = @{ code = "rail_to_floor";            unit = "in" }
  "distance between legs"                       = @{ code = "distance_between_legs"; unit = "in" }
  "distance between legs from the shorter side" = @{ code = "distance_between_legs"; unit = "in" }
  "distance between legs from the longer side"  = @{ code = "distance_between_legs"; unit = "in" }
  "length of leaf"                              = @{ code = "length_of_leaf";        unit = "in" }
}

# -------------------------------------------------------------
# ① source_files
# -------------------------------------------------------------
$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('WEBSITE_EXPORT', $(SqlStr 'Export Product Download Sheet(from website dashboard).xlsx'),
        $(SqlStr $fileHash), 'KNOWN', 'WEBSITE_EXPORT_CATALOG', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED'
returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "source_files 写入失败：$($r.error)" -ForegroundColor Red; exit 1 }
$sourceFileId = $r.data[0].id
Write-Host "source_files.id = $sourceFileId" -ForegroundColor Green

# -------------------------------------------------------------
# ② 逐行解析
# -------------------------------------------------------------
$dataRowCount = $rows.Count - 1
$maxRow = if ($Limit -gt 0) { [Math]::Min($Limit, $dataRowCount) } else { $dataRowCount }
Write-Host "`n=== 解析 $maxRow 行产品 ===" -ForegroundColor Cyan

$pimRows   = New-Object System.Collections.Generic.List[string]
$upcRows   = New-Object System.Collections.Generic.List[string]
$attrRows  = New-Object System.Collections.Generic.List[string]
$extraRows = New-Object System.Collections.Generic.List[string]
$seenUpc   = @{}
$seenAttr  = @{}
$parseOk = 0; $parseFail = 0; $adTotal = 0; $adParsed = 0
$upcConflict = 0; $upcMultiSkipped = 0

for ($i = 1; $i -le $maxRow; $i++) {
  $row = $rows[$i]
  $model = Cell $row $headerMap "Model"
  if (-not $model) { continue }

  $desc      = Cell $row $headerMap "Description"
  $longDesc  = Cell $row $headerMap "Long Description"
  $cats      = Cell $row $headerMap "Categories"
  $upc       = Cell $row $headerMap "UPC Code"
  $setupSize = Cell $row $headerMap "Setup Size"
  $cartonDim = Cell $row $headerMap "Carton Dimension"
  $cbf       = Cell $row $headerMap "CBF"
  $grossW    = Cell $row $headerMap "Gross Weight"
  $netW      = Cell $row $headerMap "Net Weight"
  $pcs       = Cell $row $headerMap "PCS"
  $freight   = Cell $row $headerMap "Freight Type"
  $coll      = Cell $row $headerMap "Collection Name"
  $fabColor  = Cell $row $headerMap "Fabric Color"
  $fabContent= Cell $row $headerMap "Fabric Content"
  $fabClean  = Cell $row $headerMap "Fabric Cleaning Code"
  $fabType   = Cell $row $headerMap "Fabric Type"
  $country   = Cell $row $headerMap "COUNTRY OF ORIGIN"
  $price     = Cell $row $headerMap "UNIT PRICE"
  $promo     = Cell $row $headerMap "PROMO PRICE"
  $promoExp  = Cell $row $headerMap "Promo Expire On"
  $oversea   = Cell $row $headerMap "OVERSEA DIRECT PRICE"
  $avail     = Cell $row $headerMap "AVAILABILITY"
  $confirmed = Cell $row $headerMap "CONFIRMED"
  $estimated = Cell $row $headerMap "ESTIMATED?"
  $url       = Cell $row $headerMap "URL"

  $features = New-Object System.Collections.Generic.List[string]
  for ($f = 1; $f -le 10; $f++) {
    $v = Cell $row $headerMap "Feature $f"
    if ($v) { [void]$features.Add($v) }
  }

  $pimRows.Add("($(SqlStr $model), $(SqlStr $desc), $(SqlStr $longDesc), $(SqlStr $cats), " +
    "$(SqlStr $coll), $(SqlStr $setupSize), $(SqlStr $cartonDim), $(SqlNum $cbf), $(SqlNum $grossW), " +
    "$(SqlNum $netW), $(SqlStr $pcs), $(SqlStr $freight), $(SqlTextArray $features.ToArray()), " +
    "$(SqlStr $fabColor), $(SqlStr $fabContent), $(SqlStr $fabClean), $(SqlStr $fabType), " +
    "$(SqlStr $country), $(SqlNum $price), $(SqlNum $promo), " +
    "$(if($promoExp){SqlStr $promoExp}else{'NULL'}), $(SqlNum $oversea), " +
    "$(SqlStr $avail), $(SqlStr $confirmed), $(SqlStr $estimated), $(SqlStr $url))")

  if ($upc -and $upc -notmatch ';') {
    if ($seenUpc.ContainsKey($upc) -and $seenUpc[$upc] -ne $model) {
      $upcConflict++
    } else {
      $seenUpc[$upc] = $model
      $upcRows.Add("($(SqlStr $model), $(SqlStr $upc))")
    }
  } elseif ($upc) {
    $upcMultiSkipped++
  }

  # --- Additional Dimension 1-10 解析 ---
  for ($d = 1; $d -le 10; $d++) {
    $v = Cell $row $headerMap "Additional Dimension $d"
    if (-not $v) { continue }
    $adTotal++
    if ($v -match '^(.+?)\s*:\s*(.+)$') {
      $label = $matches[1].ToLower().Trim()
      $val   = $matches[2].Trim()
      if ($aliasMap.ContainsKey($label)) {
        $adParsed++
        $info = $aliasMap[$label]
        $numMatch = [regex]::Match($val, '[\d.]+')
        $attrKey = "$model|$($info.code)"
        if ($numMatch.Success -and -not $seenAttr.ContainsKey($attrKey)) {
          $seenAttr[$attrKey] = $true
          $attrRows.Add("($(SqlStr $model), $(SqlStr $info.code), $($numMatch.Value), $(SqlStr $info.unit), $(SqlStr $v))")
        }
      } else {
        # 字典没有的标签：不硬塞进 product_attributes，原样存进 additional_product_info，零丢失
        $safeLabel = ($matches[1].Trim() -replace '[^\w\s/-]', '' -replace '\s+', '_').ToLower()
        if ($safeLabel) {
          $extraRows.Add("($(SqlStr $model), $(SqlStr $safeLabel), $(SqlStr $v))")
        }
      }
    }
  }

  # --- Features 里的 weight capacity / assembly required / swivel ---
  $featText = ($features -join " | ")
  $wcMatch = [regex]::Match($featText, 'Weight capacity:\s*([\d.]+)\s*lbs?', 'IgnoreCase')
  $wcKey = "$model|weight_capacity"
  if ($wcMatch.Success -and -not $seenAttr.ContainsKey($wcKey)) {
    $seenAttr[$wcKey] = $true
    $attrRows.Add("($(SqlStr $model), 'weight_capacity', $($wcMatch.Groups[1].Value), 'lb', $(SqlStr $featText))")
  }
  # assembly_required / swivel 是布尔属性，放在导入结束后统一用 unnest(features) 处理（见下方 ⑤ 之后）
  $parseOk++

  if ($i % 1000 -eq 0) { Write-Host "  已解析 $i / $maxRow" }
}

Write-Host "解析完成：产品 $parseOk 个　Additional Dimension 总数 $adTotal　结构化识别 $adParsed（$([math]::Round(100*$adParsed/[Math]::Max($adTotal,1),1))%）　存进 additional_product_info $($extraRows.Count) 条（$([math]::Round(100*$extraRows.Count/[Math]::Max($adTotal,1),1))%）"
Write-Host "UPC：多值（套装拼接串，跳过）$upcMultiSkipped 个　同一 UPC 撞车（跳过重复）$upcConflict 个"

# -------------------------------------------------------------
# ③ 批量写入 product_info_master（NEVER_OVERWRITE_WITH_NULL）
# -------------------------------------------------------------
Write-Host "`n=== 写入 product_info_master（batch=$BatchSize）===" -ForegroundColor Cyan
$cols = "model_number, description, long_description, internal_category_raw, collection_name, " +
        "setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight, pcs_raw, freight_type_raw, " +
        "features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type, country_of_origin, " +
        "unit_price, promo_price, promo_expire_on, oversea_direct_price, availability_raw, confirmed_raw, " +
        "estimated_raw, product_url"

$updateSet = @"
  description = coalesce(excluded.description, product_info_master.description),
  long_description = coalesce(excluded.long_description, product_info_master.long_description),
  internal_category_raw = coalesce(excluded.internal_category_raw, product_info_master.internal_category_raw),
  collection_name = coalesce(excluded.collection_name, product_info_master.collection_name),
  setup_size_raw = coalesce(excluded.setup_size_raw, product_info_master.setup_size_raw),
  carton_dimension_raw = coalesce(excluded.carton_dimension_raw, product_info_master.carton_dimension_raw),
  cbf = coalesce(excluded.cbf, product_info_master.cbf),
  gross_weight = coalesce(excluded.gross_weight, product_info_master.gross_weight),
  net_weight = coalesce(excluded.net_weight, product_info_master.net_weight),
  pcs_raw = coalesce(excluded.pcs_raw, product_info_master.pcs_raw),
  freight_type_raw = coalesce(excluded.freight_type_raw, product_info_master.freight_type_raw),
  features = case when array_length(excluded.features,1) > 0 then excluded.features else product_info_master.features end,
  fabric_color = coalesce(excluded.fabric_color, product_info_master.fabric_color),
  fabric_content = coalesce(excluded.fabric_content, product_info_master.fabric_content),
  fabric_cleaning_code = coalesce(excluded.fabric_cleaning_code, product_info_master.fabric_cleaning_code),
  fabric_type = coalesce(excluded.fabric_type, product_info_master.fabric_type),
  country_of_origin = coalesce(excluded.country_of_origin, product_info_master.country_of_origin),
  unit_price = coalesce(excluded.unit_price, product_info_master.unit_price),
  promo_price = coalesce(excluded.promo_price, product_info_master.promo_price),
  promo_expire_on = coalesce(excluded.promo_expire_on, product_info_master.promo_expire_on),
  oversea_direct_price = coalesce(excluded.oversea_direct_price, product_info_master.oversea_direct_price),
  availability_raw = coalesce(excluded.availability_raw, product_info_master.availability_raw),
  confirmed_raw = coalesce(excluded.confirmed_raw, product_info_master.confirmed_raw),
  estimated_raw = coalesce(excluded.estimated_raw, product_info_master.estimated_raw),
  product_url = coalesce(excluded.product_url, product_info_master.product_url),
  data_version = product_info_master.data_version + 1,
  updated_at = now()
"@

$total = $pimRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $pimRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = "insert into product_info_master ($cols) values`n" + ($chunk -join ",`n") +
         "`non conflict (model_number) do update set`n$updateSet;"
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) {
    Write-Host "批次 $b 失败：$($r.error)" -ForegroundColor Red
    Write-Host "该批第一行样本：$($chunk[0].Substring(0,[Math]::Min(300,$chunk[0].Length)))" -ForegroundColor Yellow
    exit 1
  }
  $inserted += $chunk.Count
  Write-Host "  product_info_master: $inserted / $total"
}

# -------------------------------------------------------------
# ④ 批量写入 UPC（product_identifiers, marketplace_id = NULL）
# -------------------------------------------------------------
Write-Host "`n=== 写入 UPC（product_identifiers）===" -ForegroundColor Cyan
$total = $upcRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $upcRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = @"
insert into product_identifiers (product_id, marketplace_id, identifier_type, identifier_value)
select p.id, null, 'UPC', v.upc
from (values $($chunk -join ",`n")) as v(model_number, upc)
join product_info_master p on p.model_number = v.model_number
on conflict (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type)
do update set identifier_value = excluded.identifier_value;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "UPC 批次 $b 失败：$($r.error)" -ForegroundColor Red; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  product_identifiers(UPC): $inserted / $total"
}

# -------------------------------------------------------------
# ⑤ 批量写入 product_attributes
# -------------------------------------------------------------
Write-Host "`n=== 写入 product_attributes ===" -ForegroundColor Cyan
$total = $attrRows.Count
$inserted = 0
$skipped = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $attrRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  # 跳过 assembly_required 的占位行（布尔值另开一批处理，见下）
  $numChunk = $chunk | Where-Object { $_ -notmatch "assembly_required" }
  if ($numChunk.Count -eq 0) { continue }
  $sql = @"
insert into product_attributes (product_id, canonical_field_id, value_number, unit, source_method, source_raw_value)
select p.id, cf.id, v.val::numeric, v.unit, 'PARSER', v.raw
from (values $($numChunk -join ",`n")) as v(model_number, field_code, val, unit, raw)
join product_info_master p on p.model_number = v.model_number
join canonical_fields cf on cf.field_code = v.field_code
on conflict (product_id, canonical_field_id) do update set
  value_number = excluded.value_number, unit = excluded.unit,
  source_raw_value = excluded.source_raw_value, updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "attributes 批次 $b 失败：$($r.error)" -ForegroundColor Red; exit 1 }
  $inserted += $numChunk.Count
  Write-Host "  product_attributes: $inserted / $total"
}

# --- assembly_required 布尔值单独一批（用 EXISTS 更简单，重新从 features 判断）---
$boolSql = @"
insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method)
select p.id, cf.id, true, 'PARSER'
from product_info_master p
join canonical_fields cf on cf.field_code = 'assembly_required'
where exists (select 1 from unnest(p.features) f where f ilike '%assembly required%')
on conflict (product_id, canonical_field_id) do update set value_boolean = true, updated_at = now();
"@
$r = Invoke-SbSql -SqlText $boolSql -EnvMap $envMap
if (-not $r.ok) { Write-Host "assembly_required 写入失败：$($r.error)" -ForegroundColor Red } else { Write-Host "  assembly_required 布尔属性写入完成" }

$swivelSql = @"
insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method)
select p.id, cf.id, true, 'PARSER'
from product_info_master p
join canonical_fields cf on cf.field_code = 'swivel'
where exists (select 1 from unnest(p.features) f where f ilike '%swivel%')
on conflict (product_id, canonical_field_id) do update set value_boolean = true, updated_at = now();
"@
$r = Invoke-SbSql -SqlText $swivelSql -EnvMap $envMap
if (-not $r.ok) { Write-Host "swivel 写入失败：$($r.error)" -ForegroundColor Red } else { Write-Host "  swivel 布尔属性写入完成" }

# -------------------------------------------------------------
# ⑤.5 字典没覆盖的标签：零丢失地存进 additional_product_info.component_dimensions
# （不做 jsonb_build_object 整体替换，用 jsonb_set + || 合并，防止跨批次互相覆盖）
# -------------------------------------------------------------
Write-Host "`n=== 写入 additional_product_info（未识别标签，$($extraRows.Count) 条）===" -ForegroundColor Cyan
$total = $extraRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $extraRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = @"
with agg as (
  select v.model, jsonb_object_agg(v.label, v.raw) as extra
  from (values $($chunk -join ",`n")) as v(model, label, raw)
  group by v.model
)
update product_info_master p
set additional_product_info = jsonb_set(
      coalesce(p.additional_product_info,'{}'::jsonb),
      '{component_dimensions}',
      coalesce(p.additional_product_info->'component_dimensions','{}'::jsonb) || agg.extra
    ),
    updated_at = now()
from agg
where agg.model = p.model_number;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "additional_product_info 批次 $b 失败：$($r.error)" -ForegroundColor Red; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  additional_product_info: $inserted / $total"
}

# -------------------------------------------------------------
# ⑥ 分类对齐（category_crosswalk 已有种子数据的先对上）
# -------------------------------------------------------------
$xwalkSql = @"
update product_info_master p
set internal_category_code = cw.internal_category_code
from category_crosswalk cw
where cw.alias_source = 'WEBSITE_CATEGORY'
  and cw.alias_value = p.internal_category_raw
  and p.internal_category_code is null;
"@
$r = Invoke-SbSql -SqlText $xwalkSql -EnvMap $envMap
if ($r.ok) { Write-Host "`n分类对齐完成" -ForegroundColor Green }

Write-Host "`n=== 完成 ===" -ForegroundColor Green
