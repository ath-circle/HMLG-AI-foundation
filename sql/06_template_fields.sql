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
