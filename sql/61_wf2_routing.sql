-- =============================================================
-- 61 · Workflow 2 路由修正
--
-- 背景：product_info_master 上真正被填满的分类列是
--   internal_category (98%) + internal_item_type (69%)
-- 这套词汇来自网站分类（"Seating;Accent Chairs" 拆分而来），
-- 内容链的 prompt_version_scopes 和 Airtable Taxonomy Fields 用的也是它。
-- 原先 marketplace_categories 挂的是 internal_category_code，
-- 那一列全库只有 2.7% 填充率，实际是孤儿，所以路由断在这里。
--
-- 这里改成按 (internal_category, internal_item_type) 路由，
-- 并保留 Airtable 那套三级 fallback 语义：
--   Item Type 精确匹配 > Category 级 > 平台兜底
-- =============================================================

alter table marketplace_categories
  add column if not exists internal_category  text,
  add column if not exists internal_item_type text;

create index if not exists ix_mp_categories_taxonomy
  on marketplace_categories(marketplace_id, internal_category, internal_item_type);

comment on column marketplace_categories.internal_item_type is
  '网站分类口径的 item type（如 "Accent Chairs"，复数）。
   留空 = 这一行覆盖整个 internal_category；两列都留空 = 该平台的兜底分类。';

-- Wayfair Accent Chairs 接上真实词汇
update marketplace_categories
   set internal_category  = 'Seating',
       internal_item_type = 'Accent Chairs'
 where external_category_code = '54' and category_name = 'Accent Chairs';


-- -------------------------------------------------------------
-- 三级 fallback 路由
-- -------------------------------------------------------------
create or replace function resolve_marketplace_category(
  p_product_id     uuid,
  p_marketplace_id uuid
) returns uuid
language sql
stable
as $$
  select mc.id
  from product_info_master p
  join marketplace_categories mc
    on mc.marketplace_id = p_marketplace_id
   and mc.active
  where p.id = p_product_id
    and (
          (mc.internal_category  is not distinct from p.internal_category
           and mc.internal_item_type is not distinct from p.internal_item_type)
       or (mc.internal_category  is not distinct from p.internal_category
           and mc.internal_item_type is null)
       or (mc.internal_category is null and mc.internal_item_type is null)
    )
  order by
    case
      when mc.internal_item_type is not null then 1   -- Item Type 级最精确
      when mc.internal_category  is not null then 2   -- Category 级
      else 3                                          -- 平台兜底
    end
  limit 1;
$$;

comment on function resolve_marketplace_category is
  '产品 → 该平台应该用哪个模板分类。三级 fallback 与 Airtable Taxonomy Fields
   的 Level(All / Category / Item Type) 语义一致：
   1,624 个产品只有一级分类没有 item_type，靠 Category 级这一层接住。';
