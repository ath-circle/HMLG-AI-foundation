-- =============================================================
-- 44_import_bundle_and_images.sql · Website Export "Bundle" and "Image
-- Link" sheets, ported the same way sql/38-42 ported "Catalog":
-- browser parses the .xlsx, Edge Function forwards plain rows, this
-- function does the actual write. Until now these two sheets only had a
-- local-PowerShell path (import_02_images.ps1, import_03_bundle.ps1) —
-- there was no way to run them from the web upload tab.
--
-- Grouping (Master row followed by its Single/component rows) and the
-- per-model image sequence number are resolved in the browser before the
-- rows are sent here, same division of labor as the Catalog sheet: this
-- function receives already-flat rows and just writes them.
-- =============================================================

create or replace function wf0_import_bundle(
  p_rows      jsonb,
  p_file_name text default null,
  p_file_hash text default null
) returns jsonb
language plpgsql
as $$
declare
  v_source_file_id uuid;
  v_written         int := 0;
  v_missing_master  int := 0;
  v_missing_single  int := 0;
  v_total_rows      int;
begin
  v_total_rows := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total_rows = 0 then
    raise exception 'No rows to import.';
  end if;

  if p_file_hash is not null then
    insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
    values ('WEBSITE_EXPORT', coalesce(p_file_name, 'upload.xlsx'), p_file_hash, 'KNOWN', 'WEBSITE_EXPORT_BUNDLE', 'PARSED', now())
    on conflict (file_hash) do update set status = 'PARSED'
    returning id into v_source_file_id;
  end if;

  create temporary table tmp_bundle_rows on commit drop as
  select
    nullif(r.elem->>'master', '') as master,
    nullif(r.elem->>'single', '') as single,
    coalesce(nullif(r.elem->>'qty', '')::numeric, 1) as qty
  from jsonb_array_elements(p_rows) as r(elem)
  where nullif(r.elem->>'master', '') is not null
    and nullif(r.elem->>'single', '') is not null;

  insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
  select pp.id, cp.id, 'COMPONENT', t.qty
  from tmp_bundle_rows t
  join product_info_master pp on pp.model_number = t.master
  join product_info_master cp on cp.model_number = t.single
  where pp.id <> cp.id
  on conflict (parent_product_id, child_product_id, relation_type) do update set
    quantity = excluded.quantity, updated_at = now();
  get diagnostics v_written = row_count;

  select count(*) into v_missing_master
  from tmp_bundle_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.master);

  select count(*) into v_missing_single
  from tmp_bundle_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.single);

  return jsonb_build_object(
    'source_file_id',   v_source_file_id,
    'rows_in_file',      v_total_rows,
    'relations_written', v_written,
    'masters_not_found',  v_missing_master,
    'singles_not_found',  v_missing_single
  );
end;
$$;

revoke all on function wf0_import_bundle(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_bundle(jsonb, text, text) to service_role;

create or replace function wf0_import_images(
  p_rows      jsonb,
  p_file_name text default null,
  p_file_hash text default null
) returns jsonb
language plpgsql
as $$
declare
  v_source_file_id uuid;
  v_written         int := 0;
  v_missing         int := 0;
  v_total_rows      int;
begin
  v_total_rows := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total_rows = 0 then
    raise exception 'No rows to import.';
  end if;

  if p_file_hash is not null then
    insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
    values ('WEBSITE_EXPORT', coalesce(p_file_name, 'upload.xlsx'), p_file_hash, 'KNOWN', 'WEBSITE_EXPORT_IMAGES', 'PARSED', now())
    on conflict (file_hash) do update set status = 'PARSED'
    returning id into v_source_file_id;
  end if;

  create temporary table tmp_image_rows on commit drop as
  select
    nullif(r.elem->>'model', '') as model_number,
    (r.elem->>'seq')::int         as seq,
    nullif(r.elem->>'url', '')    as url
  from jsonb_array_elements(p_rows) as r(elem)
  where nullif(r.elem->>'model', '') is not null
    and nullif(r.elem->>'url', '') is not null;

  insert into product_assets (product_id, asset_type, source_type, sequence_no, source_url, status)
  select p.id, 'PRODUCT', 'ERP', t.seq, t.url, 'ACTIVE'
  from tmp_image_rows t
  join product_info_master p on p.model_number = t.model_number
  on conflict (product_id, asset_type, sequence_no) do update set
    source_url = excluded.source_url, updated_at = now();
  get diagnostics v_written = row_count;

  select count(*) into v_missing
  from tmp_image_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.model_number);

  return jsonb_build_object(
    'source_file_id',  v_source_file_id,
    'rows_in_file',     v_total_rows,
    'images_written',   v_written,
    'models_not_found', v_missing
  );
end;
$$;

revoke all on function wf0_import_images(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_images(jsonb, text, text) to service_role;
