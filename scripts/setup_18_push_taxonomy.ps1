# =============================================================
# setup_18_push_taxonomy.ps1
# 把拆分得到的类目词汇推到 Airtable 的 Taxonomy 表（单表，两个层级）。
# 可重复运行：先清空再重建，保证和 Supabase 一致。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv
$AT_KEY = $envMap['AIRTABLE_PAT']
$BASE   = "app22cYroH3sMU0e7"
$TBL    = "Taxonomy"

function AT($method, $path, $body) {
  $p = @{ Uri = "https://api.airtable.com/v0/$BASE/$path"; Method = $method
          Headers = @{ Authorization = "Bearer $AT_KEY" }; UseBasicParsing = $true; TimeoutSec = 60 }
  if ($body) { $p['ContentType'] = "application/json"
               $p['Body'] = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress)) }
  $r = Invoke-WebRequest @p
  if ($r.RawContentStream.Length -eq 0) { return $null }
  return ([System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
}

Write-Host "=== 清空现有行 ===" -ForegroundColor Cyan
do {
  $page = AT GET "$TBL`?pageSize=100" $null
  $ids = $page.records | ForEach-Object { $_.id }
  if ($ids) {
    for ($i=0; $i -lt $ids.Count; $i+=10) {
      $chunk = $ids[$i..([Math]::Min($i+9, $ids.Count-1))]
      $q = ($chunk | ForEach-Object { "records[]=$_" }) -join "&"
      AT DELETE "$TBL`?$q" $null | Out-Null
    }
  }
} while ($ids -and $ids.Count -gt 0)
Write-Host "  完成"

Write-Host ""
Write-Host "=== 从 Supabase 取词汇 ===" -ForegroundColor Cyan
$sql = @"
select 'Category' as level, internal_category as cat, null::text as item,
       internal_category as scope, count(*) as n
from product_info_master where internal_category is not null
group by internal_category
union all
select 'Item Type', internal_category, internal_item_type,
       internal_category || ' | ' || internal_item_type, count(*)
from product_info_master
where internal_category is not null and internal_item_type is not null
group by internal_category, internal_item_type
order by 2, 1 desc, 3;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
Write-Host "  $($r.data.Count) 行（$(($r.data | Where-Object {$_.level -eq 'Category'}).Count) 个 category + $(($r.data | Where-Object {$_.level -eq 'Item Type'}).Count) 个 item type）"

$recs = $r.data | ForEach-Object {
  $f = @{ 'Scope' = $_.scope; 'Level' = $_.level; 'Category' = $_.cat; 'Products' = [int]$_.n }
  if ($_.item) { $f['Item Type'] = $_.item }
  @{ fields = $f }
}

Write-Host ""
Write-Host "=== 写入 Airtable ===" -ForegroundColor Cyan
for ($i=0; $i -lt $recs.Count; $i+=10) {
  $chunk = $recs[$i..([Math]::Min($i+9, $recs.Count-1))]
  AT POST "$TBL" @{ records = @($chunk); typecast = $true } | Out-Null
  Write-Host "  $([Math]::Min($i+10, $recs.Count)) / $($recs.Count)"
}
Write-Host "完成" -ForegroundColor Green
