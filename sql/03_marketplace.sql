-- =============================================================
-- 03 · 平台与分类（2 张）
-- 定义外部世界。新增一个 marketplace 从这里开始。
-- =============================================================


-- -------------------------------------------------------------
-- marketplaces
-- 注意 marketplace_code 要和 ERP 的 UPC Code Type 对得上：
-- HMLG / OVSTK / AMZLEX / WMDV / WFAIR
-- -------------------------------------------------------------
create table marketplaces (
  id                    uuid primary key default gen_random_uuid(),

  marketplace_code      text        not null,   -- WFAIR / OVSTK / AMZLEX / WMDV / HD
  marketplace_name      text        not null,

  -- 同一平台的不同账号（Wayfair_LA 用的是和 Wayfair 完全一样的字段 schema，
  -- 只是不同账号 / 不同 SKU 前缀），用它表达，不必建第二套字段
  parent_marketplace_id uuid references marketplaces(id) on delete restrict,

  default_market        text,                   -- US / CA / UK
  account_manager       text,
  notes                 text,

  active                boolean     not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint uk_marketplaces_code unique (marketplace_code),
  constraint ck_marketplaces_not_self check (parent_marketplace_id is distinct from id)
);

create index ix_marketplaces_parent on marketplaces(parent_marketplace_id);

create trigger trg_marketplaces_updated
  before update on marketplaces
  for each row execute function set_updated_at();

comment on column marketplaces.parent_marketplace_id is
  '账号变体。Wayfair_LA → Wayfair。实测两者字段码完全一致，
   所以共用一套 marketplace_fields，只是各自有独立的 SKU 前缀与价格。';


-- -------------------------------------------------------------
-- marketplace_categories
-- 平台自己的分类，并连回内部分类码（多对一：
-- 一个内部分类可能对应平台的多个分类）
-- -------------------------------------------------------------
create table marketplace_categories (
  id                     uuid primary key default gen_random_uuid(),

  marketplace_id         uuid        not null references marketplaces(id) on delete cascade,

  external_category_code text,                   -- Wayfair 的 '54' / Overstock 的分类码
  category_name          text        not null,   -- 'Accent Chairs'
  taxonomy_path          text,                   -- 'Home & Garden\Furniture\...'

  -- 连回内部分类，Workflow 1 靠它把产品路由到正确的模板
  internal_category_code text,

  parent_category_id     uuid references marketplace_categories(id) on delete restrict,

  valid_from             date,
  valid_to               date,
  metadata               jsonb       not null default '{}',

  active                 boolean     not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  constraint uk_mp_categories unique (marketplace_id, external_category_code, category_name)
);

create index ix_mp_categories_mp       on marketplace_categories(marketplace_id);
create index ix_mp_categories_internal on marketplace_categories(internal_category_code);

create trigger trg_mp_categories_updated
  before update on marketplace_categories
  for each row execute function set_updated_at();

comment on column marketplace_categories.internal_category_code is
  '连回 category_crosswalk.internal_category_code。多对一：
   同一个内部分类可能在平台上有多个可选分类，由 selection_rules 指定用哪个。';
