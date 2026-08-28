# =============================================================
# import_06_product_info.ps1
# Workflow 0 · Phase A.3 · Product Info Sheet（Case A：已知结构，直接映射）
#   " Homelegance Used Only" sheet · 144 列 → 四路分流：
#     ① product_info_master 的列（PRODUCT_INFO 对部分字段是权威源，见下方注释）
#     ② product_attributes（座椅规格等）
#     ③ additional_product_info（构造细节等，可给 AI）
#     ④ internal_only_info（面料单价/供应商/工厂 ID，AI 绝不可见）
#   没有显式映射的列一律零丢失地存进 additional_product_info.pi_extra
# =============================================================
param([int]$Limit = 0)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\4-prduct-info-sheet.xlsx"
$sheetName = " Homelegance Used Only"

Write-Host "=== 读取 Product Info Sheet ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName $sheetName
$headerMap = Get-HeaderMap -Rows $rows -HeaderRowIndex 0
Write-Host "总行数（含表头）：$($rows.Count)　字段数：$($headerMap.Count)"

$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('PRODUCT_INFO', $(SqlStr '4-prduct-info-sheet.xlsx'), $(SqlStr $fileHash), 'KNOWN', 'PRODUCT_INFO_HOMELEGANCE_USED_ONLY', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "source_files 失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "source_files.id = $($r.data[0].id)" -ForegroundColor Green

# -------------------------------------------------------------
# 列分流表
# -------------------------------------------------------------
# ① → product_info_master 直接列。方向标注：
#    NEW   = 该来源在 canonical_fields.source_priority 里排最高 / 或该列是这里独有 -> 直接覆盖（新值优先）
#    FILL  = 该来源优先级更低（比如 CBF/重量 CATALOG_MODEL 更权威）-> 只填空，不覆盖已有值
$masterColsNew = @{
  "HOMELEGANCE ITEM#"        = "homelegance_item_no"
  "PORT OF ORIGIN"           = "port_of_origin"
  "PRODUCT STYLE"            = "product_style"
  "TYPE"                     = "product_type"
  "SETUP SIZE"               = "setup_size_raw"
  "OVERALL CARTON DIMENSION" = "carton_dimension_raw"
  "PRODUCT PACKING"          = "product_packing"
  "PRODUCT PACKING MATERIAL" = "packing_material"
  "PACKING STANDARD"         = "packing_standard"
  "CARTON BURST STRENGTH"    = "carton_burst_strength"
  "CASE PACK"                = "case_pack"
  "CLEANING CODE(MAIN)"      = "fabric_cleaning_code"
}
# ★ fabric_content 单独处理：实测该样本文件里这一列有的行填的是 "1" 这种
#   明显是占位符/填错的值（真实面料成分应该是较长的描述文本），而不是
#   "该行本来就没有数据"。NEVER_OVERWRITE_WITH_NULL 只挡得住空值，挡不住
#   这种"有值但是垃圾值"的情况，所以加一道最小合理性检查：短于 4 个字符
#   的值不采信，避免把 A.1 已经写入的正确值冲掉。
$fabricContentMinLen = 4
$masterColsFill = @{
  "CBF"         = "cbf"
  "NET WEIGHT"  = "net_weight"
  "GROSS WEIGHT"= "gross_weight"
}
$masterColsFillText = @{
  "DESCRIPTION"     = "description"
  "COLLECTION NAME" = "collection_name"
}

# ② → product_attributes（列名 -> canonical_field_code，数值型直接取数字）
$attrCols = @{
  "BACK STYLE" = "back_style"; "ARM STYLE" = "arm_style"
  "LOWEST HEIGHT" = "lowest_height"; "HIGHEST HEIGHT" = "highest_height"
  "FULLY RECLNED DEPTH" = "fully_reclined_length"; "FULLY RECLNED HEIGHT" = "fully_reclined_height"
  "SEAT LENGTH" = "seat_width"; "SEAT DEPTH" = "seat_depth"; "SEAT HEIGHT" = "seat_height"
  "INSIDE BACK HEIGHT" = "inside_back_height"
  "ARM HEIGHT" = "arm_height"; "LEG HEIGHT" = "leg_height"
  "REQUIRED BACK CLEARANCE TO RECLINE" = "required_back_clearance"
  "DOORWAY WIDTH" = "doorway_width"
  # ★ 不映射 "WEIGHT CAPACITY/SEAT" 到 weight_capacity：
  #   实测这是「每座承重」（样本值 "4 LBS"），和 Website Export 的「整体承重」（300lbs）
  #   是两个不同概念，硬合并到一个字段会用错误值覆盖正确值。未映射的列会走下面的
  #   零丢失兜底，原样进 additional_product_info.pi_extra，不会丢。
  "PILLOW DIMENSION" = "pillow_dimension"
  "LEG QTY (EXCLUDE SUPPORT LEG)" = "leg_qty"
  "SEAT CONSTRUCTION" = "seat_construction"; "BACK CONSTRUCTION" = "back_construction"
  "MATERIAL OF THE LEGS" = "leg_material"; "LEG FINISH" = "leg_finish"
  "MATERIAL OF THE WOOD FRAME" = "frame_material"
}
$attrTextFields = @("back_style","arm_style","seat_construction","back_construction","leg_material","leg_finish","frame_material")

# ④ → internal_only_info（AI 绝不可见）
$internalCols = @(
  "FACTORY ID", "MAIN FABRIC PRICE(RMB/METER) (MAIN)", "SIDE&BACK FABRIC PRICE(RMB/METER) (SIDE&BACK)",
  "PILLOW FABRIC PRICE(RMB/METER) (PILLOW)", "FABRIC SUPPLIER",
  "HOW MANY YEARS HYDROLYSIS TESTED IF FABRIC CONTAINS POLYURETHANE",
  "WARRANTY FOR CRACKING & PEELING IF FABRIC CONTAINS POLYURETHANE", "FABRIC TEST REPORT"
)

# 已经显式处理过的列名（用于计算「剩余零丢失」的列）
$handled = New-Object System.Collections.Generic.HashSet[string]
[void]$handled.Add("MODEL")
foreach ($k in $masterColsNew.Keys)      { [void]$handled.Add($k) }
foreach ($k in $masterColsFill.Keys)     { [void]$handled.Add($k) }
foreach ($k in $masterColsFillText.Keys) { [void]$handled.Add($k) }
foreach ($k in $attrCols.Keys)           { [void]$handled.Add($k) }
foreach ($k in $internalCols)            { [void]$handled.Add($k) }

$dataRowCount = $rows.Count - 1
$maxRow = if ($Limit -gt 0) { [Math]::Min($Limit, $dataRowCount) } else { $dataRowCount }

$ensureRows = New-Object System.Collections.Generic.List[string]
$masterUpdates = New-Object System.Collections.Generic.List[string]
$attrRows      = New-Object System.Collections.Generic.List[string]
$internalJson  = New-Object System.Collections.Generic.List[string]
$extraJson     = New-Object System.Collections.Generic.List[string]
$processed = 0

for ($i = 1; $i -le $maxRow; $i++) {
  $row = $rows[$i]
  $model = Cell $row $headerMap "MODEL"
  if (-not $model) { continue }
  $processed++

  # ★ 有的型号只存在于 Product Info Sheet、不存在于网站导出（本例的 4208TPE-1 就是这样），
  #   UPDATE-only 会静默跳过它们，等于丢数据。先确保这行存在，再用 UPDATE 填字段。
  $descForNew = Cell $row $headerMap "DESCRIPTION"
  $ensureRows.Add("insert into product_info_master (model_number, description) values ($(SqlStr $model), $(SqlStr $descForNew)) on conflict (model_number) do nothing;")

  # --- product_info_master：NEW 方向（新值覆盖）---
  $setClauses = New-Object System.Collections.Generic.List[string]
  foreach ($colName in $masterColsNew.Keys) {
    $v = Cell $row $headerMap $colName
    if ($v) { $setClauses.Add("$($masterColsNew[$colName]) = $(SqlStr $v)") }
  }
  # --- FILL 方向（只填空）：用 coalesce(现有值, 新值) ---
  foreach ($colName in $masterColsFill.Keys) {
    $v = Cell $row $headerMap $colName
    if ($v) { $setClauses.Add("$($masterColsFill[$colName]) = coalesce(product_info_master.$($masterColsFill[$colName]), $(SqlNum $v))") }
  }
  foreach ($colName in $masterColsFillText.Keys) {
    $v = Cell $row $headerMap $colName
    if ($v) { $setClauses.Add("$($masterColsFillText[$colName]) = coalesce(product_info_master.$($masterColsFillText[$colName]), $(SqlStr $v))") }
  }
  $fabricContent = Cell $row $headerMap "FABRIC CONTENT (MAIN)"
  if ($fabricContent -and $fabricContent.Trim().Length -ge $fabricContentMinLen) {
    $setClauses.Add("fabric_content = $(SqlStr $fabricContent)")
  } elseif ($fabricContent) {
    Write-Host "  跳过 $model 的 FABRIC CONTENT（值疑似占位符，太短）：'$fabricContent'" -ForegroundColor Yellow
  }

  if ($setClauses.Count -gt 0) {
    $sqlUpd = "update product_info_master set " + ($setClauses -join ", ") +
              ", data_version = data_version + 1, updated_at = now() where model_number = $(SqlStr $model);"
    $masterUpdates.Add($sqlUpd)
  }

  # --- product_attributes ---
  foreach ($colName in $attrCols.Keys) {
    $v = Cell $row $headerMap $colName
    if (-not $v) { continue }
    $code = $attrCols[$colName]
    if ($attrTextFields -contains $code) {
      $attrRows.Add("($(SqlStr $model), $(SqlStr $code), NULL, $(SqlStr $v), $(SqlStr $v))")
    } else {
      $numMatch = [regex]::Match("$v", '-?[\d.]+')
      if ($numMatch.Success) {
        $attrRows.Add("($(SqlStr $model), $(SqlStr $code), $($numMatch.Value), NULL, $(SqlStr $v))")
      }
    }
  }

  # --- internal_only_info ---
  $intPairs = New-Object System.Collections.Generic.List[string]
  foreach ($colName in $internalCols) {
    $v = Cell $row $headerMap $colName
    if ($v) {
      $safeKey = ($colName -replace '[^\w]', '_').ToLower()
      $intPairs.Add("$(SqlStr $safeKey), $(SqlStr $v)")
    }
  }
  if ($intPairs.Count -gt 0) {
    $internalJson.Add("($(SqlStr $model), jsonb_build_object($($intPairs -join ', ')))")
  }

  # --- 剩余所有列：零丢失存进 additional_product_info.pi_extra ---
  $extraPairs = New-Object System.Collections.Generic.List[string]
  foreach ($colName in $headerMap.Keys) {
    if ($handled.Contains($colName)) { continue }
    $v = Cell $row $headerMap $colName
    if ($v) {
      $safeKey = ($colName -replace '[^\w]', '_').ToLower()
      $extraPairs.Add("$(SqlStr $safeKey), $(SqlStr $v)")
    }
  }
  if ($extraPairs.Count -gt 0) {
    $extraJson.Add("($(SqlStr $model), jsonb_build_object($($extraPairs -join ', ')))")
  }
}

Write-Host "解析完成：$processed 个产品　剩余未显式映射的列数：$($headerMap.Count - $handled.Count)"

# -------------------------------------------------------------
# 写入
# -------------------------------------------------------------
Write-Host "`n=== 确保产品行存在 ===" -ForegroundColor Cyan
foreach ($sqlEns in $ensureRows) {
  $r = Invoke-SbSql -SqlText $sqlEns -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
}
Write-Host "  完成（$($ensureRows.Count) 个）"

Write-Host "`n=== 写入 product_info_master ===" -ForegroundColor Cyan
foreach ($sqlUpd in $masterUpdates) {
  $r = Invoke-SbSql -SqlText $sqlUpd -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; Write-Host $sqlUpd; exit 1 }
}
Write-Host "  完成（$($masterUpdates.Count) 个产品）"

if ($attrRows.Count -gt 0) {
  Write-Host "`n=== 写入 product_attributes ===" -ForegroundColor Cyan
  $sql = @"
insert into product_attributes (product_id, canonical_field_id, value_number, value_text, source_method, source_raw_value)
select p.id, cf.id, v.num::numeric, v.txt, 'DIRECT', v.raw
from (values $($attrRows -join ",`n")) as v(model_number, field_code, num, txt, raw)
join product_info_master p on p.model_number = v.model_number
join canonical_fields cf on cf.field_code = v.field_code
on conflict (product_id, canonical_field_id) do update set
  value_number = excluded.value_number, value_text = excluded.value_text,
  source_method = excluded.source_method,
  source_raw_value = excluded.source_raw_value, updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
  Write-Host "  完成（$($attrRows.Count) 行）"
}

if ($internalJson.Count -gt 0) {
  Write-Host "`n=== 写入 internal_only_info ===" -ForegroundColor Cyan
  $sql = @"
update product_info_master p
set internal_only_info = coalesce(p.internal_only_info,'{}'::jsonb) || v.data, updated_at = now()
from (values $($internalJson -join ",`n")) as v(model_number, data)
where v.model_number = p.model_number;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
  Write-Host "  完成（$($internalJson.Count) 个产品）"
}

if ($extraJson.Count -gt 0) {
  Write-Host "`n=== 写入 additional_product_info.pi_extra（零丢失兜底）===" -ForegroundColor Cyan
  $sql = @"
update product_info_master p
set additional_product_info = jsonb_set(
      coalesce(p.additional_product_info,'{}'::jsonb), '{pi_extra}',
      coalesce(p.additional_product_info->'pi_extra','{}'::jsonb) || v.data
    ), updated_at = now()
from (values $($extraJson -join ",`n")) as v(model_number, data)
where v.model_number = p.model_number;
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "失败：$($r.error)" -ForegroundColor Red; exit 1 }
  Write-Host "  完成（$($extraJson.Count) 个产品）"
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
