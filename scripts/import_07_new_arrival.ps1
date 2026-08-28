# =============================================================
# import_07_new_arrival.ps1
# Workflow 0 · Phase B · New Arrival Parser（全项目最难的一个解析器）
#
# 结构（已用真实数据核实）：
#   空行分隔 collection block
#   Features 是 block 级：整个 block 内所有非空 Features 单元格都属于这个 block，
#     不管挂在哪一行，甚至可以出现在没有 Item No 的行上
#   第 7 列（无表头）是中文批注，同样是 block 级，可以出现在没有 Item No 的行上
#   Collection Name / Style / Color 等字段：有的只填在第一行，有的每行都重复填，
#     统一规则「block 内该列第一个非空值」，两种填法都能正确处理
#   同一 Item No 在同一 block 内重复出现 = REPEAT_MARKER（封面重复行，不是新品）
#   型号带 '*' = M 型（套装/主件），一个 block 里可以有多个
#
# 本脚本只做 Workflow 0 的事：把文件解析进 source_records，
# 不建 batch_items（那是 Workflow 1 / Phase C 的事）。
# 结尾会做一次「预检」，对照 product_info_master 报告 MBS 分布和覆盖缺口，
# 提前看到 Workflow 1 会面对什么，但不会写任何 batch 相关的表。
# =============================================================
param([int]$Limit = 0)

. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$filePath = "$PSScriptRoot\..\Partial Raferance\1-2026_7 New Arrival_styles added by Carol.xlsx"
$sheetName = "new arrival"

Write-Host "=== 读取 New Arrival ===" -ForegroundColor Cyan
$rows = Read-XlsxSheet -Path $filePath -SheetName $sheetName
Write-Host "总行数：$($rows.Count)"

$fileHash = (Get-FileHash -Path $filePath -Algorithm SHA256).Hash
$sql = @"
insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
values ('NEW_ARRIVAL', $(SqlStr '1-2026_7 New Arrival_styles added by Carol.xlsx'), $(SqlStr $fileHash),
        'KNOWN', 'NEW_ARRIVAL_BLOCK_PARSER', 'PARSED', now())
on conflict (file_hash) do update set status='PARSED' returning id;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "source_files 失败：$($r.error)" -ForegroundColor Red; exit 1 }
$sourceFileId = $r.data[0].id
Write-Host "source_files.id = $sourceFileId" -ForegroundColor Green

# 列号
$COL = @{
  Item = 1; Desc = 2; Price = 3; PromoPrice = 4; SetupSize = 5; Feature = 6; Note = 7
  Collection = 8; CollMktCopy = 9; ProductMktCopy = 10; SellingFeatures = 11
  Style1 = 12; Style2 = 13; Style3 = 14; Color1 = 15; Color2 = 16; Color3 = 17
}
$blockLevelCols = @("Collection","CollMktCopy","ProductMktCopy","SellingFeatures","Style1","Style2","Style3","Color1","Color2","Color3")

$maxRowIdx = if ($Limit -gt 0) { [Math]::Min($Limit, $rows.Count - 1) } else { $rows.Count - 1 }

# -------------------------------------------------------------
# ① 切分 block：空行分隔
# -------------------------------------------------------------
$blocks = New-Object System.Collections.Generic.List[object]
$currentBlock = New-Object System.Collections.Generic.List[object]
for ($i = 1; $i -le $maxRowIdx; $i++) {
  $row = $rows[$i]
  $isBlank = $true
  foreach ($v in $row.Values) { if ("$v".Trim()) { $isBlank = $false; break } }
  if ($isBlank) {
    if ($currentBlock.Count -gt 0) { $blocks.Add($currentBlock); $currentBlock = New-Object System.Collections.Generic.List[object] }
    continue
  }
  $currentBlock.Add([pscustomobject]@{ RowIdx = $i; Row = $row })
}
if ($currentBlock.Count -gt 0) { $blocks.Add($currentBlock) }
Write-Host "切出 $($blocks.Count) 个 collection block"

# -------------------------------------------------------------
# ② 逐 block 解析
# -------------------------------------------------------------
$recordRows = New-Object System.Collections.Generic.List[string]
$totalItems = 0; $heroCount = 0; $memberCount = 0; $setCount = 0; $repeatCount = 0

for ($b = 0; $b -lt $blocks.Count; $b++) {
  $block = $blocks[$b]

  # block 级共享字段：block 内该列第一个非空值（同时兼容「只填一次」和「每行重复填」两种情况）
  $blockShared = @{}
  foreach ($colKey in $blockLevelCols) {
    foreach ($entry in $block) {
      $v = $entry.Row[$COL[$colKey]]
      if ($v -and "$v".Trim()) { $blockShared[$colKey] = "$v".Trim(); break }
    }
  }

  # Features 与批注：block 内所有非空值，不论挂在哪一行，甚至没有 Item No 的行也算
  $features = New-Object System.Collections.Generic.List[string]
  $notes    = New-Object System.Collections.Generic.List[string]
  foreach ($entry in $block) {
    $f = $entry.Row[$COL.Feature]
    if ($f -and "$f".Trim()) { [void]$features.Add("$f".Trim()) }
    $n = $entry.Row[$COL.Note]
    if ($n -and "$n".Trim()) { [void]$notes.Add("$n".Trim()) }
  }
  $blockPayload = @{
    collection_name = $blockShared["Collection"]
    collection_marketing_copy = $blockShared["CollMktCopy"]
    product_marketing_copy = $blockShared["ProductMktCopy"]
    selling_features_benefits = $blockShared["SellingFeatures"]
    styles = @($blockShared["Style1"], $blockShared["Style2"], $blockShared["Style3"]) | Where-Object { $_ }
    colors = @($blockShared["Color1"], $blockShared["Color2"], $blockShared["Color3"]) | Where-Object { $_ }
    features = @($features)
    internal_notes = @($notes)
  }
  $blockPayloadJson = ($blockPayload | ConvertTo-Json -Compress -Depth 5)

  # 逐行找有 Item No 的行，判定 block_role
  $seenInBlock = @{}
  $isFirstItem = $true
  foreach ($entry in $block) {
    $item = $entry.Row[$COL.Item]
    if (-not $item -or -not "$item".Trim()) { continue }
    $item = "$item".Trim()
    $totalItems++

    $role = $null
    if ($seenInBlock.ContainsKey($item)) {
      $role = "REPEAT_MARKER"; $repeatCount++
    } elseif ($item -match '\*') {
      $role = "SET"; $setCount++
    } elseif ($isFirstItem) {
      $role = "HERO"; $heroCount++
    } else {
      $role = "MEMBER"; $memberCount++
    }
    $seenInBlock[$item] = $true
    $isFirstItem = $false

    $desc  = $entry.Row[$COL.Desc]
    $price = $entry.Row[$COL.Price]
    $promo = $entry.Row[$COL.PromoPrice]
    $setup = $entry.Row[$COL.SetupSize]

    $rawPayload = @{
      row = $entry.RowIdx; item_no = $item; description = $desc
      unit_price = $price; promotional_price = $promo; setup_size = $setup
    }
    $normalizedPayload = @{
      description = $desc; unit_price = $price; promotional_price = $promo; setup_size = $setup
      collection_name = $blockPayload.collection_name
      styles = $blockPayload.styles; colors = $blockPayload.colors
    }

    $rawJson = ($rawPayload | ConvertTo-Json -Compress -Depth 5)
    $normJson = ($normalizedPayload | ConvertTo-Json -Compress -Depth 5)

    $recordRows.Add(@"
($(SqlStr $sourceFileId)::uuid, $(SqlStr $item), $b, $(SqlStr $role), $($entry.RowIdx),
 $(SqlStr $rawJson)::jsonb, $(SqlStr $normJson)::jsonb, $(SqlStr $blockPayloadJson)::jsonb)
"@.Trim())
  }
}

Write-Host "解析完成：$totalItems 个条目（HERO=$heroCount　MEMBER=$memberCount　SET=$setCount　REPEAT_MARKER=$repeatCount）"

# -------------------------------------------------------------
# ③ 写入 source_records
# -------------------------------------------------------------
Write-Host "`n=== 写入 source_records ===" -ForegroundColor Cyan
$batchSize = 50
$total = $recordRows.Count
$inserted = 0
for ($x = 0; $x -lt $total; $x += $batchSize) {
  $chunk = $recordRows.GetRange($x, [Math]::Min($batchSize, $total - $x))
  $sql = @"
insert into source_records
  (source_file_id, model_number, block_no, block_role, source_row, raw_payload, normalized_payload, block_payload, record_type)
select v.source_file_id, v.model_number, v.block_no, v.block_role, v.source_row,
       v.raw_payload, v.normalized_payload, v.block_payload, 'NEW_ARRIVAL_ITEM'
from (values $($chunk -join ",`n")) as v(source_file_id, model_number, block_no, block_role, source_row, raw_payload, normalized_payload, block_payload);
"@
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { Write-Host "批次 $x 失败：$($r.error)" -ForegroundColor Red; Write-Host $chunk[0]; exit 1 }
  $inserted += $chunk.Count
  Write-Host "  source_records: $inserted / $total"
}

# -------------------------------------------------------------
# ④ 预检（不写 batch 表，只是给 Workflow 1 提前探路）
# -------------------------------------------------------------
Write-Host "`n=== 预检：这批新品在 product_info_master 里的覆盖情况 ===" -ForegroundColor Cyan
$diagSql = @"
select
  count(*) filter (where block_role <> 'REPEAT_MARKER') as distinct_items,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.id is not null) as found,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.id is null) as missing,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.mbs_type = 'M') as as_m,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.mbs_type = 'B') as as_b,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.mbs_type = 'S') as as_s,
  count(*) filter (where block_role <> 'REPEAT_MARKER' and p.mbs_type is null and p.id is not null) as no_mbs
from source_records sr
left join product_info_master p on p.model_number = sr.model_number
where sr.source_file_id = '$sourceFileId';
"@
$r = Invoke-SbSql -SqlText $diagSql -EnvMap $envMap
if ($r.ok) { $r.data[0] | ConvertTo-Json }

$missSql = @"
select sr.model_number, sr.block_role
from source_records sr
left join product_info_master p on p.model_number = sr.model_number
where sr.source_file_id = '$sourceFileId' and sr.block_role <> 'REPEAT_MARKER' and p.id is null
order by sr.block_no;
"@
$r = Invoke-SbSql -SqlText $missSql -EnvMap $envMap
if ($r.ok -and $r.data.Count -gt 0) {
  Write-Host "`n找不到匹配产品的型号（会被 Workflow 1 判 MODEL_NOT_IN_CATALOG）：" -ForegroundColor Yellow
  $r.data | ForEach-Object { "  $($_.model_number) ($($_.block_role))" }
}

Write-Host "`n=== 完成 ===" -ForegroundColor Green
