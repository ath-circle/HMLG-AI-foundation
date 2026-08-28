# =============================================================
# import_05_catalog_master.ps1
# Workflow 0 · Phase A.2 · ERP Catalog by Master
#   → product_relations（权威关系）
#   → product_identifiers（真正的多平台 UPC：HMLG/OVSTK/AMZLEX/WMDV/WFAIR）
#   → 回填 mbs_type='B'（凡是在这里出现过的组件，覆盖 by-model 给的 'S'）
#
# ★ 同样用固定列号：这个文件 "Master" 和 "Single" 各出现两次（列2/10、列3/7），
#   按名字查会拿到后一个，必须绕开。
#
# 结构（已用 mbs.ps1/mbs2.ps1 全量验证过，零例外）：
#   Master SN=0 且 Master 列有值   -> 套装头行，开启新分组
#   Master SN>=1 且 Single 列有值  -> 属于当前分组的组件，QTY 是件数
# =============================================================
param([int]$Limit = 0, [int]$BatchSize = 200)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\Catalog - by master.xlsx"

Write-Host "=== 读取 Catalog by Master ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName "Sheet1"
Write-Host "总行数：$($rows.Count)"

$COL = @{ MasterSN = 1; Master = 2; Single = 3; QTY = 4; Description = 5; UPC = 19; UPCType = 20 }

$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('CATALOG_MASTER', $(SqlStr 'Catalog - by master.xlsx'), $(SqlStr $fileHash), 'KNOWN', 'ERP_CATALOG_BY_MASTER', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "source_files 失败：$($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "source_files.id = $($r.data[0].id)" -ForegroundColor Green

$dataStart = 4
$maxRowIdx = if ($Limit -gt 0) { $dataStart - 1 + [Math]::Min($Limit, $rows.Count - $dataStart + 1) } else { $rows.Count - 1 }

$relRows = New-Object System.Collections.Generic.List[string]
$upcRows = New-Object System.Collections.Generic.List[string]
$componentModels = New-Object System.Collections.Generic.List[string]
$seenUpc = @{}
$currentMaster = $null
$groupCount = 0; $componentCount = 0; $upcParsed = 0; $upcSkipped = 0

for ($i = $dataStart - 1; $i -le $maxRowIdx; $i++) {
  $row = $rows[$i]
  if ($row.Count -eq 0) { continue }

  $masterSN = $row[$COL.MasterSN]
  $master   = $row[$COL.Master]
  $single   = $row[$COL.Single]
  $qty      = $row[$COL.QTY]
  $upc      = $row[$COL.UPC]
  $upcType  = $row[$COL.UPCType]

  # ★ Master 列在同一分组的每一行都会重复出现（不只是头行），
  #   真正标志「新分组开始」的是 Master SN = 0（已用 mbs2.ps1 全量验证过）。
  $sn = "$masterSN".Trim()
  if ($sn -eq "0" -and $master) {
    $currentMaster = "$master".Trim()
    $groupCount++
    continue
  }
  if ($sn -match '^[1-9]' -and $single -and $currentMaster) {
    $child = "$single".Trim()
    $q = if ($qty) { $qty } else { "1" }
    $relRows.Add("($(SqlStr $currentMaster), $(SqlStr $child), $(SqlNum $q))")
    [void]$componentModels.Add($child)
    $componentCount++

    # --- 多平台 UPC：真实的 "值1 / 值2 / ..." 配 "类型1 / 类型2 / ..." ---
    if ($upc -and $upcType) {
      $vals  = ($upc      -split '\s*/\s*') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
      $types = ($upcType   -split '\s*/\s*') | ForEach-Object { $_.Trim() } | Where-Object { $_ }
      if ($vals.Count -eq $types.Count) {
        for ($k = 0; $k -lt $vals.Count; $k++) {
          $mpCode = if ($types[$k] -eq "HMLG") { $null } else { $types[$k] }
          $key = "$($types[$k])|$($vals[$k])"
          if ($seenUpc.ContainsKey($key)) { continue }
          $seenUpc[$key] = $true
          $upcParsed++
          $upcRows.Add("($(SqlStr $child), $(SqlStr $mpCode), $(SqlStr $vals[$k]))")
        }
      } else {
        $upcSkipped++
      }
    }
  }
}

Write-Host "解析完成：$groupCount 个套装分组　$componentCount 条组件关系　UPC 条目 $upcParsed 个（类型/值数量对不上跳过 $upcSkipped 组）"

# -------------------------------------------------------------
# ① product_relations
# -------------------------------------------------------------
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
  if (-not $r.ok) { Write-Host "批次 $b 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  relations: $inserted / $total"
}

# -------------------------------------------------------------
# ② 回填 mbs_type = 'B'（凡是在这里当过组件的，覆盖 by-model 给的 'S'）
# -------------------------------------------------------------
Write-Host "`n=== 回填 mbs_type='B' ===" -ForegroundColor Cyan
$uniqueComponents = $componentModels | Select-Object -Unique
if ($uniqueComponents.Count -eq 0) {
  Write-Host "  跳过（没有解析出组件，可能是 -Limit 截得太小）" -ForegroundColor Yellow
} else {
  $compList = ($uniqueComponents | ForEach-Object { SqlStr $_ }) -join ","
  $sql = "update product_info_master set mbs_type='B', updated_at=now() where model_number = any(array[$compList]) and (mbs_type is distinct from 'M');"
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if ($r.ok) { Write-Host "  完成（$($uniqueComponents.Count) 个唯一组件型号）" } else { Write-Host "失败：$($r.error)" -ForegroundColor Red }
}

# -------------------------------------------------------------
# ③ 多平台 UPC
# -------------------------------------------------------------
Write-Host "`n=== 写入 product_identifiers（多平台 UPC）===" -ForegroundColor Cyan
$total = $upcRows.Count
$inserted = 0
for ($b = 0; $b -lt $total; $b += $BatchSize) {
  $chunk = $upcRows.GetRange($b, [Math]::Min($BatchSize, $total - $b))
  $sql = @"
insert into product_identifiers (product_id, marketplace_id, identifier_type, identifier_value)
select p.id,
       (select m.id from marketplaces m where m.marketplace_code = v.mp_code),
       'UPC', v.upc
from (values $($chunk -join ",`n")) as v(model_number, mp_code, upc)
join product_info_master p on p.model_number = v.model_number
where v.mp_code is null or exists (select 1 from marketplaces m where m.marketplace_code = v.mp_code)
on conflict (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type)
do update set identifier_value = excluded.identifier_value, updated_at = now();
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "UPC 批次 $b 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  identifiers: $inserted / $total"
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
