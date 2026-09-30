# =============================================================
# setup_18_push_taxonomy.ps1
# 把拆分得到的类目词汇推到 Airtable 的 Taxonomy 表（单表，三个层级）。
#
# ★ 按 Scope 增量更新，不再"先清空再重建"。
#   Taxonomy 的行是 Prompt Manager 里 Scope 链接的目标；删掉一行，
#   指向它的 prompt 的作用域就被静默清空，那条 prompt 会悄悄变成兜底。
#   重建脚本本来是给数据刷新用的，不该有这种副作用。
#   现在：已存在的按 Scope 更新，缺的新增，多出来的报出来但不删。
#
# ★ 兜底行 "ALL" 由本脚本保证存在（Level = All，Category/Item Type 留空），
#   对应 resolve_prompt_version() 里两个都为 NULL 的那一级。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$AT_KEY = $envMap['AIRTABLE_PAT']
$BASE   = "app22cYroH3sMU0e7"
$TBL    = "tblSPlmguMuf86EHa"  # "Taxonomy Fields (view only)" - by ID, not name: the table was
                                # renamed from "Taxonomy" after this script was written, which
                                # silently 404'd every run since (Airtable resolves a path
                                # segment by name OR id; the old name stopped matching anything)

function AT($method, $path, $body) {
  $p = @{ Uri = "https://api.airtable.com/v0/$BASE/$path"; Method = $method
          Headers = @{ Authorization = "Bearer $AT_KEY" }; UseBasicParsing = $true; TimeoutSec = 60 }
  if ($body) { $p['ContentType'] = "application/json"
               $p['Body'] = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress)) }
  $r = Invoke-WebRequest @p
  if ($r.RawContentStream.Length -eq 0) { return $null }
  return ([System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
}

Write-Host "=== 读取现有行 ===" -ForegroundColor Cyan
$existing = @{}
$offset = $null
do {
  $path = "$TBL`?pageSize=100" + $(if ($offset) { "&offset=$offset" } else { "" })
  $page = AT GET $path $null
  foreach ($rec in $page.records) {
    $k = [string]$rec.fields.Scope
    if ($k) { $existing[$k] = $rec }
  }
  $offset = $page.offset
} while ($offset)
Write-Host "  $($existing.Count) 行"

Write-Host ""
Write-Host "=== 从 Supabase 取词汇 ===" -ForegroundColor Cyan
$sql = @"
select 'All' as level, null::text as cat, null::text as item,
       'ALL - every category (fallback)' as scope, count(*) as n
from product_info_master
union all
select 'Category', internal_category, null::text,
       internal_category, count(*)
from product_info_master where internal_category is not null
group by internal_category
union all
select 'Item Type', internal_category, internal_item_type,
       internal_category || ' | ' || internal_item_type, count(*)
from product_info_master
where internal_category is not null and internal_item_type is not null
group by internal_category, internal_item_type
order by 2 nulls first, 1 desc, 3;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
Write-Host "  $($r.data.Count) 行（$(($r.data | Where-Object {$_.level -eq 'Category'}).Count) 个 category + $(($r.data | Where-Object {$_.level -eq 'Item Type'}).Count) 个 item type + 1 个兜底）"

# 兜底行的 Scope 文案在 Airtable 里可能被人改过（用了破折号等），
# 按 Level 认它，而不是按名字，免得每次跑都新建一个重复的兜底行。
$allRow = $existing.Values | Where-Object { $_.fields.Level -eq 'All' } | Select-Object -First 1

Write-Host ""
Write-Host "=== 写入 Airtable（更新 / 新增）===" -ForegroundColor Cyan
$toCreate = @(); $toUpdate = @(); $seen = @{}
foreach ($row in $r.data) {
  $f = @{ 'Scope' = $row.scope; 'Level' = $row.level; 'Products' = [int]$row.n }
  if ($row.cat)  { $f['Category']  = $row.cat }
  if ($row.item) { $f['Item Type'] = $row.item }

  $hit = if ($row.level -eq 'All') { $allRow } else { $existing[[string]$row.scope] }
  if ($hit) {
    $seen[$hit.id] = $true
    # 兜底行的 Scope 名字不覆盖，尊重人手改过的文案
    if ($row.level -eq 'All') { $f.Remove('Scope') | Out-Null }
    $toUpdate += @{ id = $hit.id; fields = $f }
  } else {
    $toCreate += @{ fields = $f }
  }
}

foreach ($pair in @(@('PATCH', $toUpdate), @('POST', $toCreate))) {
  $method = $pair[0]; $recs = @($pair[1])
  for ($i = 0; $i -lt $recs.Count; $i += 10) {
    $chunk = $recs[$i..([Math]::Min($i + 9, $recs.Count - 1))]
    AT $method "$TBL" @{ records = @($chunk); typecast = $true } | Out-Null
  }
  if ($recs.Count) { Write-Host "  $method $($recs.Count) 行" }
}

$stale = $existing.Values | Where-Object { -not $seen[$_.id] }
if ($stale) {
  Write-Host ""
  Write-Host "=== Supabase 里已没有、但 Airtable 还留着的行（不自动删，可能有 prompt 指着）===" -ForegroundColor Yellow
  $stale | ForEach-Object { "  $($_.fields.Scope)" }
}
Write-Host ""
Write-Host "完成" -ForegroundColor Green
