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
