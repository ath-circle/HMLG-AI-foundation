-- =============================================================
-- 05 · 产品事实（6 张）
-- 跨平台共享，一次归一化。只存当前认可状态，历史在 source_records。
-- 加多少 SKU 都不影响平台层一行。
-- =============================================================


-- -------------------------------------------------------------
-- product_info_master · 产品主档
-- -------------------------------------------------------------
create table product_info_master (
  id                      uuid primary key default gen_random_uuid(),

  -- ===== 身份 =====
  model_number            text        not null,   -- 全系统的自然键
  description             text,
  long_description        text,

  internal_category_code  text,                   -- 连 category_crosswalk
  internal_category_raw   text,                   -- 来源原文，不清洗

  -- MBS 分类：100% 可从 ERP 推导，三个信号互相印证（实测零例外）
  --   M = Catalog by model 的 Master 标志 = 1，且型号含 '*'，且 by-master 有 SN=0 头行
  --   B = Single 标志 = 1，且出现在 by-master 的组件行里
  --   S = Single 标志 = 1，且从未作为组件出现
  mbs_type                text,
  sellable_standalone     boolean     not null default true,   -- 描述带 (n/N) 前缀则为 false

  -- 变体分组键 = HOMELEGANCE ITEM#（4208BLK-1 / 4208BUE-1 … 的 ITEM# 都是 4208）
  variant_group_key       text,

  collection_name         text,
  homelegance_item_no     text,
  factory_item_no         text,
  port_of_origin          text,
  product_style           text,
  product_type            text,

  -- ===== 物流与包装 =====
  pieces_per_carton       int,
  case_pack               int,
  setup_size_raw          text,       -- '30.5 x 31.5 x 33.5H' 原文保留，解析结果进属性表
  carton_dimension_raw    text,
  cbf                     numeric,
  gross_weight            numeric,
  net_weight              numeric,
  pcs_raw                 text,
  freight_type_raw        text,       -- F / G / G1 / G2
  product_packing         text,
  packing_material        text,
  packing_standard        text,       -- 1A / 3A / C —— 选品规则要用
  carton_burst_strength   text,       -- '175 LBS' —— 选品规则要用

  -- ===== 内容 =====
  -- ERP 的 Feature 1..10 用数组，比十个列干净，
  -- 且 CONCAT_LIST / SPLIT_TO_SLOTS 原语可直接作用其上
  features                text[]      not null default '{}',

  fabric_color            text,
  fabric_content          text,
  fabric_cleaning_code    text,
  fabric_type             text,

  -- ===== 商务 =====
  country_of_origin       text,
  unit_price              numeric,
  promo_price             numeric,
  promo_expire_on         date,
  oversea_direct_price    numeric,
  availability_raw        text,
  confirmed_raw           text,
  estimated_raw           text,
  product_url             text,

  -- ===== 补充信息 =====
  -- 可给 AI 看：构造细节、护理说明、包装说明等
  additional_product_info jsonb       not null default '{}',
  -- ★ 绝不可给 AI、绝不可导出：面料单价、供应商名、工厂报价、工厂 ID
  internal_only_info      jsonb       not null default '{}',

  -- ===== 版本与来源 =====
  data_version            int         not null default 1,
  primary_source_record_id uuid references source_records(id) on delete set null,
  -- 逐字段来源：{"gross_weight":"<source_record_uuid>", ...}
  field_provenance        jsonb       not null default '{}',

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  updated_by              uuid references app_users(user_id) on delete set null,

  constraint uk_pim_model unique (model_number),
  constraint ck_pim_mbs check (mbs_type is null or mbs_type in ('M','B','S'))
);

create index ix_pim_category  on product_info_master(internal_category_code);
create index ix_pim_mbs       on product_info_master(mbs_type);
create index ix_pim_variant   on product_info_master(variant_group_key) where variant_group_key is not null;
create index ix_pim_collection on product_info_master(collection_name);
create index ix_pim_sellable   on product_info_master(mbs_type, sellable_standalone);

create trigger trg_pim_updated
  before update on product_info_master
  for each row execute function set_updated_at();

comment on column product_info_master.internal_only_info is
  '★ 成本 / 供应商 / 工厂报价。组装 AI prompt 的函数只读 v_product_for_ai 视图，
   该视图不含这一列，从物理上保证 AI 看不到。';
comment on column product_info_master.sellable_standalone is
  '组件是否能单独上架。实测 38 个组件里 26 个描述带 (n/N) 前缀（如 "(1/3) Bunk Bed - Headboard"），
   永远不单独上架；其余 12 个（Love Seat / Sofa / Side Chair）既是组件也能单卖。';


-- -------------------------------------------------------------
-- product_attributes · 分类专属属性（EAV）
-- 实测约 15–25 属性/产品。5 万 SKU → 约 100 万行，加索引后是常规负载。
-- 用 EAV 不用 JSONB 的决定性理由：几个员工同时改同一产品的不同字段时，
-- EAV 是行锁互不干扰，JSONB 大字段是读-改-写整块，会互相覆盖丢数据。
-- -------------------------------------------------------------
create table product_attributes (
  id                 uuid primary key default gen_random_uuid(),

  product_id         uuid        not null references product_info_master(id) on delete cascade,
  canonical_field_id uuid        not null references canonical_fields(id)    on delete restrict,

  value_text         text,
  value_number       numeric,
  value_boolean      boolean,
  value_json         jsonb,
  unit               text,

  -- 来源与可信度
  source_record_id   uuid references source_records(id) on delete set null,
  source_method      text,        -- DIRECT / PARSER / LLM / MANUAL
  source_field       text,        -- 来自源文件的哪一列
  source_raw_value   text,        -- 'Seat Depth: 21.5"' 原文
  evidence           text,        -- LLM 抽取时的依据片段
  confidence         numeric,

  review_status      text        not null default 'AUTO_APPROVED',

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  -- 一个产品一个字段只有一个当前值。历史在 source_records。
  constraint uk_pa_product_field unique (product_id, canonical_field_id),
  constraint ck_pa_review check (review_status in
    ('AUTO_APPROVED','NEEDS_REVIEW','APPROVED','REJECTED')),
  -- 至少要有一个值
  constraint ck_pa_has_value check (
    value_text is not null or value_number is not null
    or value_boolean is not null or value_json is not null)
);

create index ix_pa_product on product_attributes(product_id);
create index ix_pa_field_num on product_attributes(canonical_field_id, value_number)
  where value_number is not null;
create index ix_pa_field_txt on product_attributes(canonical_field_id, value_text)
  where value_text is not null;
create index ix_pa_review on product_attributes(review_status)
  where review_status = 'NEEDS_REVIEW';

create trigger trg_pa_updated
  before update on product_attributes
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- product_relations · 组件与变体
-- 实测：多对多（一个组件可属于多个套装），且只有一层不嵌套
-- -------------------------------------------------------------
create table product_relations (
  id                uuid primary key default gen_random_uuid(),

  parent_product_id uuid        not null references product_info_master(id) on delete cascade,
  child_product_id  uuid        not null references product_info_master(id) on delete restrict,

  relation_type     text        not null,   -- COMPONENT / VARIANT_OF / SET_COMPONENT
  quantity          numeric     not null default 1,
  sequence_no       int,

  source_record_id  uuid references source_records(id) on delete set null,
  metadata          jsonb       not null default '{}',

  active            boolean     not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint uk_prel unique (parent_product_id, child_product_id, relation_type),
  constraint ck_prel_not_self check (parent_product_id <> child_product_id)
);

create index ix_prel_parent on product_relations(parent_product_id, sequence_no);
create index ix_prel_child  on product_relations(child_product_id);
create index ix_prel_type   on product_relations(relation_type);

create trigger trg_prel_updated
  before update on product_relations
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- product_assets · 图片与文档
-- 网站导出每个型号最多 61 个图片位
-- -------------------------------------------------------------
create table product_assets (
  id                uuid primary key default gen_random_uuid(),

  product_id        uuid        not null references product_info_master(id) on delete cascade,

  asset_type        text        not null,   -- PRODUCT / PRODUCT_NO_BG / LIFESTYLE / DIMENSION / DOCUMENT / VIDEO
  source_type       text        not null,   -- ERP / VENDOR / AI_GENERATED / MANUAL

  source_url        text,
  storage_uri       text,
  sequence_no       int         not null default 1,   -- 顺序即主图顺序

  parent_asset_id   uuid references product_assets(id) on delete set null,
  generation_prompt_version_id uuid,        -- AI 生成图用，外键在 07 补

  metadata          jsonb       not null default '{}',
  status            text        not null default 'ACTIVE',
  approved_by       uuid references app_users(user_id) on delete set null,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint uk_passet unique (product_id, asset_type, sequence_no),
  constraint ck_passet_status check (status in ('PENDING','ACTIVE','RETIRED','REJECTED'))
);

create index ix_passet_product on product_assets(product_id, asset_type, sequence_no);

create trigger trg_passet_updated
  before update on product_assets
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- product_identifiers · 各平台的条码与编号
-- ERP 原始数据本来就是多值：
--   UPC_Code      194840365716 / 194840390022 / 194840390619 / ...
--   UPC Code Type HMLG         / OVSTK        / AMZLEX        / ...
-- -------------------------------------------------------------
create table product_identifiers (
  id               uuid primary key default gen_random_uuid(),

  product_id       uuid        not null references product_info_master(id) on delete cascade,
  -- 留空 = 我们自己的（HMLG 口径）；非空 = 该平台专用
  marketplace_id   uuid references marketplaces(id) on delete restrict,

  identifier_type  text        not null,   -- UPC / EAN / GTIN / ASIN / SKU / MPN / LISTING_ID
  identifier_value text        not null,

  source_record_id uuid references source_records(id) on delete set null,
  active           boolean     not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- 一个产品在一个平台的一种编号只有一个
create unique index uk_pident_scope on product_identifiers
  (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type);

-- ★ 条码全局唯一。平台强制要求，重复提交会整批打回，在数据库拦住比在平台被拒好。
create unique index uk_pident_barcode on product_identifiers (identifier_type, identifier_value)
  where active and identifier_type in ('UPC','EAN','GTIN');

create index ix_pident_product on product_identifiers(product_id);
create index ix_pident_lookup  on product_identifiers(identifier_type, identifier_value);

create trigger trg_pident_updated
  before update on product_identifiers
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- product_marketplaces · 产品在各平台的上架状态
-- -------------------------------------------------------------
create table product_marketplaces (
  id                      uuid primary key default gen_random_uuid(),

  product_id              uuid        not null references product_info_master(id) on delete cascade,
  marketplace_id          uuid        not null references marketplaces(id) on delete restrict,
  marketplace_category_id uuid references marketplace_categories(id) on delete set null,

  enabled                 boolean     not null default true,
  listing_status          text        not null default 'NOT_LISTED',
  approval_status         text,

  -- ★ 变体主从身份是跨批次的全局事实，不能每次跑批重算。
  --   第一批上了 3 个颜色定了主款，第二批再上 2 个颜色时必须知道主款已存在。
  variant_role            text,       -- PRIMARY / NON_PRIMARY / NOT_VARIANT

  account_manager         text,
  first_listed_at         timestamptz,
  last_updated_at         timestamptz,
  metadata                jsonb       not null default '{}',

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint uk_pmp unique (product_id, marketplace_id),
  constraint ck_pmp_variant_role check (variant_role is null or variant_role in
    ('PRIMARY','NON_PRIMARY','NOT_VARIANT'))
);

create index ix_pmp_marketplace on product_marketplaces(marketplace_id, listing_status);
create index ix_pmp_product     on product_marketplaces(product_id);

create trigger trg_pmp_updated
  before update on product_marketplaces
  for each row execute function set_updated_at();

comment on column product_marketplaces.variant_role is
  '同一个 variant_group_key 在同一平台下只能有一个 PRIMARY。
   由 RANK_IN_GROUP 原语首次计算并落库，之后跑批只读不重算。';
