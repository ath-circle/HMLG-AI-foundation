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
