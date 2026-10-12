-- =============================================================
-- 98 · dropbox_media_links 独立成为唯一存储（不再写 Airtable）
--
-- sql/75 把它建成 Airtable「Dropbox Image URL」base 的镜像。现在
-- dropbox-export 不再写 Airtable，这张表就是唯一的存储，所以补三样：
--
--   1. last_run / batch_order —— Airtable 那边靠 "Last Run" 和 "Batch Order"
--      两列把行按粘贴顺序排回来；镜像当时特意没存，现在要存。
--   2. 唯一键不区分大小写 —— Airtable 的查找是 LOWER() 比较的，再次粘贴
--      "194s1031br-1" 会更新原来的 "194S1031BR-1" 而不是新建一行。
--      原来的 unique(marketplace_code, supplier_sku) 区分大小写，会丢掉这个行为。
--   3. dml_upsert() —— 写一行并告诉调用方是「新建」还是「更新」
--      （结果表里那个 created / updated 标记），一次往返完成。
--
-- media 仍然整体覆盖，不合并、不留历史（跟以前一样）。
-- =============================================================

alter table dropbox_media_links
  add column if not exists last_run    timestamptz,
  add column if not exists batch_order integer;

-- 先确认没有只差大小写的重复行；有的话下面建唯一索引会失败，这里提前给出明确的报错。
do $$
declare dup text;
begin
  select string_agg(k, ', ') into dup
  from (
    select marketplace_code || ' / ' || lower(supplier_sku) as k
    from dropbox_media_links
    group by marketplace_code, lower(supplier_sku)
    having count(*) > 1
  ) s;
  if dup is not null then
    raise exception 'dropbox_media_links has SKUs that differ only by case: %. Merge them first.', dup;
  end if;
end $$;

alter table dropbox_media_links drop constraint if exists uk_dml_marketplace_sku;
create unique index if not exists uk_dml_marketplace_sku_ci
  on dropbox_media_links (marketplace_code, lower(supplier_sku));

create index if not exists ix_dml_run
  on dropbox_media_links (marketplace_code, last_run desc, batch_order);

-- 写一行。新建返回 'created'，已存在返回 'updated'。
-- (xmax = 0) 只在这一行是本次 INSERT 新建时成立，是 Postgres 里判断 upsert
-- 走了哪条分支的惯用写法。
create or replace function dml_upsert(
  p_marketplace_code     text,
  p_supplier_sku         text,
  p_internal_model_number text,
  p_media                jsonb,
  p_last_run             timestamptz,
  p_batch_order          integer
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted boolean;
begin
  insert into dropbox_media_links as d
    (marketplace_code, supplier_sku, internal_model_number, media, last_run, batch_order)
  values
    (p_marketplace_code, p_supplier_sku, p_internal_model_number, coalesce(p_media, '{}'::jsonb), p_last_run, p_batch_order)
  on conflict (marketplace_code, lower(supplier_sku)) do update
    set supplier_sku          = excluded.supplier_sku,
        internal_model_number = excluded.internal_model_number,
        media                 = excluded.media,
        last_run              = excluded.last_run,
        batch_order           = excluded.batch_order
  returning (xmax = 0) into inserted;

  return case when inserted then 'created' else 'updated' end;
end $$;

revoke all on function dml_upsert(text, text, text, jsonb, timestamptz, integer) from public, anon, authenticated;
grant execute on function dml_upsert(text, text, text, jsonb, timestamptz, integer) to service_role;

comment on table dropbox_media_links is
  'dropbox-export edge function 写出的 Dropbox 媒体链接，是这个工具唯一的存储（不再写 Airtable）。一个 (marketplace_code, lower(supplier_sku)) 一行，media 是 JSONB，键是各平台上架模板的字段名；重复导出整体覆盖。last_run / batch_order 记录最近一次导出的时间和粘贴顺序，用来把行排回粘贴时的顺序。';
