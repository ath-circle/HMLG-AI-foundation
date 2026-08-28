# =============================================================
# import_04_catalog_model.ps1
# Workflow 0 · Phase A.2 · ERP Catalog by Model → product_info_master
#   写入 CATALOG_MODEL 权威字段（物流/财务）+ 计算 mbs_type（M/S，B 留给 by-master 脚本回填）
#
# ★ 用固定列号，不用列名匹配——这个文件的表头里 "CBF" 出现两次（列16/100，
#   值完全一致），Get-HeaderMap 按名字查会拿到后一个，容易和别的字段搞混，
#   所以本脚本对结构性字段一律用已核实过的固定列号。
# =============================================================
param([int]$Limit = 0, [int]$BatchSize = 100)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\Catalog - by model.xlsx"

Write-Host "=== 读取 Catalog by Model ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Sheet1"
Write-Host "总行数：$($rows.Count)（含 2 行报表头 + 1 行表头）"

# 固定列号（已用实际数据核实）
$COL = @{
  Model = 1; Description = 4; Single = 9; Master = 10; Country = 13; CBF = 16; GrossWeight = 17
  NetWeight = 85; SetupSize = 70; CartonDim = 84; FreightType = 123
}

$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('CATALOG_MODEL', $(SqlStr 'Catalog - by model.xlsx'), $(SqlStr $fileHash), 'KNOWN', 'ERP_CATALOG_BY_MODEL', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "source_files 失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "source_files.id = $($r.data[0].id)" -ForegroundColor Green

$dataStart = 4   # 1-based：R1 报表标题 / R2 运行时间 / R3 表头 / R4 起是数据
$dataRowCount = $rows.Count - ($dataStart - 1)
$maxRowIdx = if ($Limit -gt 0) { $dataStart - 1 + [Math]::Min($Limit, $dataRowCount) } else { $rows.Count - 1 }

$pimRows = New-Object System.Collections.Generic.List[string]
$mCount = 0; $sCount = 0; $noneCount = 0

for ($i = $dataStart - 1; $i -le $maxRowIdx; $i++) {
  $row = $rows[$i]
  if ($row.Count -eq 0) { continue }
  $model = $row[$COL.Model]
  if (-not $model) { continue }
  $model = "$model".Trim()

  $single = $row[$COL.Single]
  $master = $row[$COL.Master]
  $mbsType = $null
  if ("$master".Trim() -eq "1") { $mbsType = "M"; $mCount++ }
  elseif ("$single".Trim() -eq "1") { $mbsType = "S"; $sCount++ }
  else { $noneCount++ }

  $desc      = $row[$COL.Description]
  $country   = $row[$COL.Country]
  $cbf       = $row[$COL.CBF]
  $grossW    = $row[$COL.GrossWeight]
  $netW      = $row[$COL.NetWeight]
  $setupSize = $row[$COL.SetupSize]
  $cartonDim = $row[$COL.CartonDim]
  $freight   = $row[$COL.FreightType]

  # sellable_standalone：描述带 (n/N) 前缀的组件不能单独上架（实测 26 个 PART_ONLY 组件）
  $sellable = "true"
  if ($desc -and $desc -match '^\s*\(\s*\d+\s*/\s*\d+\s*\)') { $sellable = "false" }

  $pimRows.Add("($(SqlStr $model), $(SqlStr $desc), $(SqlStr $mbsType), $sellable, $(SqlStr $country), $(SqlNum $cbf), " +
    "$(SqlNum $grossW), $(SqlNum $netW), $(SqlStr $setupSize), $(SqlStr $cartonDim), $(SqlStr $freight))")
}

Write-Host "解析完成：M=$mCount　S=$sCount　两个标志都没有=$noneCount"

Write-Host "`n=== 写入 product_info_master（CATALOG_MODEL 权威字段）===" -ForegroundColor Cyan
$total = $pimRows.Count
$inserted = 0
$notFound = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $pimRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  # ★ UPSERT，不是纯 UPDATE：A.1 只导入了「网站有单独列出」的产品，
  #   PART_ONLY 组件（带 (n/N) 前缀，不单独上架）从不出现在网站目录里，
  #   但仍需要一行 product_info_master 供 product_relations 引用，这里补建。
  $sql = @"
insert into product_info_master
  (model_number, description, mbs_type, sellable_standalone, country_of_origin,
   cbf, gross_weight, net_weight, setup_size_raw, carton_dimension_raw, freight_type_raw)
select v.model_number, v.description, v.mbs_type, v.sellable, v.country,
       v.cbf, v.gross_weight, v.net_weight, v.setup_size, v.carton_dim, v.freight
from (values $($chunk -join ",`n")) as v(model_number, description, mbs_type, sellable, country,
      cbf, gross_weight, net_weight, setup_size, carton_dim, freight)
on conflict (model_number) do update set
  mbs_type = coalesce(excluded.mbs_type, product_info_master.mbs_type),
  sellable_standalone = coalesce(excluded.sellable_standalone, product_info_master.sellable_standalone),
  country_of_origin = coalesce(excluded.country_of_origin, product_info_master.country_of_origin),
  cbf = coalesce(excluded.cbf, product_info_master.cbf),
  gross_weight = coalesce(excluded.gross_weight, product_info_master.gross_weight),
  net_weight = coalesce(excluded.net_weight, product_info_master.net_weight),
  setup_size_raw = coalesce(excluded.setup_size_raw, product_info_master.setup_size_raw),
  carton_dimension_raw = coalesce(excluded.carton_dimension_raw, product_info_master.carton_dimension_raw),
  freight_type_raw = coalesce(excluded.freight_type_raw, product_info_master.freight_type_raw),
  data_version = product_info_master.data_version + 1,
  updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "批次 $b 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  处理 $inserted / $total"
}

# 诊断：by-model 的型号有多少在 product_info_master（A.1 网站导出）里已经存在
$diagSql = "select count(*) as n, count(*) filter (where mbs_type is not null) as with_mbs from product_info_master;"
$r = Invoke-SbSql -SqlText $diagSql -EnvMap $envMap
if ($r.ok) {
  Write-Host "`nproduct_info_master 总数 $($r.data[0].n)　已有 mbs_type 的 $($r.data[0].with_mbs)" -ForegroundColor Yellow
}
$expectedTotal = $mCount + $sCount
if ($r.ok -and [int]$r.data[0].with_mbs -lt $expectedTotal) {
  $gap = $expectedTotal - [int]$r.data[0].with_mbs
  Write-Host "有 $gap 个 by-model 型号没能在 product_info_master 找到匹配行（A.1 网站导出里没有这个型号），UPDATE 静默跳过了它们" -ForegroundColor Yellow
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
