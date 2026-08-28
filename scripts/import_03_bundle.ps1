# =============================================================
# import_03_bundle.ps1
# Website Export → Bundle sheet → product_relations
#
# 结构（已用实际数据验证过）：
#   Master 列有值 且 Single 列空  -> 套装头行，开启一个新分组
#   Master 列空   且 Single 列有值 -> 属于当前分组的组件，QTY 是件数
# =============================================================
param([int]$Limit = 0, [int]$BatchSize = 300)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\Export Product Download Sheet(from website dashboard).xlsx"

Write-Host "=== 读取 Bundle sheet ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Bundle"
$headerMap = Get-HeaderMap -Rows $rows -HeaderRowIndex 0
Write-Host "总行数（含表头）：$($rows.Count)"

$dataRowCount = $rows.Count - 1
$maxRow = if ($Limit -gt 0) { [Math]::Min($Limit, $dataRowCount) } else { $dataRowCount }

$relRows = New-Object System.Collections.Generic.List[string]
$currentMaster = $null
$groupCount = 0
$componentCount = 0

for ($i = 1; $i -le $maxRow; $i++) {
  $row = $rows[$i]
  $master = Cell $row $headerMap "Master"
  $single = Cell $row $headerMap "Single"
  $qty    = Cell $row $headerMap "QTY"

  if ($master) {
    $currentMaster = $master
    $groupCount++
    continue
  }
  if ($single -and $currentMaster) {
    $q = if ($qty) { $qty } else { "1" }
    $relRows.Add("($(SqlStr $currentMaster), $(SqlStr $single), $(SqlNum $q))")
    $componentCount++
  }
}

Write-Host "解析完成：$groupCount 个套装分组，$componentCount 条组件关系"

Write-Host "`n=== 写入 product_relations ===" -ForegroundColor Cyan
$total = $relRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $relRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = @"
insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
select pp.id, cp.id, 'COMPONENT', v.qty::numeric
from (values $($chunk -join ",`n")) as v(master, single, qty)
join product_info_master pp on pp.model_number = v.master
join product_info_master cp on cp.model_number = v.single
where pp.id <> cp.id
on conflict (parent_product_id, child_product_id, relation_type) do update set
  quantity = excluded.quantity, updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) {
    Write-Host "批次 $b 失败：$($r.error)" -ForegroundColor Red
    Write-Host "样本：$($chunk[0])" -ForegroundColor Yellow
    exit 1
  }
  $inserted += $chunk.Count
  Write-Host "  处理 $inserted / $total"
}

# 诊断：有多少 master 型号在 product_info_master 里找不到（预期存在，Phase A.2 会补齐）
$diagSql = @"
with parsed as (
  select distinct master from (values $($relRows.GetRange(0,[Math]::Min(2000,$relRows.Count)) -join ",`n")) as v(master, single, qty)
)
select count(*) as sample_masters,
       count(*) filter (where exists (select 1 from product_info_master p where p.model_number = parsed.master)) as found_in_master
from parsed;
"@
$r = Invoke-SbSql -SqlText $diagSql -EnvMap $envMap
if ($r.ok) {
  $d = $r.data[0]
  Write-Host "`n抽样诊断（前 2000 条唯一 master）：$($d.found_in_master) / $($d.sample_masters) 个 master 型号能在 product_info_master 里找到" -ForegroundColor Yellow
  Write-Host "找不到的部分是正常的——那些是纯套装标识符（带 *），没有独立的 Catalog 行，Phase A.2 用 ERP Catalog by Master 建立后才会补齐" -ForegroundColor Yellow
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
