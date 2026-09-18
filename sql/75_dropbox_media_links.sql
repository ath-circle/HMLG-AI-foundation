-- =============================================================
-- 75 · dropbox_media_links · dropbox-export 工具写出的媒体链接
--
-- 一个 marketplace + Supplier SKU 一行，media 用 JSONB 存这一行在
-- Airtable 里写的所有字段（Product Image 1、Variation Image 1、
-- Product PDF 1... 每个平台字段形状都不一样，跟 marketplace_fields
-- 一样不为此加表加列，直接用 JSONB 吸收差异）。
-- 重复跑同一个 SKU 就整体覆盖 media，不追加历史。
-- =============================================================
create table dropbox_media_links (
  id                      uuid primary key default gen_random_uuid(),

  marketplace_code        text not null,   -- OVSTK / AMZLEX / WMDV / Boscov（跟 dropbox-export 里用的名字一致）
  supplier_sku            text not null,
  internal_model_number   text,

  -- 键是 Airtable 字段名本身（"Product Image 1"、"Assembly Instructions"...），
  -- 值是 raw=1 的 Dropbox 直链。null 值不写进去（等于清空）。
  media                   jsonb not null default '{}',

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  constraint uk_dml_marketplace_sku unique (marketplace_code, supplier_sku)
);

create index ix_dml_marketplace on dropbox_media_links(marketplace_code);
create index ix_dml_model_number on dropbox_media_links(internal_model_number) where internal_model_number is not null;

create trigger trg_dml_updated
  before update on dropbox_media_links
  for each row execute function set_updated_at();

comment on table dropbox_media_links is
  'dropbox-export edge function 写出的 Dropbox 媒体链接快照，跟 Airtable「Dropbox Image URL」base 的内容一一对应，供 Supabase 侧的流程读取而不必回查 Airtable。重复导出同一个 (marketplace_code, supplier_sku) 会整体覆盖 media。';
