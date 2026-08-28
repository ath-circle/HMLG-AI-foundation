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
