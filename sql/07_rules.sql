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
