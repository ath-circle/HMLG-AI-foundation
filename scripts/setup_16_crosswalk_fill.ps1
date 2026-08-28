# =============================================================
# setup_16_crosswalk_fill.ps1
# 把网站类目字符串补进 category_crosswalk，让更多产品拿到 internal_category_code。
#
# 目标词汇以 selection_rules（真实选品指南 47 条）为准。
#
# 一个刻意的取舍：能精确对上选品指南词汇的就用它；对不上的（躺椅、
# futon、衣帽架、户外…）我新建 item_type，而不是硬塞进"最接近"的那个。
# 塞错的后果是选品规则会套用一条本不该适用的规则，比"匹配不到规则、
# 交人工判断"糟糕得多——后者至少是可见的。
#
# 不映射的：
#   Mattress;Display Cubes  零售陈列道具，不是要上架的商品
#   房间级的粗类目（Bedroom / Youth / Dining / Seating）
#     它们是套装产品，横跨多个类目，需要套装专属处理，不是映射能解决的
# =============================================================
. "$PSScriptRoot\lib_supabase.ps1"
$envMap = Get-SbEnv

# alias_value | code | internal_category | internal_item_type
$map = @(
  @('Dining;Dining Sets',                    'DIN_SET',           'Dining',      'Packed Dining Set'),
  @('Dining;Counter & Bar Height Chairs',    'DIN_BARSTOOL',      'Dining',      'Barstool'),
  @('Dining;Counter & Bar Height Benches',   'DIN_BENCH',         'Dining',      'Bench'),
  @('Dining;Counter & Bar Height Tables',    'DIN_TABLE',         'Dining',      'Dining Table'),
  @('Dining;Dining Tables',                  'DIN_TABLE',         'Dining',      'Dining Table'),
  @('Dining;Servers & Buffets',              'DIN_BUFFET',        'Dining',      'Buffet'),
  @('Dining;China Cabinets & China Hutches', 'DIN_HUTCH',         'Dining',      'Hutch'),
  @('Dining;Bar Furniture',                  'DIN_BAR',           'Dining',      'Bar Furniture'),

  @('Occasional;End & Side Tables',          'OCC_SIDE_TABLE',    'Occassional', 'Side Table'),
  @('Occasional;Cocktail Tables',            'OCC_COFFEE_TABLE',  'Occassional', 'Coffee Table'),
  @('Occasional;Sofa Tables',                'OCC_CONSOLE_TABLE', 'Occassional', 'Console Table'),
  @('Occasional;Occasional Sets',            'OCC_CONSOLE_SET',   'Occassional', 'Console Set'),

  @('Bedroom;Queen Beds',                    'BED_OTHER_BED',     'Bedroom',     'Other Beds'),
  @('Bedroom;King Beds',                     'BED_OTHER_BED',     'Bedroom',     'Other Beds'),
  @('Bedroom;Full Beds',                     'BED_OTHER_BED',     'Bedroom',     'Other Beds'),
  @('Bedroom;Media Chests',                  'BED_TV_CHEST',      'Bedroom',     'TV Chest'),
  @('Bedroom;Stools & Benches',              'HOM_BENCH',         'Home',        'Bench'),

  @('Youth;Twin Beds',                       'YTH_OTHER_BED',     'Youth',       'Other Beds'),
  @('Youth;Full Beds',                       'YTH_OTHER_BED',     'Youth',       'Other Beds'),
  @('Youth;Bunk & Loft Beds',                'YTH_BUNKBED',       'Youth',       'Bunkbed'),
  @('Youth;Daybeds & Trundle Beds',          'YTH_DAYBED',        'Youth',       'Daybed'),
  @('Youth;Youth Dressers',                  'YTH_DRESSER',       'Youth',       'Dresser'),
  @('Youth;Youth Dresser Mirrors',           'YTH_MIRROR',        'Youth',       'Mirror'),
  @('Youth;Youth Night Stands',              'YTH_NIGHTSTAND',    'Youth',       'Nightstand'),
  @('Youth;Youth Chest Of Drawers',          'YTH_CHEST',         'Youth',       'Chest'),
  @('Youth;Youth Media Chests',              'YTH_TV_CHEST',      'Youth',       'TV Chest'),
  @('Youth;Youth Armoires',                  'YTH_ARMOIRE',       'Youth',       'Armoire'),
  @('Youth;Desks',                           'HOM_DESK',          'Home',        'Writing Desk'),
  @('Youth;Desk Chairs',                     'HOM_DESK_CHAIR',    'Home',        'Desk Chair'),

  @('Office;Desks',                          'HOM_DESK',          'Home',        'Writing Desk'),
  @('Office;Desk Chairs',                    'HOM_DESK_CHAIR',    'Home',        'Desk Chair'),
  @('Office;Bookcases & Shelves',            'HOM_BOOKCASE',      'Home',        'Side Pier/Bookcase'),
  @('Office;File Cabinets',                  'HOM_CABINET',       'Home',        'Cabinet'),
  @('Media;TV Stands',                       'HOM_TV_STAND',      'Home',        'TV Stand'),
  @('Media;Bookcases & Shelves',             'HOM_BOOKCASE',      'Home',        'Side Pier/Bookcase'),

  @('Seating;Lift Chairs',                   'UPH_RECLINER',      'Upholstery',  'Recliner'),
  @('Accent;Ottomans & Benches',             'UPH_OTTOMAN',       'Upholstery',  'Ottoman/Bench'),

  @('Mattress;Twin Mattresses',              'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;Twin XL Mattresses',           'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;Full Mattresses',              'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;Queen Mattresses',             'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;Eastern King Mattresses',      'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;California King Mattresses',   'MAT_MATTRESS',      'Mattress',    'Mattress'),
  @('Mattress;Pillows',                      'MAT_PILLOW',        'Mattress',    'Pillow'),
  @('Mattress;Bed Frames',                   'BED_OTHER_BED',     'Bedroom',     'Other Beds'),

  # 以下 item_type 选品指南里还没有，新建而不是硬套。
  # 结果是这些产品会被标成「匹配不到选品规则」交人工判断——这是想要的行为。
  @('Seating;Chaises',                       'UPH_CHAISE',        'Upholstery',  'Chaise'),
  @('Seating;Futons & Click-Clacks',         'UPH_FUTON',         'Upholstery',  'Futon'),
  @('Accent;Coat Racks',                     'HOM_COAT_RACK',     'Home',        'Coat Rack'),
  @('Accent;Wall Mirrors',                   'HOM_MIRROR',        'Home',        'Mirror'),
  @('Lighting;Table Lamps',                  'LGT_TABLE_LAMP',    'Lighting',    'Table Lamp'),
  @('Outdoor;Outdoor Chaises',               'OUT_CHAISE',        'Outdoor',     'Chaise'),
  @('Outdoor;Outdoor Sectionals',            'OUT_SECTIONAL',     'Outdoor',     'Sectional')
)

Write-Host "=== 写入 category_crosswalk（$($map.Count) 条）===" -ForegroundColor Cyan
$rows = $map | ForEach-Object {
  "($(SqlStr 'WEBSITE_CATEGORY'), $(SqlStr $_[0]), $(SqlStr $_[1]), $(SqlStr $_[2]), $(SqlStr $_[3]))"
}
$sql = @"
insert into category_crosswalk (alias_source, alias_value, internal_category_code, internal_category, internal_item_type, active)
select v.alias_source, v.alias_value, v.code, v.cat, v.item_type, true
from (values $($rows -join ",`n")) as v(alias_source, alias_value, code, cat, item_type)
on conflict (alias_source, alias_value) do update set
  internal_category_code = excluded.internal_category_code,
  internal_category      = excluded.internal_category,
  internal_item_type     = excluded.internal_item_type,
  active                 = true,
  updated_at             = now();
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  完成" -ForegroundColor Green

Write-Host ""
Write-Host "=== 回填 product_info_master.internal_category_code ===" -ForegroundColor Cyan
$sql = @"
update product_info_master p
set internal_category_code = cw.internal_category_code,
    updated_at = now()
from category_crosswalk cw
where cw.alias_source = 'WEBSITE_CATEGORY'
  and cw.active
  and p.internal_category_raw = cw.alias_value
  and p.internal_category_code is distinct from cw.internal_category_code;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if (-not $r.ok) { Write-Host "失败: $($r.error)" -ForegroundColor Red; exit 1 }
Write-Host "  完成" -ForegroundColor Green

Write-Host ""
Write-Host "=== 覆盖率变化 ===" -ForegroundColor Cyan
$sql = @"
select count(*) as total,
       count(*) filter (where internal_category_code is not null) as has_code,
       round(100.0 * count(*) filter (where internal_category_code is not null) / count(*), 1) as pct
from product_info_master;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) { "  $($r.data[0].has_code) / $($r.data[0].total)  =  $($r.data[0].pct)%" }

Write-Host ""
Write-Host "=== 仍未映射的（按剩余量）===" -ForegroundColor Cyan
$sql = @"
select coalesce(internal_category_raw,'(raw 也为空)') as raw, count(*) as n
from product_info_master where internal_category_code is null
group by 1 order by n desc limit 10;
"@
$r = Invoke-SbSql -SqlText $sql -EnvMap $envMap
if ($r.ok) { $r.data | ForEach-Object { "  $($_.n.ToString().PadLeft(5))  $($_.raw.Substring(0,[Math]::Min(70,$_.raw.Length)))" } }
