-- =============================================================
-- 132_bundle_import_star_fallback.sql · the Bundle sheet import treats "X" and "X*" as the same single
--
-- A trailing "*" on a model number only marks a multi-carton product (sql/131). The Bundle sheet often names a
-- component without it (master 1632-1DW* -> single 1632-1) while the catalog holds 1632-1*, so the exact-name
-- join dropped those links (104 masters in the 11-01 export). wf0_import_bundle() now looks the single up as
-- the exact name, else with "*", else without it; masters still have to match exactly.
-- =============================================================

CREATE OR REPLACE FUNCTION public.wf0_import_bundle(p_rows jsonb, p_file_name text DEFAULT NULL::text, p_file_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_source_file_id uuid;
  v_written         int := 0;
  v_missing_master  int := 0;
  v_missing_single  int := 0;
  v_total_rows      int;
  v_refresh         jsonb;
  v_affected        uuid[];
  v_base_linked     int := 0;
  v_labels_changed  int := 0;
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
  -- a trailing "*" is only a multi-carton mark, the same single: exact name first, then with "*", then without
  join lateral (
    select p.id
    from product_info_master p
    where p.model_number in (t.single, t.single || '*', case when t.single like '%*' then left(t.single, length(t.single) - 1) end)
    order by case when p.model_number = t.single then 0 when p.model_number = t.single || '*' then 1 else 2 end
    limit 1
  ) cp on true
  where pp.id <> cp.id
  on conflict (parent_product_id, child_product_id, relation_type) do update set
    quantity = excluded.quantity, updated_at = now();
  get diagnostics v_written = row_count;

  select count(*) into v_missing_master
  from tmp_bundle_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.master);

  select count(*) into v_missing_single
  from tmp_bundle_rows t
  where not exists (
    select 1 from product_info_master p
    where p.model_number in (t.single, t.single || '*', case when t.single like '%*' then left(t.single, length(t.single) - 1) end));

  select array_agg(distinct pp.id) into v_affected
  from tmp_bundle_rows t
  join product_info_master pp on pp.model_number = t.master;

  v_refresh := wf0_refresh_bundle_components(v_affected);
  v_base_linked := link_bundle_base_pieces(v_affected);
  v_labels_changed := apply_bundle_set_labels(v_affected);

  return jsonb_build_object(
    'source_file_id',   v_source_file_id,
    'rows_in_file',      v_total_rows,
    'relations_written', v_written,
    'masters_not_found',  v_missing_master,
    'singles_not_found',  v_missing_single,
    'bundle_components_refresh', v_refresh,
    'base_pieces_linked', v_base_linked,
    'set_labels_changed', v_labels_changed
  );
end;
$function$;
