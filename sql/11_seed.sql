-- =============================================================
-- 11 · 种子数据
-- 全部来自对参考文件的实测，不是编的
-- =============================================================


-- -------------------------------------------------------------
-- 平台
-- marketplace_code 取值与 ERP 的 UPC Code Type 保持一致
-- -------------------------------------------------------------
insert into marketplaces (marketplace_code, marketplace_name, default_market) values
  ('WFAIR',  'Wayfair',            'US'),
  ('OVSTK',  'Overstock',          'US'),
  ('AMZLEX', 'Amazon (Lexicon)',   'US'),
  ('WMDV',   'Walmart',            'US'),
  ('HD',     'Home Depot',         'US')
on conflict (marketplace_code) do nothing;

-- Wayfair_LA 是同一套字段 schema 的另一个账号
insert into marketplaces (marketplace_code, marketplace_name, default_market, parent_marketplace_id)
select 'WFAIR_LA', 'Wayfair LA', 'US', id from marketplaces where marketplace_code = 'WFAIR'
on conflict (marketplace_code) do nothing;


-- -------------------------------------------------------------
-- 内部字段词汇表
-- 存主档列的
-- -------------------------------------------------------------
insert into canonical_fields
  (field_code, display_name, data_type, default_unit, storage_type, storage_ref, source_priority, tolerance)
values
  ('model_number',      '型号',       'TEXT',  null, 'MASTER_COLUMN','model_number',      '{CATALOG_MODEL,WEBSITE_EXPORT,PRODUCT_INFO}', null),
  ('description',       '简述',       'TEXT',  null, 'MASTER_COLUMN','description',       '{WEBSITE_EXPORT,CATALOG_MODEL,PRODUCT_INFO}', null),
  ('long_description',  '详述',       'TEXT',  null, 'MASTER_COLUMN','long_description',  '{WEBSITE_EXPORT}', null),
  ('collection_name',   '系列名',     'TEXT',  null, 'MASTER_COLUMN','collection_name',   '{WEBSITE_EXPORT,PRODUCT_INFO}', null),
  ('country_of_origin', '原产国',     'TEXT',  null, 'MASTER_COLUMN','country_of_origin', '{CATALOG_MODEL,WEBSITE_EXPORT}', null),
  ('cbf',               '材积',       'NUMBER','cbf','MASTER_COLUMN','cbf',               '{CATALOG_MODEL,WEBSITE_EXPORT,PRODUCT_INFO}', 2),
  ('gross_weight',      '毛重',       'NUMBER','lb', 'MASTER_COLUMN','gross_weight',      '{CATALOG_MODEL,WEBSITE_EXPORT,PRODUCT_INFO}', 2),
  ('net_weight',        '净重',       'NUMBER','lb', 'MASTER_COLUMN','net_weight',        '{CATALOG_MODEL,WEBSITE_EXPORT,PRODUCT_INFO}', 2),
  ('unit_price',        '单价',       'NUMBER','usd','MASTER_COLUMN','unit_price',        '{WEBSITE_EXPORT}', null),
  ('promo_price',       '促销价',     'NUMBER','usd','MASTER_COLUMN','promo_price',       '{WEBSITE_EXPORT}', null),
  ('fabric_color',      '面料颜色',   'TEXT',  null, 'MASTER_COLUMN','fabric_color',      '{WEBSITE_EXPORT,PRODUCT_INFO}', null),
  ('fabric_content',    '面料成分',   'TEXT',  null, 'MASTER_COLUMN','fabric_content',    '{PRODUCT_INFO,WEBSITE_EXPORT}', null),
  ('fabric_type',       '面料类型',   'TEXT',  null, 'MASTER_COLUMN','fabric_type',       '{PRODUCT_INFO,WEBSITE_EXPORT}', null),
  ('fabric_cleaning_code','清洁代码', 'TEXT',  null, 'MASTER_COLUMN','fabric_cleaning_code','{PRODUCT_INFO,WEBSITE_EXPORT}', null),
  ('packing_standard',  '包装标准',   'TEXT',  null, 'MASTER_COLUMN','packing_standard',  '{PRODUCT_INFO}', null),
  ('carton_burst_strength','碳裂强度','TEXT',  null, 'MASTER_COLUMN','carton_burst_strength','{PRODUCT_INFO}', null),
  ('variant_group_key', '变体分组键', 'TEXT',  null, 'MASTER_COLUMN','variant_group_key', '{PRODUCT_INFO,CATALOG_MODEL}', null)
on conflict (field_code) do nothing;

-- 存属性表的（分类专属规格）
-- 取自网站导出 Additional Dimension 的实测 Top 标签
insert into canonical_fields
  (field_code, display_name, data_type, default_unit, storage_type, source_priority)
values
  ('seat_height',        '座高',       'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('seat_depth',         '座深',       'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('seat_width',         '座宽',       'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('arm_height',         '扶手高',     'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('arm_width',          '扶手宽',     'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('doorway_width',      '过门宽度',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT,PRODUCT_INFO}'),
  ('leg_height',         '腿高',       'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('headboard_width',    '床头板宽',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('headboard_height',   '床头板高',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('footboard_width',    '床尾板宽',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('footboard_height',   '床尾板高',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('rail_to_floor',      '床栏离地',   'NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('drawer_interior',    '抽屉内径',   'TEXT',  'in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('shelf_interior',     '隔层内径',   'TEXT',  'in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('weight_capacity',    '承重',       'NUMBER','lb','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('swivel',             '可旋转',     'BOOL',  null,'ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('assembly_required',  '需要组装',   'BOOL',  null,'ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('required_back_clearance','靠背间距','NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('fully_reclined_length','完全后仰长','NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('fully_reclined_height','完全后仰高','NUMBER','in','ATTRIBUTE','{WEBSITE_EXPORT}'),
  ('pillow_dimension',   '抱枕尺寸',   'TEXT',  'in','ATTRIBUTE','{WEBSITE_EXPORT,PRODUCT_INFO}'),
  ('overall_width',      '整体宽',     'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('overall_depth',      '整体深',     'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('overall_height',     '整体高',     'NUMBER','in','ATTRIBUTE','{PRODUCT_INFO,WEBSITE_EXPORT}'),
  ('seat_construction',  '座椅构造',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('back_construction',  '靠背构造',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('frame_material',     '框架材质',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('leg_material',       '腿部材质',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('leg_finish',         '腿部饰面',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('arm_style',          '扶手样式',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}'),
  ('back_style',         '靠背样式',   'TEXT',  null,'ATTRIBUTE','{PRODUCT_INFO}')
on conflict (field_code) do nothing;


-- -------------------------------------------------------------
-- 自由文本标签别名
-- 实测：17,767 个 Additional Dimension 值里只有 17 个不符合「标签: 值」格式，
-- 168 个不同标签，下面这些覆盖约 85%
-- -------------------------------------------------------------
insert into attribute_label_aliases (raw_label, canonical_field_id, default_unit)
select v.lbl, cf.id, v.unit
from (values
  ('seat height','seat_height','in'),
  ('seat depth','seat_depth','in'),
  ('seat width','seat_width','in'),
  ('seat length','seat_width','in'),
  ('arm height','arm_height','in'),
  ('arm width','arm_width','in'),
  ('doorway width','doorway_width','in'),
  ('leg height','leg_height','in'),
  ('headboard width','headboard_width','in'),
  ('headboard height','headboard_height','in'),
  ('footboard width','footboard_width','in'),
  ('footboard height','footboard_height','in'),
  ('rail to floor','rail_to_floor','in'),
  ('drawer interior','drawer_interior','in'),
  ('shelf interior','shelf_interior','in'),
  ('weight capacity','weight_capacity','lb'),
  ('weight capacity/seat','weight_capacity','lb'),
  ('required back clearance to recline','required_back_clearance','in'),
  ('fully reclined length','fully_reclined_length','in'),
  ('fully reclined height','fully_reclined_height','in'),
  ('pillow dimension','pillow_dimension','in'),
  ('pillow dimensions','pillow_dimension','in'),
  ('apron to floor','rail_to_floor','in'),
  ('floor to apron','rail_to_floor','in')
) as v(lbl, code, unit)
join canonical_fields cf on cf.field_code = v.code
on conflict (raw_label) do nothing;


-- -------------------------------------------------------------
-- 分类对齐
-- 三套来源口径 → 内部标准分类码
-- -------------------------------------------------------------
insert into category_crosswalk
  (internal_category_code, internal_category, internal_item_type, alias_source, alias_value)
values
  -- 网站导出的 Categories 口径（实测 82 种，这里是常见的）
  ('UPH_ACCENT_CHAIR','Upholstery','Accent Chair','WEBSITE_CATEGORY','Seating;Accent Chairs'),
  ('UPH_CHAIR',       'Upholstery','Chair',       'WEBSITE_CATEGORY','Seating;Chairs'),
  ('UPH_LOVE_SEAT',   'Upholstery','Love Seat',   'WEBSITE_CATEGORY','Seating;Love Seats'),
  ('UPH_SOFA',        'Upholstery','Sofa',        'WEBSITE_CATEGORY','Seating;Sofas'),
  ('UPH_SECTIONAL',   'Upholstery','Sectional',   'WEBSITE_CATEGORY','Seating;Sectionals'),
  ('UPH_RECLINER',    'Upholstery','Recliner',    'WEBSITE_CATEGORY','Seating;Recliners'),
  ('UPH_OTTOMAN',     'Upholstery','Ottoman/Bench','WEBSITE_CATEGORY','Seating;Ottomans & Benches'),
  ('BED_NIGHTSTAND',  'Bedroom',   'Nightstand',  'WEBSITE_CATEGORY','Bedroom;Night Stands'),
  ('BED_DRESSER',     'Bedroom',   'Dresser',     'WEBSITE_CATEGORY','Bedroom;Dressers'),
  ('BED_CHEST',       'Bedroom',   'Chest',       'WEBSITE_CATEGORY','Bedroom;Chests'),
  ('BED_MIRROR',      'Bedroom',   'Mirror',      'WEBSITE_CATEGORY','Bedroom;Dresser Mirrors'),
  ('DIN_TABLE',       'Dining',    'Dining Table','WEBSITE_CATEGORY','Dining;Dining Room Tables'),
  ('DIN_CHAIR',       'Dining',    'Dining Chair','WEBSITE_CATEGORY','Dining;Dining Room Chairs'),
  ('DIN_BARSTOOL',    'Dining',    'Barstool',    'WEBSITE_CATEGORY','Dining;Counter & Bar Height Stools'),
  ('DIN_BENCH',       'Dining',    'Bench',       'WEBSITE_CATEGORY','Dining;Dining Benches'),

  -- 产品资料表的 TYPE 口径（封闭列表 11 种）
  ('UPH_ACCENT_CHAIR','Upholstery','Accent Chair','PI_TYPE','ACCENT CHAIR'),
  ('UPH_CHAIR',       'Upholstery','Chair',       'PI_TYPE','CHAIR'),
  ('UPH_LOVE_SEAT',   'Upholstery','Love Seat',   'PI_TYPE','LOVE SEAT'),
  ('UPH_SOFA',        'Upholstery','Sofa',        'PI_TYPE','SOFA'),
  ('UPH_SECTIONAL',   'Upholstery','Sectional',   'PI_TYPE','SECTIONAL'),
  ('UPH_OTTOMAN',     'Upholstery','Ottoman/Bench','PI_TYPE','OTTOMAN/BENCH'),

  -- 选品指南口径
  ('UPH_ACCENT_CHAIR','Upholstery','Accent Chair','SELECTION_GUIDE','Upholstery|Accent Chair'),
  ('BED_NIGHTSTAND',  'Bedroom',   'Nightstand',  'SELECTION_GUIDE','Bedroom|Nightstand'),
  ('DIN_TABLE',       'Dining',    'Dining Table','SELECTION_GUIDE','Dining|Dining Table')
on conflict (alias_source, alias_value) do nothing;


-- =============================================================
-- 参考 · 15 个通用转换原语
-- 不建表（新增原语本来就要改执行器代码，CHECK 约束把这个耦合显式化），
-- 这段注释就是文档
-- =============================================================
/*
PASSTHROUGH        原样输出
CONSTANT           固定值                {"value":"New"}
LOOKUP             查 value_mappings     {"on_miss":"ISSUE"}
ARITHMETIC         业务系数运算          {"op":"MULTIPLY","factor":2.5,"decimals":0}
UNIT_CONVERT       单位换算（物理常量）   {"from":"in","to":"cm"}
NUMBER_FORMAT      数字格式              {"decimals":2,"round":"HALF_UP"}
TEXT_CASE          大小写                {"mode":"TITLE"}
TEXT_TEMPLATE      模板拼接              {"tpl":"{w}\"W x {d}\"D x {h}\"H"}
REGEX_EXTRACT      正则抽取              {"pattern":"([\\d.]+)\\s*lbs?","group":1}
CONCAT_LIST        多值合并              {"delimiter":"; ","max":5}
SPLIT_TO_SLOTS     一对多分槽            {"slots":5,"overflow":"DROP"}
CONDITIONAL        条件分支              {"if":{...},"then":{...},"else":{...}}
AGGREGATE_RELATION 沿关系聚合            {"relation":"COMPONENT","op":"SUM","field":"quantity"}
COUNT_RELATION     数关系条数            {"relation":"COMPONENT"}
RANK_IN_GROUP      组内排序取名          {"group_by":"variant_group_key",
                                          "scope":"GLOBAL",
                                          "first":"Primary Variant",
                                          "rest":"Non-Primary Variant",
                                          "empty":"Not Variant"}

★ ARITHMETIC 与 UNIT_CONVERT 刻意分开：
  单位换算的系数是物理常量，业务系数会随定价策略改变，必须能单独版本化。

★ RANK_IN_GROUP 的 scope 必须是 GLOBAL：
  变体主款是跨批次的全局事实。第一批定了主款，第二批再上新颜色时
  要先读 product_marketplaces.variant_role，不能重算。
*/


-- =============================================================
-- 部署自检
-- 三条都应该返回空
-- =============================================================
/*
-- ① 有没有表漏开 RLS
select c.relname from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname='public' and c.relkind='r' and not c.relrowsecurity;

-- ② 有没有 MASTER_COLUMN 字段指向了不存在的列
select cf.field_code, cf.storage_ref from canonical_fields cf
where cf.storage_type='MASTER_COLUMN'
  and not exists (
    select 1 from information_schema.columns
    where table_name='product_info_master' and column_name=cf.storage_ref);

-- ③ 有没有别名指向了停用的字段
select a.raw_label, cf.field_code from attribute_label_aliases a
join canonical_fields cf on cf.id=a.canonical_field_id
where a.active and not cf.active;
*/
