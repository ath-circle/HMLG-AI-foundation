# =============================================================
# 【已停用 2026-10-13】不要再运行。
# 这个脚本写入的三张表（Category Mapping / Taxonomy Categories /
# Taxonomy Item Types）在 Airtable 里已经不存在了——旧 base "AEO copy"
# 和新 base "Listing Content" 里都没有，所以现在跑会直接报找不到表。
# 保留只是为了留个记录：当年这套分类映射是怎么推到 Airtable 的。
# =============================================================
#
# =============================================================
# setup_17_push_mapping_to_airtable.ps1
# 把 category_crosswalk + 未映射的 raw 值一起推到 Airtable 的 Category Mapping。
#
# 未映射的也放进去，是这张表最有价值的部分：不然"还缺什么"这件事
# 只存在于我跑过的一次查询里，没人会主动发现。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

$AT_KEY  = $envMap['AIRTABLE_PAT']
$BASE    = "appMOLYk1wSEpox1n"
$T_MAP   = "Category%20Mapping"
$T_CAT   = "Taxonomy%20Categories"
$T_ITEM  = "Taxonomy%20Item%20Types"

function AT($method, $path, $body) {
  $p = @{ Uri = "https://api.airtable.com/v0/$BASE/$path"; Method = $method
          Headers = @{ Authorization = "Bearer $AT_KEY" }; UseBasicParsing = $true; TimeoutSec = 60 }
  if ($body) { $p['ContentType'] = "application/json"
               $p['Body'] = [System.Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Depth 8 -Compress)) }
  $r = Invoke-WebRequest @p
  return ([System.Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray()) | ConvertFrom-Json)
}

# Airtable 侧的分类表 -> record id，用来填 linked record
Write-Host "=== 读取 Airtable 分类表 ===" -ForegroundColor Cyan
$catIds = @{}; $itemIds = @{}
(AT GET "$T_CAT" $null).records | ForEach-Object { $catIds[$_.fields.Category] = $_.id }
(AT GET "$T_ITEM`?pageSize=100" $null).records | ForEach-Object { $itemIds[$_.fields.'Item Type Key'] = $_.id }
Write-Host "  category $($catIds.Count) 个, item type $($itemIds.Count) 个"

# Supabase 侧：所有出现过的 raw 值 + 已有映射 + 产品数
Write-Host ""
Write-Host "=== 从 Supabase 取数据 ===" -ForegroundColor Cyan
$sql = @"
with raws as (
  select internal_category_raw as raw, count(*) as n
  from product_info_master where internal_category_raw is not null group by 1
)
select r.raw, r.n,
       cw.internal_category as cat, cw.internal_item_type as item
from raws r
left join category_crosswalk cw
       on cw.alias_source='WEBSITE_CATEGORY' and cw.alias_value = r.raw and cw.active
order by r.n desc;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host $r.error -ForegroundColor Red; exit 1 }
Write-Host "  $($r.data.Count) 行"

# 已存在的行（避免重复建）
$existing = @{}
(AT GET "$T_MAP`?pageSize=100" $null).records | ForEach-Object { $existing[$_.fields.'Website Category'] = $_.id }

$skipNote = @{
  'Mattress;Display Cubes' = 'Retail display fixture, not a product to list.'
  'Bedroom'  = 'Room level, not a product type. These are multi-piece sets that span categories - they need set handling, not a mapping row.'
  'Youth'    = 'Room level, not a product type. Multi-piece sets.'
  'Dining'   = 'Room level, not a product type. Multi-piece sets.'
  'Seating'  = 'Room level, not a product type. Multi-piece sets.'
  'Office'   = 'Room level, not a product type.'
  'Accent'   = 'Room level, not a product type.'
  'Mattress' = 'Room level, not a product type.'
  'Lighting' = 'Room level, not a product type.'
  'Media'    = 'Room level, not a product type.'
  'Occasional' = 'Room level, not a product type.'
}

$batch = New-Object System.Collections.Generic.List[object]
$created = 0; $updated = 0

foreach ($row in $r.data) {
  $fields = @{
    'Website Category' = $row.raw
    'Products'         = [int]$row.n
  }
  if ($row.cat -and $row.item) {
    $fields['Status'] = 'Mapped'
    if ($catIds.ContainsKey($row.cat))  { $fields['Category']  = @($catIds[$row.cat]) }
    $key = "$($row.cat) | $($row.item)"
    if ($itemIds.ContainsKey($key))     { $fields['Item Type'] = @($itemIds[$key]) }
  } elseif ($skipNote.ContainsKey($row.raw) -or $row.raw -like '*|*') {
    $fields['Status'] = 'Intentionally Skipped'
    $fields['Note']   = if ($skipNote.ContainsKey($row.raw)) { $skipNote[$row.raw] }
                        else { 'Several categories joined together - one product spanning many types. Needs set handling.' }
  } else {
    $fields['Status'] = 'Gap'
    $fields['Note']   = 'No mapping yet, so these products are skipped. Pick a Category and Item Type, then tick Publish.'
  }

  if ($existing.ContainsKey($row.raw)) {
    $batch.Add(@{ id = $existing[$row.raw]; fields = $fields }); $updated++
  } else {
    $batch.Add(@{ fields = $fields }); $created++
  }
}

Write-Host ""
Write-Host "=== 写入 Airtable（新建 $created，更新 $updated）===" -ForegroundColor Cyan
for ($i = 0; $i -lt $batch.Count; $i += 10) {
  $chunk = $batch.GetRange($i, [Math]::Min(10, $batch.Count - $i))
  $upd = $chunk | Where-Object { $_.id }
  $new = $chunk | Where-Object { -not $_.id }
  if ($upd) { AT PATCH "$T_MAP" @{ records = @($upd); typecast = $true } | Out-Null }
  if ($new) { AT POST  "$T_MAP" @{ records = @($new); typecast = $true } | Out-Null }
  Write-Host "  $([Math]::Min($i+10, $batch.Count)) / $($batch.Count)"
}
Write-Host "完成" -ForegroundColor Green
