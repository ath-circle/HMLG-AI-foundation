# =============================================================
# import_18_filled_examples.ps1
# 把历史模板里真实填过的商品行导进 template_filled_examples（sql/68）
#
# 每个启用中的模板版本：读它的原文件主表，从数据起始行往下，
# 每一行先对上我们的产品，再把这一行所有非空格子存下来。
#
# 对产品的三种方式（实测各平台 SKU 写法不同）：
#   MODEL         格子 = 我们的型号                       （THD）
#   MODEL_PREFIX  去掉 2–3 位数字 + 1 个字母的平台前缀   （Wayfair 20S4208BLK-1、Overstock 194S9745BE-3、Walmart 210S1281F3S）
#   UPC           纯数字 11–14 位，去掉前导 0 后 = 我们的 UPC（GTIN 00194840404095）
# Amazon 的样例是 Lexicon 品牌的商品，型号和 UPC 都不在我们的资料里，只能学固定值。
#
# 可以重复跑：每个模板版本先删后写。
# =============================================================
. "$PSScriptRoot\lib_xlsx.ps1"
. "$PSScriptRoot\lib_supabase.ps1"

$envMap = Get-SbEnv
$root = "C:\Users\user\Desktop\Yuan\taxonomy spec ai listing\Marketplace posting Templates"
$folder = @{ WFAIR = 'Wayfair'; OVSTK = 'Overstock'; AMZLEX = 'Amazon'; WMDV = 'Walmart'; HD = 'THD'; HD_ITEM_CREATE = 'THD'; HD_SUPPLY_CHAIN = 'THD' }

function Run($sql, $what) {
  $r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
  if (-not $r.ok) { throw "$what 失败: $($r.error)" }
  return $r.data
}

$byModel = @{}; $byUpc = @{}
foreach ($r in (Run "select id, upper(model_number) m from product_info_master where length(model_number) >= 5" "读型号")) { $byModel[$r.m] = $r.id }
foreach ($r in (Run "select id, ltrim(upc, '0') u from product_info_master where upc is not null union all select id, ltrim(u, '0') from product_info_master, unnest(master_upc) u" "读 UPC")) { if ($r.u) { $byUpc[$r.u] = $r.id } }

function Match-Product($v) {
  $s = "$v".Trim().ToUpper()
  if ($s.Length -lt 5) { return $null }
  if ($byModel.ContainsKey($s)) { return @{ id = $byModel[$s]; by = 'MODEL'; sku = $s } }
  if ($s -match '^\d{2,3}[A-Z](.{4,})$' -and $byModel.ContainsKey($Matches[1])) { return @{ id = $byModel[$Matches[1]]; by = 'MODEL_PREFIX'; sku = $s } }
  if ($s -match '^\d{11,14}$' -and $byUpc.ContainsKey($s.TrimStart('0'))) { return @{ id = $byUpc[$s.TrimStart('0')]; by = 'UPC'; sku = $s } }
  return $null
}

$tvs = Run @"
select tv.id, m.marketplace_code mp, tv.file_name, s->>'name' sheet, (s->>'data_start_row')::int ds
  from template_versions tv
  join marketplaces m on m.id = tv.marketplace_id
  cross join lateral (select x from jsonb_array_elements(tv.sheets) x where x->>'role' = 'PRIMARY' limit 1) p(s)
 where tv.status = 'ACTIVE'
 order by 2, 3
"@ "读模板版本"

$summary = @()
foreach ($t in $tvs) {
  $path = Join-Path (Join-Path $root $folder[$t.mp]) $t.file_name
  if (-not (Test-Path $path)) { Write-Host "  找不到文件：$($t.file_name)" -ForegroundColor Yellow; continue }
  $rows = Read-XlsxSheet -Path $path -SheetName $t.sheet

  $cells = New-Object System.Collections.Generic.List[object]
  $nRows = 0; $nMatched = 0
  for ($i = $t.ds - 1; $i -lt $rows.Count; $i++) {
    $row = $rows[$i]
    if ($row.Keys.Count -lt 3) { continue }
    $nRows++
    $hit = $null
    foreach ($k in ($row.Keys | Sort-Object)) { $hit = Match-Product $row[$k]; if ($hit) { break } }
    if ($hit) { $nMatched++ }
    foreach ($k in $row.Keys) {
      $v = "$($row[$k])".Trim()
      if (-not $v) { continue }
      if ($v.Length -gt 2000) { $v = $v.Substring(0, 2000) }
      $cells.Add([ordered]@{ row_no = $i + 1; col = [int]$k; value = $v
                             product_id = $(if ($hit) { $hit.id } else { $null })
                             by = $(if ($hit) { $hit.by } else { $null })
                             sku = $(if ($hit) { $hit.sku } else { $null }) })
    }
  }

  Run "delete from template_filled_examples where template_version_id = $(SqlStr $t.id)::uuid;" "清旧数据" | Out-Null
  for ($x = 0; $x -lt $cells.Count; $x += 1500) {
    $chunk = $cells.GetRange($x, [Math]::Min(1500, $cells.Count - $x))
    $json = ConvertTo-Json -Compress -Depth 4 -InputObject @($chunk)
    Run @"
insert into template_filled_examples (template_version_id, sheet_name, row_no, product_id, matched_by, source_sku, column_index, value)
select $(SqlStr $t.id)::uuid, $(SqlStr $t.sheet), x.row_no, x.product_id, x.by, x.sku, x.col, x.value
  from jsonb_to_recordset($(SqlStr $json)::jsonb) as x(row_no int, col int, value text, product_id uuid, by text, sku text);
"@ "写入实例" | Out-Null
  }
  Write-Host ("  [{0}] {1}: {2} 行，对上产品 {3} 行，{4} 个格子" -f $t.mp, $t.file_name, $nRows, $nMatched, $cells.Count)
  $summary += [pscustomobject]@{ mp = $t.mp; rows = $nRows; matched = $nMatched; cells = $cells.Count }
}

"`n汇总："
$summary | Group-Object mp | ForEach-Object {
  "{0,-16} 行 {1,4}  对上产品 {2,4}  格子 {3,6}" -f $_.Name, ($_.Group | Measure-Object rows -Sum).Sum,
    ($_.Group | Measure-Object matched -Sum).Sum, ($_.Group | Measure-Object cells -Sum).Sum
}
