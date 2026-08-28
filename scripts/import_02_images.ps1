# =============================================================
# import_02_images.ps1
# Website Export → Image Link sheet → product_assets
# 每个型号最多 61 个图片位（列 Image Link 1..61）
# =============================================================
param([int]$Limit = 0, [int]$BatchSize = 300)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\Export Product Download Sheet(from website dashboard).xlsx"

Write-Host "=== 读取 Image Link sheet ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Image Link"
$headerMap = Get-HeaderMap -Rows $rows -HeaderRowIndex 0
Write-Host "总行数（含表头）：$($rows.Count)"

$dataRowCount = $rows.Count - 1
$maxRow = if ($Limit -gt 0) { [Math]::Min($Limit, $dataRowCount) } else { $dataRowCount }

$assetRows = New-Object System.Collections.Generic.List[string]
$modelsWithImages = 0
$totalImages = 0

for ($i = 1; $i -le $maxRow; $i++) {
  $row = $rows[$i]
  $model = Cell $row $headerMap "Model"
  if (-not $model) { continue }
  $seq = 0
  $hasAny = $false
  for ($n = 1; $n -le 61; $n++) {
    $url = Cell $row $headerMap "Image Link $n"
    if (-not $url) { continue }
    $seq++
    $hasAny = $true
    $totalImages++
    $assetRows.Add("($(SqlStr $model), $seq, $(SqlStr $url))")
  }
  if ($hasAny) { $modelsWithImages++ }
  if ($i % 1000 -eq 0) { Write-Host "  已解析 $i / $maxRow" }
}

Write-Host "解析完成：$modelsWithImages 个型号有图片，共 $totalImages 张"

Write-Host "`n=== 写入 product_assets ===" -ForegroundColor Cyan
$total = $assetRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $assetRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = @"
insert into product_assets (product_id, asset_type, source_type, sequence_no, source_url, status)
select p.id, 'PRODUCT', 'ERP', v.seq::int, v.url, 'ACTIVE'
from (values $($chunk -join ",`n")) as v(model_number, seq, url)
join product_info_master p on p.model_number = v.model_number
on conflict (product_id, asset_type, sequence_no) do update set
  source_url = excluded.source_url, updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) {
    Write-Host "批次 $b 失败：$($r.error)" -ForegroundColor Red
    Write-Host "样本：$($chunk[0])" -ForegroundColor Yellow
    exit 1
  }
  $inserted += $chunk.Count
  Write-Host "  product_assets: $inserted / $total"
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
