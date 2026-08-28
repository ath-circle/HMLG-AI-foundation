# =============================================================
# setup_19_remap_selection_rules.ps1
# 把选品规则从选品指南词汇重映射到网站词汇（产品现在带的那套）。
#
# 建 rule_set_version 2，v1 转 RETIRED 而不是删除——原始指南的判定
# 是业务事实，将来指南更新时要拿它对照。
#
# 一条指南规则可能对应多个网站类目（Dining Table 对应三种），展开成多条；
# 条件（尺寸/包装）原样复制。
#
# ★ 一处刻意的保守选择：
#   网站只有 Bedroom|Beds / Youth|Beds，而指南区分
#     Bed Set  DO_NOT_ADD ／ Metal Bed  ADD_ALL
#     Upholstered Bed  ADD_ALL ／ Other Beds  QUALIFIED_ONLY
#   网站类目按尺寸切，没有"构造/是否套装"这个维度，四条合不成一条。
#   这里取 Other Beds 的 QUALIFIED_ONLY 交人工判断，而不是取 ADD_ALL
#   把指南明确说不要上架的套装自动上架。
#
# ★ 结构上用扁平元组而不是嵌套数组：
#   PowerShell 会把 @(@('a','b')) 这种单元素嵌套数组摊平成两个字符串，
#   于是 $x[0] 取到的是 'a' 的首字符。踩过一次，不再给机会。
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

# 指南category | 指南item | 网站category | 网站item
$pairs = @(
  'Upholstery|Accent Chair|Seating|Accent Chairs',
  'Upholstery|Chair|Seating|Chairs',
  'Upholstery|Love Seat|Seating|Love Seats',
  'Upholstery|Ottoman/Bench|Seating|Ottomans & Benches',
  'Upholstery|Ottoman/Bench|Accent|Ottomans & Benches',
  'Upholstery|Recliner|Seating|Recliners',
  'Upholstery|Recliner|Seating|Lift Chairs',
  'Upholstery|Sectional|Seating|Sectionals',
  'Upholstery|Sofa|Seating|Sofas',

  'Bedroom|Chest|Bedroom|Chests',
  'Bedroom|Dresser|Bedroom|Dressers',
  'Bedroom|Mirror|Bedroom|Dresser Mirrors',
  'Bedroom|Nightstand|Bedroom|Night Stands',
  'Bedroom|TV Chest|Bedroom|Media Chests',
  'Bedroom|Other Beds|Bedroom|Beds',

  'Dining|Barstool|Dining|Counter & Bar Height Chairs',
  'Dining|Barstool|Dining|Counter & Bar Height Stools',
  'Dining|Bench|Dining|Dining Benches',
  'Dining|Bench|Dining|Counter & Bar Height Benches',
  'Dining|Buffet|Dining|Servers & Buffets',
  'Dining|Dining Chair|Dining|Dining Room Chairs',
  'Dining|Dining Table|Dining|Dining Room Tables',
  'Dining|Dining Table|Dining|Counter & Bar Height Tables',
  'Dining|Dining Table|Dining|Dining Tables',
  'Dining|Hutch|Dining|China Cabinets & China Hutches',
  'Dining|Packed Dining Set|Dining|Dining Sets',

  'Home|Bench|Bedroom|Stools & Benches',
  'Home|Cabinet|Office|File Cabinets',
  'Home|Desk Chair|Office|Desk Chairs',
  'Home|Desk Chair|Youth|Desk Chairs',
  'Home|Side Pier/Bookcase|Office|Bookcases & Shelves',
  'Home|Side Pier/Bookcase|Media|Bookcases & Shelves',
  'Home|TV Stand|Media|TV Stands',
  'Home|Writing Desk|Office|Desks',
  'Home|Writing Desk|Youth|Desks',

  'Mattress|Mattress|Mattress|Mattresses',
  'Mattress|Pillow|Mattress|Pillows',

  'Occassional|Coffee Table|Occasional|Cocktail Tables',
  'Occassional|Console Set|Occasional|Occasional Sets',
  'Occassional|Console Table|Occasional|Sofa Tables',
  'Occassional|Side Table|Occasional|End & Side Tables',

  'Youth|Bunkbed|Youth|Bunk & Loft Beds',
  'Youth|Chest|Youth|Youth Chest Of Drawers',
  'Youth|Daybed|Youth|Daybeds & Trundle Beds',
  'Youth|Dresser|Youth|Youth Dressers',
  'Youth|Mirror|Youth|Youth Dresser Mirrors',
  'Youth|Nightstand|Youth|Youth Night Stands',
  'Youth|Other Beds|Youth|Beds',
  'Youth|TV Chest|Youth|Youth Media Chests'
)

# 先清掉上一次跑错的 v2
Invoke-SbSql -SqlText "delete from selection_rules where rule_set_version=2;" -EnvMap $envMap | Out-Null

Write-Host "=== 展开映射 ===" -ForegroundColor Cyan
$rows = New-Object System.Collections.Generic.List[string]
$seq = 0
foreach ($p in $pairs) {
  $parts = $p -split '\|'
  if ($parts.Count -ne 4) { Write-Host "  格式错误: $p" -ForegroundColor Red; exit 1 }
  $seq++
  $rows.Add("($(SqlStr $parts[0]), $(SqlStr $parts[1]), $(SqlStr $parts[2]), $(SqlStr $parts[3]), $seq)")
}
Write-Host "  $($rows.Count) 条网站规则"

# 抽样验证拆分正确（上次就是这里错的）
Write-Host "  抽样: $($rows[0])" -ForegroundColor DarkGray

$sql = @"
with m(gcat, gitem, wcat, witem, seq) as (values $($rows -join ",`n"))
insert into selection_rules
  (marketplace_id, rule_set_code, rule_set_version, rule_ref, priority,
   internal_category, internal_item_type, selection_mode,
   size_condition, package_condition, other_condition, dependency_rule, status, notes)
select sr.marketplace_id, sr.rule_set_code, 2,
       'W-' || lpad(m.seq::text, 3, '0'), m.seq,
       m.wcat, m.witem, sr.selection_mode,
       sr.size_condition, sr.package_condition, sr.other_condition, sr.dependency_rule,
       'ACTIVE',
       format('From Selection Guide rule "%s | %s"', m.gcat, m.gitem)
from m
join selection_rules sr
  on sr.internal_category = m.gcat and sr.internal_item_type = m.gitem
 and sr.rule_set_version = 1;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }

Invoke-SbSql -SqlText "update selection_rules set status='RETIRED', updated_at=now() where rule_set_version=1 and status<>'RETIRED';" -EnvMap $envMap | Out-Null

$r = Invoke-SbSql -SqlText "select count(*) as n from selection_rules where rule_set_version=2;" -EnvMap $envMap
Write-Host "  插入 $($r.data[0].n) 条，v1 已转 RETIRED" -ForegroundColor Green

Write-Host ""
Write-Host "=== 匹配率 ===" -ForegroundColor Cyan
$sql = @"
select count(*) as total,
  count(*) filter (where exists (
    select 1 from selection_rules sr
    where sr.internal_category=p.internal_category
      and sr.internal_item_type=p.internal_item_type and sr.status='ACTIVE')) as matched
from product_info_master p where p.internal_item_type is not null;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) {
  $d = $r.data[0]
  $pct = [math]::Round(100.0*[int]$d.matched/[int]$d.total,1)
  "  $($d.matched) / $($d.total) 个产品能匹配到规则  =  $pct%"
}

Write-Host ""
Write-Host "=== 有产品但无规则（标为待人工判断）===" -ForegroundColor Cyan
$sql = @"
select p.internal_category as cat, p.internal_item_type as item, count(*) as n
from product_info_master p
where p.internal_item_type is not null
  and not exists (select 1 from selection_rules sr
                  where sr.internal_category=p.internal_category
                    and sr.internal_item_type=p.internal_item_type and sr.status='ACTIVE')
group by 1,2 order by n desc limit 15;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok -and $r.data.Count -gt 0) { $r.data | ForEach-Object { "  {0,5}  {1} | {2}" -f $_.n, $_.cat, $_.item } }
else { Write-Host "  无" -ForegroundColor Green }
