-- =============================================================
-- 67 · THD 三种 STEP 模板接进字段对照（模板本身由 scripts/import_17 导入）
--
--   HD               ItemDetail，按 THD 类目 16 套
--   HD_ITEM_CREATE   ItemCreate，所有类目同一份（子平台，parent = HD）
--   HD_SUPPLY_CHAIN  SupplyChain，所有类目同一份（子平台，parent = HD）
--
-- 子平台的 AI 文案沿用 HD 的审核文案：_listing_marketplace()（sql/15）。
-- 注意给 VBA 层：ItemCreate 的数据表名随下载时的类目变（Sofas / Recliners …），
-- 字段完全一样，所以写表时要按「第一个可见的非 Cover 表」找主表，不能按名字。
-- =============================================================

-- 只读（黄色）字段是平台自己填的：不参与映射、导出也不写
update marketplace_fields
   set active = false
 where coalesce((validation_config->>'read_only')::boolean, false) and active;


-- 映射集：和 sql/65 同样的规则，补上新平台 / 新类目
insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id,
                          parent_mapping_set_id, status, notes, activated_at)
select case m.marketplace_code when 'WFAIR' then 'WF' else m.marketplace_code end || '_COMMON',
       1, 'CANONICAL_TO_MARKETPLACE', m.id, null, null, 'ACTIVE',
       '平台通用规则：这个平台的所有类目都继承', now()
  from marketplaces m
 where exists (select 1 from template_versions tv where tv.marketplace_id = m.id and tv.status = 'ACTIVE')
   and not exists (select 1 from mapping_sets ms
                    where ms.marketplace_id = m.id and ms.marketplace_category_id is null and ms.status = 'ACTIVE')
on conflict (mapping_code, version) do nothing;

insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id,
                          parent_mapping_set_id, status, notes, activated_at)
select case m.marketplace_code when 'WFAIR' then 'WF' else m.marketplace_code end || '_'
         || btrim(upper(regexp_replace(mc.category_name, '[^A-Za-z0-9]+', '_', 'g')), '_'),
       1, 'CANONICAL_TO_MARKETPLACE', m.id, mc.id, common.id, 'ACTIVE',
       '类目规则：只写和平台通用不同的部分', now()
  from marketplace_categories mc
  join marketplaces m on m.id = mc.marketplace_id
  join lateral (select ms.id from mapping_sets ms
                 where ms.marketplace_id = m.id and ms.marketplace_category_id is null and ms.status = 'ACTIVE'
                 order by ms.version desc limit 1) common on true
 where exists (select 1 from template_versions tv where tv.marketplace_category_id = mc.id and tv.status = 'ACTIVE')
   and not exists (select 1 from mapping_sets ms where ms.marketplace_category_id = mc.id)
on conflict (mapping_code, version) do nothing;


-- 路由初稿。子平台只有一个类目，用平台兜底（两列都空）接住所有产品
insert into marketplace_category_routes (marketplace_category_id, internal_category, internal_item_type, notes)
select mc.id, null, null, 'THD 子平台只有一份模板，所有产品都用它'
  from marketplace_categories mc
  join marketplaces m on m.id = mc.marketplace_id
 where m.marketplace_code in ('HD_ITEM_CREATE', 'HD_SUPPLY_CHAIN') and mc.category_name = 'All Items'
on conflict do nothing;

insert into marketplace_category_routes (marketplace_category_id, internal_category, internal_item_type, notes)
select mc.id, v.ic, v.it, '路由初稿（sql/67），请在字段对照页确认'
  from (values
    ('Accent Bookcases', 'Office',  'Bookcases & Shelves'),
    ('Accent Bookcases', 'Media',   'Bookcases & Shelves'),
    ('Bunk Beds',        'Youth',   'Bunk & Loft Beds'),
    ('Chest of Drawers', 'Bedroom', 'Chests'),
    ('Chest of Drawers', 'Youth',   'Youth Chest Of Drawers'),
    ('Dressers',         'Bedroom', 'Dressers'),
    ('Dressers',         'Youth',   'Youth Dressers'),
    ('Dining Tables',    'Dining',  'Dining Room Tables'),
    ('Dining Tables',    'Dining',  'Dining Tables'),
    ('Nightstands',      'Bedroom', 'Night Stands'),
    ('Nightstands',      'Youth',   'Youth Night Stands'),
    ('Dining Bench',     'Dining',  'Dining Benches'),
    ('Dining Chair',     'Dining',  'Dining Room Chairs'),
    ('Dining Sets',      'Dining',  'Dining Sets')
  ) as v(cat, ic, it)
  join marketplaces m on m.marketplace_code = 'HD'
  join marketplace_categories mc on mc.marketplace_id = m.id and mc.category_name = v.cat
on conflict do nothing;
