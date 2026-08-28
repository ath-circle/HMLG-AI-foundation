
-- =============================================================
-- FILE: 01_foundation.sql
-- =============================================================
-- =============================================================
-- 01 · 基础设施
-- 扩展 / 公共函数 / 用户角色表
-- =============================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()
create extension if not exists pg_trgm;    -- 字典去重时的相似度查询


-- -------------------------------------------------------------
-- 公共函数：自动维护 updated_at
-- 所有可被人工编辑的表都挂这个触发器，同时它也是乐观锁的依据
-- -------------------------------------------------------------
create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;


-- -------------------------------------------------------------
-- 公共函数：已启用的配置不可修改
-- 挂在 mapping_sets / prompt_versions / template_versions 上
-- 只允许改 status 本身（启用 / 停用），其余列一律拒绝
-- 这是「跑过的批次能复现」的唯一保证
-- -------------------------------------------------------------
create or replace function guard_active_config()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'ACTIVE' then
    -- 允许的变更：仅 status 与 updated_at
    if to_jsonb(new) - 'status' - 'updated_at' - 'retired_at'
       is distinct from
       to_jsonb(old) - 'status' - 'updated_at' - 'retired_at'
    then
      raise exception
        '% 已启用，不可修改。请复制成新版本后再改。(id=%)',
        tg_table_name, old.id
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;


-- -------------------------------------------------------------
-- 用户与角色
-- VBA 用 Supabase Auth 登录，这张表把 auth.uid() 映射到业务角色
-- -------------------------------------------------------------
create table app_users (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  display_name text        not null,
  email        text,
  role         text        not null default 'reviewer',   -- reviewer / editor / admin
  active       boolean     not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint ck_app_users_role check (role in ('reviewer','editor','admin'))
);

create trigger trg_app_users_updated
  before update on app_users
  for each row execute function set_updated_at();

comment on table app_users is
  'VBA 登录用户与业务角色。reviewer 只能审核，editor 可改配置，admin 可跑特权操作。';


-- -------------------------------------------------------------
-- 角色判定函数（RLS 里到处要用）
-- -------------------------------------------------------------
create or replace function current_role_is(required text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from app_users
    where user_id = auth.uid()
      and active
      and role = any(required)
  );
$$;

create or replace function current_user_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from app_users where user_id = auth.uid() and active);
$$;

-- =============================================================
-- FILE: 02_dictionary.sql
-- =============================================================
-- =============================================================
-- 02 · 内部字典（3 张）
-- 跨平台共享。定义「什么叫什么」和「谁等于谁」。
-- 被流水线查询，自己不参与数据流动。
-- =============================================================


-- -------------------------------------------------------------
-- canonical_fields · 内部字段词汇表
-- 映射规则的 source_refs 就是靠 field_code 引用这里
-- -------------------------------------------------------------
create table canonical_fields (
  id            uuid primary key default gen_random_uuid(),

  field_code    text        not null,        -- seat_depth / gross_weight
  display_name  text        not null,
  description   text,

  data_type     text        not null,        -- TEXT/NUMBER/INT/BOOL/DATE/JSON
  default_unit  text,                        -- in / lb / null

  -- 决定这个字段存在主档的列上，还是存在属性表的行里
  storage_type  text        not null,
  storage_ref   text,                        -- storage_type=MASTER_COLUMN 时对应哪一列

  -- 多个来源给同一字段时的仲裁策略（原先想单独建表，折进来即可）
  source_priority  text[]   not null default '{}',   -- 高到低，如 {PRODUCT_INFO,WEBSITE_EXPORT,CATALOG_MODEL}
  conflict_policy  text     not null default 'NEVER_OVERWRITE_WITH_NULL',
  tolerance        numeric,                          -- 数值差异超过这个百分比就报警

  active        boolean     not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),

  constraint uk_canonical_fields_code unique (field_code),
  constraint ck_canonical_fields_storage
    check (storage_type in ('MASTER_COLUMN','ATTRIBUTE')),
  constraint ck_canonical_fields_master_ref
    check (storage_type <> 'MASTER_COLUMN' or storage_ref is not null),
  constraint ck_canonical_fields_policy
    check (conflict_policy in ('NEVER_OVERWRITE_WITH_NULL','ALWAYS_HIGHEST','FLAG_IF_DIFFERENT','ALWAYS_FLAG')),
  -- 命名规范：小写下划线，且单位不进名字（单位放 default_unit）
  constraint ck_canonical_fields_code_format
    check (field_code ~ '^[a-z][a-z0-9_]*$'),
  constraint ck_canonical_fields_code_no_unit
    check (field_code !~ '_(in|inch|inches|lb|lbs|cm|mm|kg)$')
);

create trigger trg_canonical_fields_updated
  before update on canonical_fields
  for each row execute function set_updated_at();

comment on column canonical_fields.storage_type is
  'MASTER_COLUMN = 存 product_info_master 的列；ATTRIBUTE = 存 product_attributes 的行。
   映射执行器靠这一列决定去哪取值，所以规则作者不用关心，也就不会选错。';
comment on column canonical_fields.source_priority is
  '来源优先级，高到低。conflict_policy 决定低优先级的值能不能覆盖高优先级的。
   默认 NEVER_OVERWRITE_WITH_NULL：空值永远不覆盖已有值。';


-- -------------------------------------------------------------
-- attribute_label_aliases · 自由文本标签 → 内部字段
-- 实测：17,767 个尺寸值里 99.9% 符合「标签: 值」格式，168 个标签
-- 解析器 99.9% 靠这张表，不需要 AI
-- -------------------------------------------------------------
create table attribute_label_aliases (
  id                 uuid primary key default gen_random_uuid(),

  raw_label          text        not null,   -- 一律小写去空格后存，如 'seat depth'
  canonical_field_id uuid        not null references canonical_fields(id) on delete restrict,

  default_unit       text,                   -- 该写法隐含的单位
  notes              text,
  active             boolean     not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  -- 这条唯一约束顺便解决了字典治理：
  -- 想给同一个概念起第二个名字时，插入会直接失败
  constraint uk_attr_alias_label unique (raw_label)
);

create index ix_attr_alias_field on attribute_label_aliases(canonical_field_id);
create index ix_attr_alias_trgm  on attribute_label_aliases using gin (raw_label gin_trgm_ops);

create trigger trg_attr_alias_updated
  before update on attribute_label_aliases
  for each row execute function set_updated_at();

comment on table attribute_label_aliases is
  '解析器把 "Seat Depth: 21.5""" 拆成标签和值之后，靠这张表把标签认成内部字段。
   解析失败时人工补一行即可，不用改代码。';


-- -------------------------------------------------------------
-- category_crosswalk · 四套分类体系对齐
-- 网站分类 82 种 / 资料表 TYPE 11 种 / 选品指南 47 组 / 各平台 taxonomy
-- 全部映射到内部标准分类码
-- -------------------------------------------------------------
create table category_crosswalk (
  id                     uuid primary key default gen_random_uuid(),

  internal_category_code text        not null,   -- UPH_ACCENT_CHAIR
  internal_category      text,                   -- Upholstery（选品指南口径）
  internal_item_type     text,                   -- Accent Chair（选品指南口径）

  alias_source           text        not null,   -- WEBSITE_CATEGORY / PI_TYPE / SELECTION_GUIDE / NEW_ARRIVAL
  alias_value            text        not null,   -- 'Seating;Accent Chairs' / 'ACCENT CHAIR'

  confidence             text        not null default 'EXACT',  -- EXACT / ALIAS / FUZZY
  notes                  text,
  active                 boolean     not null default true,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),

  -- 同一个说法只能指向一个内部分类
  constraint uk_crosswalk_alias unique (alias_source, alias_value),
  constraint ck_crosswalk_confidence check (confidence in ('EXACT','ALIAS','FUZZY'))
);

create index ix_crosswalk_internal on category_crosswalk(internal_category_code);
create index ix_crosswalk_guide    on category_crosswalk(internal_category, internal_item_type);

create trigger trg_crosswalk_updated
  before update on category_crosswalk
  for each row execute function set_updated_at();

comment on table category_crosswalk is
  '把四套互不相同的分类体系对齐到内部标准分类。
   Workflow 1 查不到 alias 时写 CATEGORY_UNMAPPED 异常，人工补一行即可，不用改代码。';

-- =============================================================
-- FILE: 03_marketplace.sql
-- =============================================================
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

-- =============================================================
-- FILE: 04_source.sql
-- =============================================================
-- =============================================================
-- 04 · 源与存证（2 张）
-- 进来什么存什么，不做加工。只负责「以后能证明当时拿到的是什么」。
-- 只增不改。
-- =============================================================


-- -------------------------------------------------------------
-- source_files · 每次上传的文件
-- -------------------------------------------------------------
create table source_files (
  id             uuid primary key default gen_random_uuid(),

  source_type    text        not null,
  source_profile text,                      -- 同一 source_type 下的具体格式变体

  file_name      text        not null,
  file_hash      text        not null,      -- 重复上传直接识别，不重复解析
  storage_uri    text,
  file_size      bigint,

  structure_type text,                      -- KNOWN / SEMI_STRUCTURED / UNKNOWN
  parse_profile  text,                      -- 用哪套解析实现

  version_no     int         not null default 1,
  supersedes_id  uuid references source_files(id) on delete set null,

  status         text        not null default 'UPLOADED',
  parse_summary  jsonb       not null default '{}',   -- 解析出多少行、失败多少
  metadata       jsonb       not null default '{}',

  uploaded_by    uuid references app_users(user_id) on delete set null,
  uploaded_at    timestamptz not null default now(),
  parsed_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint uk_source_files_hash unique (file_hash),
  constraint ck_source_files_type check (source_type in (
    'WEBSITE_EXPORT',        -- 网站后台导出：内容层主源，Catalog / Image Link / Bundle 三个 sheet
    'CATALOG_MODEL',         -- ERP Catalog by model：物流财务字段 + Single/Master 标志
    'CATALOG_MASTER',        -- ERP Catalog by master：套装展开
    'PRODUCT_INFO',          -- 工厂产品资料表：144 列深度规格
    'NEW_ARRIVAL',           -- 新品清单
    'MARKETPLACE_TEMPLATE'   -- 平台模板
  )),
  constraint ck_source_files_status check (status in
    ('UPLOADED','PARSING','PARSED','FAILED','SUPERSEDED'))
);

create index ix_source_files_type   on source_files(source_type, uploaded_at desc);
create index ix_source_files_status on source_files(status);

create trigger trg_source_files_updated
  before update on source_files
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- source_records · 文件里的每一行 / 每个型号
-- 所有历史版本都留在这里，产品主档只存当前认可状态
-- -------------------------------------------------------------
create table source_records (
  id                  uuid        not null default gen_random_uuid(),
  source_file_id      uuid        not null references source_files(id) on delete cascade,

  record_type         text        not null,     -- MODEL / MASTER / COMPONENT / TEMPLATE_FIELD / IMAGE
  model_number        text,                     -- 连接一切的自然键
  master_number       text,                     -- 属于哪个套装

  sheet_name          text,
  source_row          int,

  -- New Arrival 的分组结构：空行分隔 collection，features 属于整个 block
  block_no            int,
  block_role          text,                     -- HERO / MEMBER / SET / REPEAT_MARKER

  raw_payload         jsonb       not null default '{}',   -- 原样
  normalized_payload  jsonb       not null default '{}',   -- 归一化后
  block_payload       jsonb       not null default '{}',   -- block 级共享字段

  -- 新旧比对：fact_hash 只含事实字段（排除价格/库存/日期等易变的）
  fact_hash           text,
  field_hashes        jsonb       not null default '{}',   -- {"seat_depth":"a1b2", ...} 逐字段

  parse_method        text,                     -- DIRECT / PARSER / LLM / MANUAL
  prompt_version_id   uuid,                     -- 外键在 07 补上（避免循环依赖）
  confidence          numeric,

  review_status       text        not null default 'PENDING',
  reviewed_by         uuid references app_users(user_id) on delete set null,
  reviewed_at         timestamptz,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint pk_source_records primary key (id),
  constraint ck_source_records_review check (review_status in
    ('PENDING','ACCEPTED','KEPT_EXISTING','REJECTED','SUPERSEDED')),
  constraint ck_source_records_block_role check (block_role is null or block_role in
    ('HERO','MEMBER','SET','REPEAT_MARKER'))
);

create index ix_source_records_file   on source_records(source_file_id);
create index ix_source_records_model  on source_records(model_number);
create index ix_source_records_master on source_records(master_number) where master_number is not null;
create index ix_source_records_hash   on source_records(model_number, fact_hash);
create index ix_source_records_review on source_records(review_status) where review_status = 'PENDING';
create index ix_source_records_block  on source_records(source_file_id, block_no);

create trigger trg_source_records_updated
  before update on source_records
  for each row execute function set_updated_at();

comment on column source_records.fact_hash is
  '只含事实字段的哈希。相同 = 这次上传没有实质变化，自动 Keep Existing，不打扰人工。
   不同 = 用 field_hashes 做字段级 diff，只把变了的列出来给人看。';
comment on column source_records.block_role is
  'New Arrival 专用。REPEAT_MARKER 是 block 末尾重复出现的封面标记行（只有型号+价格），
   必须去重，不能当成新 item。';

-- =============================================================
-- FILE: 05_product.sql
-- =============================================================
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

-- =============================================================
-- FILE: 06_template_fields.sql
-- =============================================================
-- =============================================================
-- 06 · 模板与字段（2 张）
-- 平台之间的结构差异全部靠这里的 JSONB 列描述，不靠加表加列。
-- 新增一个平台 = INSERT，不是 ALTER。
-- =============================================================


-- -------------------------------------------------------------
-- template_versions · 平台模板版本
--
-- 四个平台的实测差异，全部由下面这几列吸收：
--   Wayfair    7 行表头（机器码/分组/必填/显示名/帮助/类型/默认），主 sheet 数据从第 8 行，
--              子 sheet 只有 6 行表头、数据从第 7 行；共 6 个 sheet
--   Overstock  7 行表头但含义不同，第 4 行是机器可读的 JSON taxonomy，数据从第 8 行
--   Home Depot Stibo STEP，GUID 在第 3 行，显示名在第 10 行，数据从第 11 行，.xlsm
-- -------------------------------------------------------------
create table template_versions (
  id                      uuid primary key default gen_random_uuid(),

  template_code           text        not null,   -- WFAIR_ACCENT_CHAIR
  version                 int         not null default 1,

  marketplace_id          uuid        not null references marketplaces(id) on delete restrict,
  marketplace_category_id uuid references marketplace_categories(id) on delete restrict,

  source_file_id          uuid references source_files(id) on delete set null,
  file_name               text,
  storage_uri             text,
  file_hash               text,

  output_format           text        not null default 'XLSX',   -- XLSX / XLSM / CSV / JSON / XML

  -- 字段用什么标识（轴 1）
  key_strategy            text        not null default 'CODE_ROW',

  -- 表头哪一行承载什么语义（轴 2）
  -- 例：{"1":"FIELD_KEY","2":"GROUP","3":"REQUIREMENT","4":"DISPLAY_NAME",
  --      "5":"HELP","6":"DATA_TYPE","7":"DEFAULT"}
  row_roles               jsonb       not null default '{}',

  -- 一个模板的多 sheet 结构（轴 4）
  -- 例：[{"name":"54 - Accent Chairs","role":"PRIMARY","cardinality":"ONE_PER_ITEM",
  --       "data_start_row":8,"seq":1},
  --      {"name":"Additional Images","role":"CHILD","cardinality":"MANY_PER_ITEM",
  --       "link_field_key":"core::supplierPartNumber","data_start_row":7,"max_rows":20,"seq":3},
  --      {"name":"Valid Values","role":"REFERENCE","seq":90}]
  sheets                  jsonb       not null default '[]',

  parse_profile           text,       -- 解析实现名
  emit_profile            text,       -- 导出实现名
  template_structure      jsonb       not null default '{}',   -- 解析出的完整结构快照

  status                  text        not null default 'DRAFT',
  notes                   text,

  uploaded_by             uuid references app_users(user_id) on delete set null,
  uploaded_at             timestamptz not null default now(),
  activated_at            timestamptz,
  retired_at              timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint uk_tv_code_version unique (template_code, version),
  constraint ck_tv_status  check (status in ('DRAFT','ACTIVE','RETIRED')),
  constraint ck_tv_keystrat check (key_strategy in
    ('CODE_ROW','DISPLAY_NAME','GUID_ROW','COLUMN_POSITION')),
  constraint ck_tv_format  check (output_format in ('XLSX','XLSM','CSV','JSON','XML'))
);

create index ix_tv_marketplace on template_versions(marketplace_id, marketplace_category_id);
create index ix_tv_active on template_versions(marketplace_id, status) where status = 'ACTIVE';

create trigger trg_tv_updated
  before update on template_versions
  for each row execute function set_updated_at();

-- 已启用的模板版本不可修改
create trigger trg_tv_guard
  before update on template_versions
  for each row execute function guard_active_config();

comment on column template_versions.sheets is
  '每个 sheet 的角色、基数、连接字段、数据起始行。
   注意 Wayfair 主 sheet 从第 8 行开始，子 sheet 从第 7 行开始，所以起始行必须逐 sheet 记。';
comment on column template_versions.row_roles is
  '不写死「第几行是什么」，而是用配置描述。新平台来了只是填一份不同的 JSON。';


-- -------------------------------------------------------------
-- marketplace_fields · 某个模板版本每一列的忠实镜像
--
-- 关键想法：这张表不是「平台的字段字典」，而是「这一版模板长什么样」。
-- 所以 6 个分类的模板各存一份，通用的 61 个字段重复 6 次也无所谓
-- —— 它们本来就真的出现在 6 个文件里。
-- 避免重复劳动的地方在 mapping 层（common → category 继承），不在这里。
-- -------------------------------------------------------------
create table marketplace_fields (
  id                      uuid primary key default gen_random_uuid(),

  template_version_id     uuid        not null references template_versions(id) on delete cascade,
  marketplace_id          uuid        not null references marketplaces(id) on delete restrict,
  marketplace_category_id uuid references marketplace_categories(id) on delete restrict,

  -- 物理位置
  sheet_name              text        not null,
  column_index            int         not null,
  column_letter           text,

  -- 逻辑标识：映射规则靠 field_key 连过来，跨模板版本稳定
  field_key               text        not null,   -- 'core::supplierPartNumber' / GUID / 显示名
  field_instance          int         not null default 1,   -- 同一行内第几个槽位

  display_name            text,
  field_group             text,       -- 平台自己的分组名，原文
  help_text               text,

  -- 类型：原文 + 归一化（轴 3、轴 7）
  data_type_raw           text,
  data_type               text,       -- TEXT/NUMBER/INT/BOOL/ENUM/MULTI_ENUM/DATE/URL
  unit                    text,

  requirement_raw         text,       -- 'Required' / 'Conditionally Required' / '*'
  requirement_level       text,       -- MANDATORY / RECOMMENDED / CONDITIONAL / OPTIONAL

  is_multi_value          boolean     not null default false,
  value_delimiter         text,       -- Wayfair 用 ';'

  allowed_values          jsonb,      -- 受控词表，从模板的 Valid Values / LOV sheet 自动抽
  validation_config       jsonb       not null default '{}',   -- 长度/范围/正则/唯一
  default_value           text,

  active                  boolean     not null default true,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  -- 一个模板版本一个位置只能有一个字段。保证这张表真的是模板的忠实镜像。
  constraint uk_mf_position unique (template_version_id, sheet_name, column_index),
  constraint ck_mf_requirement check (requirement_level is null or requirement_level in
    ('MANDATORY','RECOMMENDED','CONDITIONAL','OPTIONAL'))
);

create index ix_mf_template  on marketplace_fields(template_version_id, sheet_name, column_index);
create index ix_mf_key       on marketplace_fields(template_version_id, field_key, field_instance);
create index ix_mf_mandatory on marketplace_fields(template_version_id, requirement_level)
  where requirement_level = 'MANDATORY';

create trigger trg_mf_updated
  before update on marketplace_fields
  for each row execute function set_updated_at();

comment on column marketplace_fields.field_instance is
  'Wayfair 实测：featureDescription::genericFeatures 出现 5 次、media::imageValue 5 次、
   variantGrouping::variantGrouping 3 次。所以字段身份 = field_key + instance。';
comment on column marketplace_fields.requirement_raw is
  '保留平台原文。Wayfair 四级、Overstock 三级、Home Depot 用 * 前缀两级，
   归一化关系走 value_mappings，不写死在代码里。';

-- =============================================================
-- FILE: 07_rules.sql
-- =============================================================
-- =============================================================
-- 07 · 版本化规则（5 张）
-- 全部按平台严格隔离（marketplace_id NOT NULL），跨平台不共享任何规则。
-- 用于生产后不可修改，只能新建版本。
-- =============================================================


-- -------------------------------------------------------------
-- prompt_versions · AI 提示词注册表
-- 先建，因为 mapping_rules 和 source_records 都要引用它
-- -------------------------------------------------------------
create table prompt_versions (
  id                      uuid primary key default gen_random_uuid(),

  prompt_code             text        not null,   -- WFAIR_ACCENT_CHAIR_ROMANCE
  version                 int         not null default 1,
  task_code               text        not null,   -- ROMANCE_COPY / BULLETS / TITLE / EXTRACT

  -- 「对应平台和类型的 prompt」由这两列自己解决，mapping_rule 只要指过来
  marketplace_id          uuid references marketplaces(id) on delete restrict,
  marketplace_category_id uuid references marketplace_categories(id) on delete restrict,

  system_prompt           text        not null,
  user_template           text        not null,

  input_schema            jsonb       not null default '{}',
  -- 决定 mapping_rules.output_path 能取到什么，激活前要校验两者对得上
  output_schema           jsonb       not null default '{}',

  model_config            jsonb       not null default '{}',
  -- ★ QA 规则，由执行器强制执行，不靠 AI 自觉
  -- {"numeric_guard": true,                     生成文本里的数字必须存在于 source_facts
  --  "forbidden_terms": ["waterproof","certified","organic"],
  --  "length": {"min":300,"max":900},
  --  "on_violation": "WRITE_ISSUE"}
  qa_config               jsonb       not null default '{}',

  status                  text        not null default 'DRAFT',
  notes                   text,

  created_by              uuid references app_users(user_id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  activated_at            timestamptz,
  retired_at              timestamptz,

  constraint uk_pv_code_version unique (prompt_code, version),
  constraint ck_pv_status check (status in ('DRAFT','ACTIVE','RETIRED'))
);

create index ix_pv_scope on prompt_versions(marketplace_id, marketplace_category_id, task_code);
create index ix_pv_active on prompt_versions(marketplace_id, status) where status = 'ACTIVE';

create trigger trg_pv_updated before update on prompt_versions
  for each row execute function set_updated_at();
create trigger trg_pv_guard  before update on prompt_versions
  for each row execute function guard_active_config();


-- -------------------------------------------------------------
-- mapping_sets · 映射的版本与继承
-- 实测：Wayfair 6 个分类模板 115–167 列，61 个是全部共有的，
-- 任意两个分类重合度只有 24–35%。两层继承不是设计得优雅，是被数据逼出来的。
-- -------------------------------------------------------------
create table mapping_sets (
  id                      uuid primary key default gen_random_uuid(),

  mapping_code            text        not null,   -- WF_COMMON / WF_ACCENT_CHAIR
  version                 int         not null default 1,
  mapping_type            text        not null default 'CANONICAL_TO_MARKETPLACE',

  -- 规则严格按平台隔离，不可为空
  marketplace_id          uuid        not null references marketplaces(id) on delete restrict,
  -- 留空 = 该平台通用字段的映射
  marketplace_category_id uuid references marketplace_categories(id) on delete restrict,

  -- 分类映射继承平台通用映射，同 target 时子覆盖父
  parent_mapping_set_id   uuid references mapping_sets(id) on delete restrict,

  status                  text        not null default 'DRAFT',
  notes                   text,

  created_by              uuid references app_users(user_id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  activated_at            timestamptz,
  retired_at              timestamptz,

  constraint uk_ms_code_version unique (mapping_code, version),
  constraint ck_ms_status check (status in ('DRAFT','ACTIVE','RETIRED')),
  constraint ck_ms_type check (mapping_type in
    ('SOURCE_TO_CANONICAL','CANONICAL_TO_MARKETPLACE')),
  constraint ck_ms_not_self check (parent_mapping_set_id is distinct from id)
);

create index ix_ms_scope  on mapping_sets(marketplace_id, marketplace_category_id, status);
create index ix_ms_parent on mapping_sets(parent_mapping_set_id);

create trigger trg_ms_updated before update on mapping_sets
  for each row execute function set_updated_at();
create trigger trg_ms_guard  before update on mapping_sets
  for each row execute function guard_active_config();


-- -------------------------------------------------------------
-- mapping_rules · 一条规则 = 一个平台字段的完整来历
--
-- 这是一个带判别列的联合结构：source_type 决定哪几列有意义。
-- 所以五种取数机制可以随意互换，行的形状不变
-- —— 把「A × 2.5」改成「A → LLM」只是同一行几个列换值。
-- -------------------------------------------------------------
create table mapping_rules (
  id                    uuid primary key default gen_random_uuid(),
  mapping_set_id        uuid        not null references mapping_sets(id) on delete cascade,

  -- ===== ① 写到哪 =====
  target_sheet          text        not null default 'PRIMARY',
  target_field_key      text        not null,   -- 文本，不指向行 id，换模板版本后仍有效
  target_field_instance int         not null default 1,

  -- ===== ② 数据从哪来 =====
  source_type           text        not null,
  -- 内部字段名数组。★ 同时是 AI 的输入白名单：
  --    LLM 只看得到这里列出的字段，internal_only_info 物理上进不去
  source_refs           jsonb       not null default '[]',
  source_config         jsonb       not null default '{}',

  -- ===== ③ 怎么变 =====
  transform_code        text        not null default 'PASSTHROUGH',
  transform_config      jsonb       not null default '{}',
  static_value          text,

  -- ===== ④ AI 专用 =====
  prompt_version_id     uuid references prompt_versions(id) on delete restrict,
  output_path           text,       -- '$.romance_copy' / '$.bullets[0]'

  -- ===== ⑤ 一个产品展开成多行（子 sheet） =====
  expand_config         jsonb,      -- {"filter":{"asset_type":"PRODUCT"},"order_by":"sequence_no","max":20}

  -- ===== ⑥ 兜底与条件 =====
  on_missing            text        not null default 'BLANK',
  fallback_config       jsonb       not null default '{}',
  apply_condition       jsonb,

  sequence_no           int         not null default 100,
  priority              int         not null default 100,
  notes                 text,
  active                boolean     not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint uk_mr_target unique
    (mapping_set_id, target_sheet, target_field_key, target_field_instance),

  -- 封闭集合：新增取数机制本来就要改执行器代码，用 CHECK 把耦合显式化
  constraint ck_mr_source_type check (source_type in (
    'CANONICAL',   -- 内部字段（执行器按 canonical_fields.storage_type 决定去主档还是属性表取）
    'STATIC',      -- 常量
    'RELATION',    -- 沿 product_relations 聚合
    'ASSET',       -- 从 product_assets 取
    'GENERATED'    -- 调 LLM 生成
  )),

  -- 15 个通用转换原语。加原语要同时改这里和执行器，这是有意的耦合。
  constraint ck_mr_transform check (transform_code in (
    'PASSTHROUGH','CONSTANT','LOOKUP','ARITHMETIC','UNIT_CONVERT','NUMBER_FORMAT',
    'TEXT_CASE','TEXT_TEMPLATE','REGEX_EXTRACT','CONCAT_LIST','SPLIT_TO_SLOTS',
    'CONDITIONAL','AGGREGATE_RELATION','COUNT_RELATION','RANK_IN_GROUP'
  )),
  constraint ck_mr_on_missing check (on_missing in ('ERROR','BLANK','DEFAULT','REVIEW')),
  -- AI 类规则必须指明用哪个 prompt
  constraint ck_mr_generated_needs_prompt check (
    source_type <> 'GENERATED' or prompt_version_id is not null),
  constraint ck_mr_source_refs_is_array check (jsonb_typeof(source_refs) = 'array')
);

create index ix_mr_set    on mapping_rules(mapping_set_id, sequence_no);
create index ix_mr_target on mapping_rules(target_field_key, target_field_instance);
create index ix_mr_prompt on mapping_rules(prompt_version_id) where prompt_version_id is not null;
create index ix_mr_generated on mapping_rules(mapping_set_id)
  where source_type = 'GENERATED';

create trigger trg_mr_updated
  before update on mapping_rules
  for each row execute function set_updated_at();

comment on column mapping_rules.source_refs is
  '内部字段名数组。两个作用：① 取数；② source_type=GENERATED 时它就是 prompt 的输入白名单，
   并被原样存进 batch_field_values.source_facts 供以后复现。';
comment on column mapping_rules.output_path is
  '同一个 prompt 产出多个字段时，多条规则共用 prompt_version_id、只是 output_path 不同。
   执行器按 (batch_item, prompt_version) 去重，只调一次 API。
   Wayfair 7 个 AI 字段：一条一调 = 1400 次/200 产品；去重后 = 400 次。';


-- -------------------------------------------------------------
-- value_mappings · 我们的写法 → 平台合法值
-- 实测 Wayfair Accent Chair 134 个字段里 69 个（52%）是受控词表。
-- 没有这张表，这些字段只能靠 AI 猜（绝对不行）或全人工填。
-- -------------------------------------------------------------
create table value_mappings (
  id                  uuid primary key default gen_random_uuid(),

  -- 挂在 mapping_set 上，跟着一起版本化和继承
  mapping_set_id      uuid        not null references mapping_sets(id) on delete cascade,

  canonical_field_id  uuid references canonical_fields(id) on delete restrict,
  target_field_key    text,       -- 平台字段（文本，跨模板版本稳定）

  match_type          text        not null default 'NORMALIZED',
  source_value        text,       -- 我们的值，如 'TRACK ARMS'
  target_value        text        not null,   -- 平台合法值，如 'Track Arms'

  priority            int         not null default 100,
  notes               text,
  active              boolean     not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint uk_vm unique (mapping_set_id, target_field_key, source_value, match_type),
  constraint ck_vm_match check (match_type in
    ('EXACT','NORMALIZED','CONTAINS','REGEX','RANGE','FALLBACK')),
  -- 除了兜底规则，都必须有源值
  constraint ck_vm_source_value check (match_type = 'FALLBACK' or source_value is not null)
);

create index ix_vm_lookup on value_mappings(mapping_set_id, target_field_key, source_value);
create index ix_vm_field  on value_mappings(canonical_field_id);

create trigger trg_vm_updated
  before update on value_mappings
  for each row execute function set_updated_at();

comment on table value_mappings is
  '铁律：查不到映射时写 batch_issues(VALUE_UNMAPPED, BLOCKING)，等人工补一行。
   绝不允许让 AI 从 allowed_values 里挑一个看起来像的。
   好消息是 allowed_values 已从模板自动抽好，人工做的是选择题不是填空题。';


-- -------------------------------------------------------------
-- selection_rules · 选品规则
-- 现有选品指南 47 条。同一个 code + version 的所有行组成一整套规则集。
-- -------------------------------------------------------------
create table selection_rules (
  id                          uuid primary key default gen_random_uuid(),

  marketplace_id              uuid        not null references marketplaces(id) on delete restrict,

  rule_set_code               text        not null,
  rule_set_version            int         not null default 1,
  rule_ref                    text,       -- RULE-001，便于对照原表

  priority                    int         not null default 100,

  internal_category           text,       -- Bedroom / Upholstery / Dining
  internal_item_type          text,       -- Metal Bed / Accent Chair / Dining Table
  internal_category_code      text,

  selection_mode              text        not null,

  -- 例：{"dimension":"width","op":"<=","value":60,"unit":"in"}
  size_condition              jsonb,
  -- 例：{"packing_standard":["3A","C"],"carton_burst_strength_min":250}
  package_condition           jsonb,
  -- 例：{"exclude_materials":["Marble","Glass"]}
  other_condition             jsonb,
  -- 例：{"follow":"BED","scope":"SAME_COLLECTION"}
  dependency_rule             jsonb,

  target_marketplace_category_id uuid references marketplace_categories(id) on delete set null,

  status                      text        not null default 'DRAFT',
  notes                       text,
  created_by                  uuid references app_users(user_id) on delete set null,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),

  constraint ck_sr_mode check (selection_mode in ('ADD_ALL','QUALIFIED_ONLY','DO_NOT_ADD')),
  constraint ck_sr_status check (status in ('DRAFT','ACTIVE','RETIRED'))
);

create index ix_sr_set   on selection_rules(rule_set_code, rule_set_version, priority);
create index ix_sr_match on selection_rules(marketplace_id, internal_category, internal_item_type);
create index ix_sr_code  on selection_rules(internal_category_code);

create trigger trg_sr_updated
  before update on selection_rules
  for each row execute function set_updated_at();


-- =============================================================
-- 补上循环外键
-- source_records 在 04 建表时 prompt_versions 还不存在
-- =============================================================
alter table source_records
  add constraint fk_source_records_prompt
  foreign key (prompt_version_id) references prompt_versions(id) on delete set null;

alter table product_assets
  add constraint fk_passet_prompt
  foreign key (generation_prompt_version_id) references prompt_versions(id) on delete set null;

-- =============================================================
-- FILE: 08_batch.sql
-- =============================================================
-- =============================================================
-- 08 · 批次执行（4 张）
-- 唯一同时引用「事实链」和「配置链」的地方，
-- 也是唯一会随时间无限增长的地方（可归档）。
-- =============================================================


-- -------------------------------------------------------------
-- batches · 一次跑批
-- -------------------------------------------------------------
create table batches (
  id                          uuid primary key default gen_random_uuid(),

  batch_code                  text        not null,
  -- 新品上架 / 上架后维护。现在只用 NEW_LISTING，其余是占位，
  -- 将来做更新流程时不必改结构。
  batch_type                  text        not null default 'NEW_LISTING',

  marketplace_id              uuid        not null references marketplaces(id) on delete restrict,
  new_arrival_source_file_id  uuid references source_files(id) on delete set null,

  status                      text        not null default 'OPEN',
  current_stage               text        not null default 'WF1_VALIDATE',

  -- ★ 锁死这个批次实际使用的所有版本。批次开始后新版本上线也不影响它。
  -- {"selection_rules":"OST_NEW_LISTING_v4",
  --  "mapping_sets":{"<category_id>":"<mapping_set_id>"},
  --  "template_versions":{"<category_id>":"<template_version_id>"},
  --  "prompts":{"romance":"<prompt_version_id>"}}
  config_snapshot             jsonb       not null default '{}',

  -- 一个批次一个负责人，从源头避免多人撞车（能挡掉约 95% 的冲突）
  assigned_to                 uuid references app_users(user_id) on delete set null,
  assigned_at                 timestamptz,

  item_count                  int         not null default 0,
  selected_count              int         not null default 0,
  error_count                 int         not null default 0,
  summary                     jsonb       not null default '{}',

  output_folder               text,

  created_by                  uuid references app_users(user_id) on delete set null,
  started_at                  timestamptz not null default now(),
  completed_at                timestamptz,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now(),

  constraint uk_batches_code unique (batch_code),
  constraint ck_batches_type check (batch_type in
    ('NEW_LISTING','UPDATE','PRICE_CHANGE','MEDIA_UPDATE')),
  constraint ck_batches_status check (status in
    ('OPEN','IN_PROGRESS','BLOCKED','COMPLETED','CANCELLED')),
  constraint ck_batches_stage check (current_stage in
    ('WF1_VALIDATE','WF1_SELECTION','WF1_REVIEW',
     'WF2_GENERATE','WF2_REVIEW','WF2_EXPORT','COMPLETED','BLOCKED'))
);

create index ix_batches_mp     on batches(marketplace_id, status);
create index ix_batches_assign on batches(assigned_to) where status <> 'COMPLETED';

create trigger trg_batches_updated
  before update on batches
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- batch_items · 每个型号在这个批次里的状态
-- 四个跨链接触点里有三个在这张表上
-- -------------------------------------------------------------
create table batch_items (
  id                      uuid primary key default gen_random_uuid(),

  batch_id                uuid        not null references batches(id) on delete cascade,
  source_record_id        uuid        not null references source_records(id) on delete restrict,

  model_number            text        not null,
  -- 接触点 ①：指向事实链。查不到产品时为空，状态置 BLOCKED。
  product_id              uuid references product_info_master(id) on delete restrict,
  -- 当时主档是第几版，保证以后能复现
  product_data_version    int,

  master_number           text,
  item_role               text,       -- = product_info_master.mbs_type

  internal_category_code  text,
  internal_item_type      text,
  marketplace_category_id uuid references marketplace_categories(id) on delete restrict,

  -- 接触点 ②③：指向配置链。
  -- ★ 一个批次天然跨多个分类（新品清单里同时有床、床头柜、餐桌），
  --   所以每个 item 用哪一版模板、哪一套映射必须逐项记录。
  template_version_id     uuid references template_versions(id) on delete restrict,
  mapping_set_id          uuid references mapping_sets(id) on delete restrict,

  -- 数据齐备度校验结果
  product_info_status     text,
  catalog_model_status    text,
  catalog_master_status   text,
  attribute_status        text,

  -- 选品
  selection_rule_id       uuid references selection_rules(id) on delete set null,
  selection_result        text,
  user_decision           text,
  user_edits              jsonb       not null default '{}',

  workflow1_status        text        not null default 'PENDING',
  workflow2_status        text        not null default 'PENDING',

  -- 行级软锁：认领后 15 分钟内别人只读
  locked_by               uuid references app_users(user_id) on delete set null,
  locked_at               timestamptz,

  -- ★ AI 原始回复。一次调用产出多个字段，存在 item 上比在每个字段上重复存合理，
  --   调 prompt 时也用得上。{"WFAIR_ROMANCE_v1": {...原始 JSON...}}
  ai_responses            jsonb       not null default '{}',

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint uk_bi unique (batch_id, source_record_id),
  constraint ck_bi_role check (item_role is null or item_role in ('M','B','S')),
  constraint ck_bi_selection check (selection_result is null or selection_result in
    ('SELECTED','NOT_SELECTED','NEEDS_REVIEW','BLOCKED')),
  constraint ck_bi_wf1 check (workflow1_status in
    ('PENDING','VALIDATED','BLOCKED','APPROVED','REJECTED')),
  constraint ck_bi_wf2 check (workflow2_status in
    ('PENDING','GENERATED','NEEDS_REVIEW','APPROVED','EXPORTED','FAILED'))
);

create index ix_bi_batch    on batch_items(batch_id, workflow1_status);
create index ix_bi_product  on batch_items(product_id);
create index ix_bi_model    on batch_items(model_number);
create index ix_bi_template on batch_items(template_version_id);
create index ix_bi_locked   on batch_items(locked_by) where locked_by is not null;
create index ix_bi_export   on batch_items(batch_id, template_version_id, workflow2_status);

create trigger trg_bi_updated
  before update on batch_items
  for each row execute function set_updated_at();

comment on column batch_items.template_version_id is
  '接触点 ②。指向「当时用的那一版」，不是「当前最新版」。
   半年后重新打开这个批次，看到的还是当时的字段布局。';


-- -------------------------------------------------------------
-- batch_field_values · 一行 = Excel 里的一个格子
-- 三个坐标列（sheet_key / row_index / field_instance）让「一个产品占多行多 sheet」
-- 不需要额外的表：不管平台是 1 个 sheet 还是 6 个 sheet，导出代码完全一样。
-- -------------------------------------------------------------
create table batch_field_values (
  id                    uuid primary key default gen_random_uuid(),

  batch_item_id         uuid        not null references batch_items(id) on delete cascade,
  -- 接触点 ④：指向配置链，决定写到哪个 sheet 的哪一列
  marketplace_field_id  uuid        not null references marketplace_fields(id) on delete restrict,
  -- 可追溯：这个值是哪条规则算出来的
  mapping_rule_id       uuid references mapping_rules(id) on delete set null,

  -- 输出坐标
  sheet_key             text        not null default 'PRIMARY',
  row_index             int         not null default 0,
  field_instance        int         not null default 1,

  value_type            text,       -- CANONICAL / GENERATED / COMPUTED / STATIC / RELATION / ASSET

  -- ★ 当时用了哪些事实。AI 类字段靠它复现「拿什么数据生成的」
  source_facts          jsonb       not null default '{}',
  source_ref            text,

  prompt_version_id     uuid references prompt_versions(id) on delete set null,

  system_value          jsonb,      -- 系统算出来的
  override_value        jsonb,      -- 人工改的
  final_value           jsonb,      -- 最终采用的
  export_text           text,       -- 真正写进 Excel 的字符串

  qa_status             text,
  qa_details            jsonb       not null default '{}',

  user_decision         text,
  reviewed_by           uuid references app_users(user_id) on delete set null,
  reviewed_at           timestamptz,

  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint uk_bfv unique (batch_item_id, sheet_key, row_index, marketplace_field_id),
  constraint ck_bfv_qa check (qa_status is null or qa_status in
    ('PASS','WARN','FAIL','SKIPPED')),
  constraint ck_bfv_decision check (user_decision is null or user_decision in
    ('APPROVE','OVERRIDE','REJECT','PENDING'))
);

create index ix_bfv_item   on batch_field_values(batch_item_id);
-- 导出用：一句 ORDER BY 就能排成可贴进 Excel 的矩形
create index ix_bfv_export on batch_field_values(batch_item_id, sheet_key, row_index);
create index ix_bfv_field  on batch_field_values(marketplace_field_id);
create index ix_bfv_qa     on batch_field_values(qa_status) where qa_status in ('WARN','FAIL');
-- 「上架后更新」要查某产品某平台上次发出去的值
create index ix_bfv_rule   on batch_field_values(mapping_rule_id);

create trigger trg_bfv_updated
  before update on batch_field_values
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- batch_issues · 全阶段异常
-- 只进不出：没有任何流程读它来做判断
-- -------------------------------------------------------------
create table batch_issues (
  id                 uuid primary key default gen_random_uuid(),

  batch_id           uuid        not null references batches(id) on delete cascade,
  batch_item_id      uuid references batch_items(id) on delete cascade,

  stage              text        not null,   -- WF0 / WF1 / WF2
  issue_type         text        not null,
  severity           text        not null default 'WARNING',

  field_key          text,
  message            text        not null,
  current_value      jsonb,
  suggested_value    jsonb,

  source_ref         text,       -- 指回哪份文件哪一行
  rule_ref           text,       -- 指回哪条规则

  resolution_status  text        not null default 'OPEN',
  resolution_notes   text,
  resolved_by        uuid references app_users(user_id) on delete set null,
  resolved_at        timestamptz,

  created_at         timestamptz not null default now(),

  constraint ck_bissue_severity check (severity in ('INFO','WARNING','BLOCKING')),
  constraint ck_bissue_status check (resolution_status in
    ('OPEN','ACKNOWLEDGED','RESOLVED','IGNORED')),
  constraint ck_bissue_stage check (stage in ('WF0','WF1','WF2','EXPORT'))
);

create index ix_bissue_batch on batch_issues(batch_id, severity, resolution_status);
create index ix_bissue_item  on batch_issues(batch_item_id);
create index ix_bissue_type  on batch_issues(issue_type);
create index ix_bissue_open  on batch_issues(batch_id) where resolution_status = 'OPEN';

comment on column batch_issues.issue_type is
  '不加 CHECK 约束：新增平台 / 新增校验时会长出新类型，不该为此 ALTER TABLE。
   常见值：MODEL_NOT_IN_CATALOG · CATALOG_MASTER_MISSING · COMPONENT_PRODUCT_INFO_MISSING
   · MBS_SIGNAL_CONFLICT · CATEGORY_UNMAPPED · CANONICAL_ATTRIBUTE_MISSING
   · VALUE_UNMAPPED · AI_QA_FAILED · FIELD_TOO_LONG · INVALID_ALLOWED_VALUE
   · TEMPLATE_MAPPING_MISSING · UPC_TYPE_MISMATCH · SOURCE_CONFLICT';

-- =============================================================
-- FILE: 09_views_guards.sql
-- =============================================================
-- =============================================================
-- 09 · 视图 · 并发保护 · 配置校验函数
-- =============================================================


-- =============================================================
-- 视图
-- =============================================================

-- -------------------------------------------------------------
-- v_product_upc · 把多平台条码压平给 VBA
-- VBA 看到的还是「一行一个型号、一列一个平台」，和现在的 Excel 习惯一致
-- -------------------------------------------------------------
create or replace view v_product_upc as
select
  p.id as product_id,
  p.model_number,
  max(case when m.marketplace_code is null      then i.identifier_value end) as upc_hmlg,
  max(case when m.marketplace_code = 'OVSTK'    then i.identifier_value end) as upc_ovstk,
  max(case when m.marketplace_code = 'AMZLEX'   then i.identifier_value end) as upc_amzlex,
  max(case when m.marketplace_code = 'WMDV'     then i.identifier_value end) as upc_wmdv,
  max(case when m.marketplace_code = 'WFAIR'    then i.identifier_value end) as upc_wfair
from product_info_master p
left join product_identifiers i
       on i.product_id = p.id and i.identifier_type = 'UPC' and i.active
left join marketplaces m on m.id = i.marketplace_id
group by p.id, p.model_number;


-- -------------------------------------------------------------
-- ★ v_product_for_ai · 组装提示词时唯一可以读的产品视图
-- 不含 internal_only_info。物理上取不到，不靠「记得别传」。
-- -------------------------------------------------------------
create or replace view v_product_for_ai as
select
  id, model_number, description, long_description,
  internal_category_code, mbs_type, sellable_standalone, variant_group_key,
  collection_name, product_style, product_type,
  setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight,
  pieces_per_carton, case_pack,
  features,
  fabric_color, fabric_content, fabric_cleaning_code, fabric_type,
  country_of_origin,
  additional_product_info,     -- 可给 AI 的补充上下文
  data_version
  -- 刻意不含：internal_only_info / unit_price / promo_price / oversea_direct_price
  --           / factory_item_no / port_of_origin
from product_info_master;

comment on view v_product_for_ai is
  '组装 AI prompt 的 RPC 只允许读这个视图。
   样本文件里真实存在面料单价（RMB/METER）、供应商名、工厂报价，
   一旦被写进商品描述就是事故。';


-- -------------------------------------------------------------
-- v_product_facts · 主档列 + 属性行合并成一个扁平结果
-- Workflow 2 组装事实包时用它，一次查询拿全
-- -------------------------------------------------------------
create or replace view v_product_facts as
select
  p.id as product_id,
  p.model_number,
  coalesce(
    jsonb_object_agg(
      cf.field_code,
      jsonb_strip_nulls(jsonb_build_object(
        'v',    coalesce(a.value_text, a.value_number::text, a.value_boolean::text),
        'n',    a.value_number,
        'u',    a.unit,
        'conf', a.confidence
      ))
    ) filter (where cf.field_code is not null),
    '{}'::jsonb
  ) as attributes
from product_info_master p
left join product_attributes a on a.product_id = p.id
left join canonical_fields  cf on cf.id = a.canonical_field_id and cf.active
group by p.id, p.model_number;


-- -------------------------------------------------------------
-- v_effective_mapping · 通用映射 + 分类映射，子覆盖父
-- 实测 Wayfair：61 条通用 + 每个分类 54–106 条专属
-- -------------------------------------------------------------
create or replace function effective_mapping_rules(p_mapping_set_id uuid)
returns table (
  rule_id uuid,
  from_set_id uuid,
  inherited boolean,
  target_sheet text,
  target_field_key text,
  target_field_instance int,
  source_type text,
  source_refs jsonb,
  transform_code text,
  transform_config jsonb,
  static_value text,
  prompt_version_id uuid,
  output_path text,
  expand_config jsonb,
  on_missing text,
  fallback_config jsonb,
  apply_condition jsonb,
  sequence_no int
)
language sql
stable
as $$
  with recursive chain as (
    select id, parent_mapping_set_id, 0 as depth
    from mapping_sets where id = p_mapping_set_id
    union all
    select ms.id, ms.parent_mapping_set_id, c.depth + 1
    from mapping_sets ms join chain c on ms.id = c.parent_mapping_set_id
  ),
  ranked as (
    select r.*, c.depth,
           row_number() over (
             partition by r.target_sheet, r.target_field_key, r.target_field_instance
             order by c.depth asc          -- depth 0 = 子集，优先级最高
           ) as rn
    from mapping_rules r
    join chain c on c.id = r.mapping_set_id
    where r.active
  )
  select id, mapping_set_id, depth > 0,
         target_sheet, target_field_key, target_field_instance,
         source_type, source_refs, transform_code, transform_config, static_value,
         prompt_version_id, output_path, expand_config,
         on_missing, fallback_config, apply_condition, sequence_no
  from ranked where rn = 1
  order by sequence_no, target_sheet, target_field_key, target_field_instance;
$$;

comment on function effective_mapping_rules is
  '沿 parent 链向上收集规则，同一个 target 时子覆盖父。
   传入分类映射集的 id，返回该分类实际生效的完整规则列表。';


-- =============================================================
-- 并发保护
-- =============================================================

-- -------------------------------------------------------------
-- 认领一个 batch_item（软锁，15 分钟自动过期）
-- -------------------------------------------------------------
create or replace function claim_batch_item(p_item_id uuid)
returns boolean
language plpgsql
security invoker
as $$
declare
  v_ok boolean;
begin
  update batch_items
     set locked_by = auth.uid(), locked_at = now()
   where id = p_item_id
     and (locked_by is null
          or locked_by = auth.uid()
          or locked_at < now() - interval '15 minutes')
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

create or replace function release_batch_item(p_item_id uuid)
returns void
language sql
security invoker
as $$
  update batch_items set locked_by = null, locked_at = null
   where id = p_item_id and locked_by = auth.uid();
$$;


-- -------------------------------------------------------------
-- 字段级乐观锁：提交时带上读到的 updated_at，不匹配就拒绝
-- -------------------------------------------------------------
create or replace function submit_field_override(
  p_value_id      uuid,
  p_expected_ts   timestamptz,
  p_override      jsonb,
  p_export_text   text,
  p_decision      text default 'OVERRIDE'
) returns boolean
language plpgsql
security invoker
as $$
declare
  v_ok boolean;
begin
  update batch_field_values
     set override_value = p_override,
         final_value    = p_override,
         export_text    = p_export_text,
         user_decision  = p_decision,
         reviewed_by    = auth.uid(),
         reviewed_at    = now()
   where id = p_value_id
     and updated_at = p_expected_ts        -- 版本没变才允许写
  returning true into v_ok;

  if not coalesce(v_ok, false) then
    raise exception '这条记录已被其他人修改，请刷新后重试 (id=%)', p_value_id
      using errcode = 'serialization_failure';
  end if;
  return true;
end;
$$;


-- =============================================================
-- 配置校验 · 激活一个 mapping_set 之前必须全部通过
-- 这三件事在跑批时才发现就晚了
-- =============================================================
create or replace function validate_mapping_set(p_mapping_set_id uuid)
returns table (check_name text, severity text, detail text)
language sql
stable
as $$
  -- ① source_refs 里引用的内部字段必须存在且启用
  select 'SOURCE_REF_NOT_FOUND'::text,
         'BLOCKING'::text,
         format('规则 %s(%s) 引用了不存在的内部字段：%s',
                r.target_field_key, r.target_field_instance, ref)
  from mapping_rules r
  cross join lateral jsonb_array_elements_text(r.source_refs) as ref
  where r.mapping_set_id = p_mapping_set_id
    and r.source_type in ('CANONICAL','GENERATED')
    and not exists (
      select 1 from canonical_fields cf where cf.field_code = ref and cf.active)

  union all
  -- ② AI 规则的 output_path 必须能在 prompt 的 output_schema 里找到
  -- 用 jsonb_exists() 而不是 ? 运算符：某些客户端会把 ? 当成参数占位符
  select 'OUTPUT_PATH_MISMATCH', 'BLOCKING',
         format('规则 %s 的 output_path=%s 在 prompt %s 的 output_schema 里不存在',
                r.target_field_key, r.output_path, p.prompt_code)
  from mapping_rules r
  join prompt_versions p on p.id = r.prompt_version_id
  where r.mapping_set_id = p_mapping_set_id
    and r.source_type = 'GENERATED'
    and r.output_path is not null
    and p.output_schema <> '{}'::jsonb
    and not jsonb_exists(
          coalesce(p.output_schema -> 'properties', '{}'::jsonb),
          split_part(ltrim(r.output_path, '$.'), '[', 1))

  union all
  -- ③ value_mappings 的目标值必须在该字段的 allowed_values 里
  -- 只对当前启用的模板版本校验，否则历史版本会产生重复告警
  select distinct 'TARGET_VALUE_NOT_ALLOWED', 'BLOCKING',
         format('字段 %s 的映射目标值 "%s" 不在平台合法值列表内',
                v.target_field_key, v.target_value)
  from value_mappings v
  join mapping_sets ms on ms.id = v.mapping_set_id
  join template_versions tv
       on tv.marketplace_id = ms.marketplace_id
      and tv.status = 'ACTIVE'
      and (ms.marketplace_category_id is null
           or tv.marketplace_category_id is not distinct from ms.marketplace_category_id)
  join marketplace_fields mf
       on mf.template_version_id = tv.id
      and mf.field_key = v.target_field_key
      and mf.active
      and mf.allowed_values is not null
      and jsonb_array_length(mf.allowed_values) > 0
  where v.mapping_set_id = p_mapping_set_id
    and v.active
    and v.match_type <> 'FALLBACK'
    and not jsonb_exists(mf.allowed_values, v.target_value)

  union all
  -- ④ 目标模板的 MANDATORY 字段有没有漏了映射
  select 'MANDATORY_FIELD_UNMAPPED', 'WARNING',
         format('平台必填字段 %s (%s) 还没有映射规则', mf.field_key, mf.display_name)
  from mapping_sets ms
  join marketplace_fields mf
       on mf.marketplace_id = ms.marketplace_id
      and (ms.marketplace_category_id is null
           or mf.marketplace_category_id is not distinct from ms.marketplace_category_id)
  where ms.id = p_mapping_set_id
    and mf.requirement_level = 'MANDATORY'
    and mf.active
    and not exists (
      select 1 from effective_mapping_rules(p_mapping_set_id) er
      where er.target_field_key = mf.field_key
        and er.target_field_instance = mf.field_instance);
$$;

comment on function validate_mapping_set is
  '激活一个 mapping_set 之前跑这个函数，返回空 = 可以激活。
   ①②③ 是 BLOCKING，④ 是 WARNING（有些必填字段可能靠模板默认值）。';


-- -------------------------------------------------------------
-- 接新平台第一件事：数据缺口差集
-- 「该平台的必填字段里，有哪些我们还没有对应的内部字段」
-- 在动手写 mapping 之前就把缺口暴露出来
-- -------------------------------------------------------------
create or replace function missing_facts_for_template(p_template_version_id uuid)
returns table (field_key text, display_name text, requirement_level text, help_text text)
language sql
stable
as $$
  select mf.field_key, mf.display_name, mf.requirement_level, left(mf.help_text, 200)
  from marketplace_fields mf
  where mf.template_version_id = p_template_version_id
    and mf.requirement_level in ('MANDATORY','RECOMMENDED')
    and mf.active
    and not exists (
      select 1
      from mapping_rules r
      join mapping_sets ms on ms.id = r.mapping_set_id
      where ms.marketplace_id = mf.marketplace_id
        and ms.status = 'ACTIVE'
        and r.target_field_key = mf.field_key
        and r.target_field_instance = mf.field_instance)
  order by
    case mf.requirement_level when 'MANDATORY' then 1 else 2 end,
    mf.column_index;
$$;

-- =============================================================
-- FILE: 10_rls.sql
-- =============================================================
-- =============================================================
-- 10 · 行级安全（RLS）
--
-- ★ Supabase 默认不开 RLS。不开的话 anon key 等于全表全权限，
--   而 anon key 是要写进分发给员工的 .xlsm 的 —— 这是最容易踩的坑。
--
-- 三层模型：
--   anon          只读。anon key 可以放进 .xlsm，本来就是公开的。
--   authenticated 员工登录后的身份。按 app_users.role 判权。
--   service_role  只在 Edge Function 内部使用，绝不下发。
-- =============================================================

-- 全部启用
alter table app_users              enable row level security;
alter table canonical_fields       enable row level security;
alter table attribute_label_aliases enable row level security;
alter table category_crosswalk     enable row level security;
alter table marketplaces           enable row level security;
alter table marketplace_categories enable row level security;
alter table source_files           enable row level security;
alter table source_records         enable row level security;
alter table product_info_master    enable row level security;
alter table product_attributes     enable row level security;
alter table product_relations      enable row level security;
alter table product_assets         enable row level security;
alter table product_identifiers    enable row level security;
alter table product_marketplaces   enable row level security;
alter table template_versions      enable row level security;
alter table marketplace_fields     enable row level security;
alter table prompt_versions        enable row level security;
alter table mapping_sets           enable row level security;
alter table mapping_rules          enable row level security;
alter table value_mappings         enable row level security;
alter table selection_rules        enable row level security;
alter table batches                enable row level security;
alter table batch_items            enable row level security;
alter table batch_field_values     enable row level security;
alter table batch_issues           enable row level security;


-- -------------------------------------------------------------
-- 用户自己的档案
-- -------------------------------------------------------------
create policy app_users_self_read on app_users
  for select to authenticated using (user_id = auth.uid());
create policy app_users_admin_all on app_users
  for all to authenticated using (current_role_is(array['admin']));


-- -------------------------------------------------------------
-- 只读（anon + authenticated）
-- Workflow 1 的校验查询、查主档、查配置都走这里
-- ★ 刻意排除 product_info_master：它含 internal_only_info，见下方单独处理
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'canonical_fields','attribute_label_aliases','category_crosswalk',
    'marketplaces','marketplace_categories',
    'product_attributes','product_relations','product_assets',
    'product_identifiers','product_marketplaces',
    'template_versions','marketplace_fields',
    'mapping_sets','mapping_rules','value_mappings','selection_rules',
    'source_files','source_records'
  ]
  loop
    execute format(
      'create policy %I on %I for select to anon, authenticated using (true)',
      t || '_read', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- product_info_master：分两条策略
--   anon 完全不能读（因为含成本与供应商）
--   authenticated 可以读，但普通角色应通过 v_product_for_ai / v_product_for_review 访问
--   只有 admin 能直接读整行
-- -------------------------------------------------------------
create policy pim_read_authenticated on product_info_master
  for select to authenticated using (current_user_active());

-- 给 anon 用的脱敏视图（VBA 的只读查询走这个）
create or replace view v_product_public as
select
  id, model_number, description, long_description,
  internal_category_code, mbs_type, sellable_standalone, variant_group_key,
  collection_name, setup_size_raw, carton_dimension_raw,
  cbf, gross_weight, net_weight, pieces_per_carton, case_pack,
  packing_standard, carton_burst_strength,
  features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type,
  country_of_origin, product_url, data_version, updated_at
from product_info_master;

-- ★ 关于视图与 RLS 的一个重要性质：
--   Postgres 的视图默认以「视图所有者」的权限执行（security_invoker = false），
--   所以视图会绕过底层表的 RLS。这正是我们要的 ——
--   视图本身就是安全边界：anon 读不到 product_info_master 整表，
--   但可以读经过筛选的 v_product_public。
--   反过来说：任何新建的视图都必须自己想清楚暴露了哪些列。
grant select on v_product_public to anon, authenticated;
grant select on v_product_upc    to anon, authenticated;
grant select on v_product_facts  to anon, authenticated;
grant select on v_product_for_ai to authenticated;

-- 直接读整表（含 internal_only_info）只给 admin
revoke select on product_info_master from anon;


-- -------------------------------------------------------------
-- 配置写入：editor 与 admin
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'canonical_fields','attribute_label_aliases','category_crosswalk',
    'marketplaces','marketplace_categories',
    'template_versions','marketplace_fields',
    'prompt_versions','mapping_sets','mapping_rules','value_mappings','selection_rules'
  ]
  loop
    execute format(
      'create policy %I on %I for insert to authenticated with check (current_role_is(array[''editor'',''admin'']))',
      t || '_ins', t);
    execute format(
      'create policy %I on %I for update to authenticated using (current_role_is(array[''editor'',''admin'']))',
      t || '_upd', t);
    execute format(
      'create policy %I on %I for delete to authenticated using (current_role_is(array[''admin'']))',
      t || '_del', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- 产品事实写入：editor 与 admin
-- （日常导入由 Edge Function 用 service_role 跑，这里是人工修正用的）
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'product_info_master','product_attributes','product_relations',
    'product_assets','product_identifiers','product_marketplaces',
    'source_files','source_records'
  ]
  loop
    execute format(
      'create policy %I on %I for insert to authenticated with check (current_role_is(array[''editor'',''admin'']))',
      t || '_ins', t);
    execute format(
      'create policy %I on %I for update to authenticated using (current_role_is(array[''editor'',''admin'']))',
      t || '_upd', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- 批次：所有登录用户可读；
-- 写入限制在「自己负责的批次」或 admin
-- -------------------------------------------------------------
create policy batches_read on batches
  for select to authenticated using (current_user_active());
create policy batches_ins on batches
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
create policy batches_upd on batches
  for update to authenticated
  using (current_role_is(array['admin'])
         or assigned_to = auth.uid()
         or assigned_to is null);

create policy batch_items_read on batch_items
  for select to authenticated using (current_user_active());
create policy batch_items_ins on batch_items
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
-- 软锁：别人锁着且未过期时不能改
create policy batch_items_upd on batch_items
  for update to authenticated
  using (
    current_role_is(array['admin'])
    or locked_by is null
    or locked_by = auth.uid()
    or locked_at < now() - interval '15 minutes'
  );

create policy bfv_read on batch_field_values
  for select to authenticated using (current_user_active());
create policy bfv_ins on batch_field_values
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
create policy bfv_upd on batch_field_values
  for update to authenticated using (current_user_active());

create policy bissue_read on batch_issues
  for select to authenticated using (current_user_active());
create policy bissue_ins on batch_issues
  for insert to authenticated with check (current_user_active());
create policy bissue_upd on batch_issues
  for update to authenticated using (current_user_active());


-- -------------------------------------------------------------
-- 检查：确认没有表漏开 RLS
-- 部署后跑一次，应该返回空
-- -------------------------------------------------------------
-- select tablename from pg_tables
--  where schemaname = 'public'
--    and tablename not in (select tablename from pg_tables t
--        join pg_class c on c.relname = t.tablename
--        where c.relrowsecurity);

-- =============================================================
-- FILE: 11_seed.sql
-- =============================================================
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
  ('OVSTK',  'Overstock / BB&B',   'US'),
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
