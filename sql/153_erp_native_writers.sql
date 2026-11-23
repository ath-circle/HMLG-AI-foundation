-- =============================================================
-- 153_erp_native_writers.sql · The ERP apply steps write the product tables themselves
--
-- erp_write_products and erp_write_relations are the bodies of wf0_import_website_export and wf0_import_bundle
-- (copied from the database), with what the ERP path does not use removed:
--   - the source_files registration and the file parameters
--   - the website-only columns (promo_expire_on, oversea_direct_price, availability_raw, confirmed_raw,
--     estimated_raw, product_url): the ERP carries none of them, so they are no longer written
--   - the internal_category_code alignment (retired)
--   - the assembly_required scan over every product's Features: the ERP's Need Assembled flag is the answer
--     (erp_apply_catalog); swivel is now read from the batch's own Features instead of every product's
-- and with one addition: the product's own barcode (ERP UPC entry typed HMLG) is also written to
-- product_info_master.upc, which wf_lookup_model_numbers_by_upc, wf_lookup_model_upcs and dropbox-export read
-- (only where master_upc is empty, they are mutually exclusive). The live wf0_import_website_export had
-- stopped writing that column.
--
-- erp_apply_catalog / erp_apply_relations now call these instead of the wf0_ functions, which sql/154 drops.
-- =============================================================

CREATE OR REPLACE FUNCTION public.erp_write_products(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_pim_written     int := 0;
  v_upc_written     int := 0;
  v_upc_skipped     int := 0;
  v_attr_written    int := 0;
  v_extra_written   int := 0;
  v_total_rows      int;
  v_variant_groups   jsonb;
begin
  v_total_rows := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total_rows = 0 then
    raise exception 'No rows to import.';
  end if;

  -- One row per model, keeping the last occurrence if the file somehow
  -- repeats a model number (ON CONFLICT ... DO UPDATE cannot touch the same
  -- row twice in one statement).
  create temporary table tmp_import_rows on commit drop as
  select distinct on (model_number) *
  from (
    select
      r.elem->>'model'               as model_number,
      r.elem->>'description'          as description,
      r.elem->>'long_description'     as long_description,
      r.elem->>'categories'           as internal_category_raw,
      btrim(r.elem->>'collection', '; ') as collection_name,
      r.elem->>'setup_size'           as setup_size_raw,
      r.elem->>'carton_dimension'     as carton_dimension_raw,
      nullif(r.elem->>'cbf', '')::numeric                as cbf,
      nullif(r.elem->>'gross_weight', '')::numeric        as gross_weight,
      nullif(r.elem->>'net_weight', '')::numeric          as net_weight,
      r.elem->>'pcs'                  as pcs_raw,
      r.elem->>'freight'              as freight_type_raw,
      coalesce((
        select array_agg(x) from jsonb_array_elements_text(coalesce(r.elem->'features', '[]'::jsonb)) x
      ), '{}') as features,
      r.elem->>'fabric_color'         as fabric_color,
      r.elem->>'fabric_content'       as fabric_content,
      r.elem->>'fabric_cleaning_code' as fabric_cleaning_code,
      r.elem->>'fabric_type'          as fabric_type,
      r.elem->>'country'              as country_of_origin,
      nullif(r.elem->>'unit_price', '')::numeric          as unit_price,
      nullif(r.elem->>'promo_price', '')::numeric         as promo_price,
      nullif(r.elem->>'upc', '')      as upc,
      coalesce(r.elem->'additional_dimensions', '[]'::jsonb) as additional_dimensions,
      r.ord                           as ord
    from jsonb_array_elements(p_rows) with ordinality as r(elem, ord)
    where nullif(r.elem->>'model', '') is not null
  ) x
  order by model_number, ord desc;

  -- ---- product_info_master, NEVER_OVERWRITE_WITH_NULL ----
  insert into product_info_master (
    model_number, description, long_description, internal_category_raw, collection_name,
    setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight, pcs_raw, freight_type_raw,
    features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type, country_of_origin,
    unit_price, promo_price
  )
  select
    model_number, description, long_description, internal_category_raw, collection_name,
    setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight, pcs_raw, freight_type_raw,
    features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type, country_of_origin,
    unit_price, promo_price
  from tmp_import_rows
  on conflict (model_number) do update set
    description            = coalesce(excluded.description, product_info_master.description),
    long_description        = case when product_info_master.long_description_imported then product_info_master.long_description
                                   else coalesce(excluded.long_description, product_info_master.long_description) end,
    internal_category_raw   = coalesce(excluded.internal_category_raw, product_info_master.internal_category_raw),
    collection_name          = coalesce(excluded.collection_name, product_info_master.collection_name),
    setup_size_raw           = coalesce(excluded.setup_size_raw, product_info_master.setup_size_raw),
    carton_dimension_raw     = coalesce(excluded.carton_dimension_raw, product_info_master.carton_dimension_raw),
    cbf                      = coalesce(excluded.cbf, product_info_master.cbf),
    gross_weight             = coalesce(excluded.gross_weight, product_info_master.gross_weight),
    net_weight               = coalesce(excluded.net_weight, product_info_master.net_weight),
    pcs_raw                  = coalesce(excluded.pcs_raw, product_info_master.pcs_raw),
    freight_type_raw         = coalesce(excluded.freight_type_raw, product_info_master.freight_type_raw),
    features                 = case when array_length(excluded.features, 1) > 0
                                     then excluded.features else product_info_master.features end,
    fabric_color             = coalesce(excluded.fabric_color, product_info_master.fabric_color),
    fabric_content           = coalesce(excluded.fabric_content, product_info_master.fabric_content),
    fabric_cleaning_code     = coalesce(excluded.fabric_cleaning_code, product_info_master.fabric_cleaning_code),
    fabric_type              = coalesce(excluded.fabric_type, product_info_master.fabric_type),
    country_of_origin        = coalesce(excluded.country_of_origin, product_info_master.country_of_origin),
    unit_price                = coalesce(excluded.unit_price, product_info_master.unit_price),
    promo_price                = coalesce(excluded.promo_price, product_info_master.promo_price),
    data_version                    = product_info_master.data_version + 1,
    updated_at                       = now();
  get diagnostics v_pim_written = row_count;

  -- ---- UPC: exclude any code shared by two different models in this call,
  -- AND any code already claimed (active) by a different, already-committed
  -- product - the check that keeps one shared carton UPC from crashing a
  -- later chunk against an earlier one's write. ----
  create temporary table tmp_upc_candidates on commit drop as
  select model_number, upc from tmp_import_rows
  where upc is not null and upc !~ ';';

  create temporary table tmp_upc_safe on commit drop as
  select distinct model_number, upc from tmp_upc_candidates c
  where not exists (
      select 1 from tmp_upc_candidates c2
      where c2.upc = c.upc and c2.model_number <> c.model_number
    )
    and not exists (
      select 1 from product_identifiers pi
      join product_info_master p2 on p2.id = pi.product_id
      where pi.identifier_value = c.upc and pi.identifier_type = 'UPC' and pi.active
        and p2.model_number <> c.model_number
    );

  insert into product_identifiers (product_id, marketplace_id, identifier_type, identifier_value)
  select p.id, null, 'UPC', s.upc
  from tmp_upc_safe s
  join product_info_master p on p.model_number = s.model_number
  on conflict (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type)
  do update set identifier_value = excluded.identifier_value;
  get diagnostics v_upc_written = row_count;

  -- upc / master_upc are mutually exclusive (sql/42): a set that lists its carton codes in master_upc keeps no upc.
  -- No uniqueness on upc (sql/41): two products can share a physical carton code, so this uses every code, not only the safe ones.
  update product_info_master p
     set upc = s.upc, updated_at = now()
    from tmp_upc_candidates s
   where s.model_number = p.model_number and p.master_upc is null and p.upc is distinct from s.upc;

  select
    (select count(distinct upc) from tmp_upc_candidates) - (select count(distinct upc) from tmp_upc_safe)
  into v_upc_skipped;

  -- ---- Additional Dimension 1-10: split "Label: value", match against the
  -- shared alias table. Recognised + numeric -> product_attributes.
  -- Everything else (unknown label, or known label with no number found) is
  -- handled by the two blocks below. ----
  create temporary table tmp_dims on commit drop as
  select
    t.model_number,
    lower(btrim(split_part(d.raw, ':', 1)))              as label,
    btrim(substring(d.raw from position(':' in d.raw) + 1)) as val,
    d.raw
  from tmp_import_rows t
  cross join lateral jsonb_array_elements_text(t.additional_dimensions) as d(raw)
  where d.raw ~ ':';

  with matched as (
    select
      td.model_number, cf.field_code, cf.id as canonical_field_id,
      (regexp_match(td.val, '-?[\d.]+'))[1]::numeric as num,
      ala.default_unit as unit, td.raw
    from tmp_dims td
    join attribute_label_aliases ala on ala.raw_label = td.label
    join canonical_fields cf on cf.id = ala.canonical_field_id
    where regexp_match(td.val, '-?[\d.]+') is not null
  ),
  dedup as (
    select distinct on (model_number, field_code) *
    from matched
    order by model_number, field_code
  )
  insert into product_attributes (product_id, canonical_field_id, value_number, unit, source_method, source_raw_value)
  select p.id, d.canonical_field_id, d.num, d.unit, 'PARSER', d.raw
  from dedup d
  join product_info_master p on p.model_number = d.model_number
  on conflict (product_id, canonical_field_id) do update set
    value_number = excluded.value_number, unit = excluded.unit,
    source_raw_value = excluded.source_raw_value, updated_at = now();
  get diagnostics v_attr_written = row_count;

  -- ---- Weight capacity from the Features text, only where the Additional
  -- Dimension parse above (or an earlier import) did not already provide one ----
  with wc as (
    select t.model_number,
      (regexp_match(array_to_string(t.features, ' | '), 'Weight capacity:\s*([\d.]+)\s*lbs?', 'i'))[1]::numeric as val
    from tmp_import_rows t
  )
  insert into product_attributes (product_id, canonical_field_id, value_number, unit, source_method, source_raw_value)
  select p.id, cf.id, wc.val, 'lb', 'PARSER', 'Weight capacity (from Features)'
  from wc
  join product_info_master p on p.model_number = wc.model_number
  join canonical_fields cf on cf.field_code = 'weight_capacity'
  where wc.val is not null
    and not exists (select 1 from product_attributes pa where pa.product_id = p.id and pa.canonical_field_id = cf.id)
  on conflict (product_id, canonical_field_id) do nothing;

  -- ---- swivel, from this batch's Features text. (assembly_required is the ERP's Need Assembled flag,
  -- set in erp_apply_catalog.) ----
  insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method)
  select p.id, cf.id, true, 'PARSER'
  from tmp_import_rows t
  join product_info_master p on p.model_number = t.model_number
  join canonical_fields cf on cf.field_code = 'swivel'
  where exists (select 1 from unnest(t.features) f where f ilike '%swivel%')
  on conflict (product_id, canonical_field_id) do update set value_boolean = true, updated_at = now();

  -- ---- Unrecognised Additional Dimension labels: zero data loss into
  -- additional_product_info.component_dimensions, merged rather than
  -- replaced so an earlier import's labels are not wiped by this one. ----
  with unrecognized as (
    select
      td.model_number,
      lower(regexp_replace(regexp_replace(split_part(td.raw, ':', 1), '[^\w\s/-]', '', 'g'), '\s+', '_', 'g')) as safe_label,
      td.val
    from tmp_dims td
    where not exists (select 1 from attribute_label_aliases a where a.raw_label = td.label)
  ),
  agg as (
    select model_number, jsonb_object_agg(safe_label, val) as extra
    from unrecognized
    where safe_label <> ''
    group by model_number
  )
  update product_info_master pim
  set additional_product_info = jsonb_set(
        coalesce(pim.additional_product_info, '{}'::jsonb),
        '{component_dimensions}',
        coalesce(pim.additional_product_info->'component_dimensions', '{}'::jsonb) || agg.extra
      ),
      updated_at = now()
  from agg
  where agg.model_number = pim.model_number;
  get diagnostics v_extra_written = row_count;

  -- ---- taxonomy, variant groups, set snapshots ----
  perform derive_product_taxonomy();
  v_variant_groups := wf0_derive_variant_groups();

  -- What this file just wrote to a component (features, fabric, size, copy) is not in its sets' snapshots yet (sql/88).
  perform wf0_refresh_bundle_components(array(
    select distinct pr.parent_product_id
    from product_relations pr
    join product_info_master c on c.id = pr.child_product_id
    join tmp_import_rows t on t.model_number = c.model_number
    where pr.relation_type = 'COMPONENT'));

  return jsonb_build_object(
    'rows_in_file',          v_total_rows,
    'products_written',      v_pim_written,
    'upc_written',           v_upc_written,
    'upc_skipped',           v_upc_skipped,
    'attributes_written',    v_attr_written,
    'products_with_extra_dims', v_extra_written,
    'variant_groups',        v_variant_groups
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.erp_write_relations(p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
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


CREATE OR REPLACE FUNCTION public.erp_apply_catalog(p_limit integer DEFAULT 250)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_models    text[];
  v_ids       uuid[];
  v_res       jsonb;
  v_assembly  int := 0;
  v_remaining int;
begin
  select array_agg(m) into v_models
  from (select distinct model_number as m from erp_catalog_raw
         where applied_hash is distinct from apply_hash order by 1 limit greatest(p_limit, 1)) x;

  if v_models is not null then
    select array_agg(id) into v_ids from erp_catalog_raw where model_number = any (v_models);
    v_res := erp_write_products(erp_catalog_payload(v_ids));
    update erp_catalog_raw set applied_hash = apply_hash where id = any (v_ids);
  end if;

  -- Assembly: the ERP's Need Assembled flag is the answer. Set for every ERP model on each call, because
  -- wf0_import_website_export re-reads Features for all products and could otherwise flip an earlier chunk back.
  insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method, source_field, source_raw_value, review_status)
  select p.id, cf.id, lower(n.v) = 'true', 'DIRECT', 'ERP: Need Assembled', n.v, 'AUTO_APPROVED'
  from (select distinct on (model_number) model_number, raw->>'Need Assembled' as v
          from erp_catalog_raw
         where lower(raw->>'Need Assembled') in ('true', 'false')
         order by model_number, (row_kind = 'SINGLE') desc, last_changed_at desc) n
  join product_info_master p on p.model_number = n.model_number
  join canonical_fields cf on cf.field_code = 'assembly_required'
  on conflict (product_id, canonical_field_id) do update set
    value_boolean = excluded.value_boolean, source_method = 'DIRECT', source_field = excluded.source_field,
    source_raw_value = excluded.source_raw_value, review_status = 'AUTO_APPROVED', updated_at = now()
  where product_attributes.value_boolean is distinct from excluded.value_boolean
     or product_attributes.source_method is distinct from 'DIRECT';
  get diagnostics v_assembly = row_count;

  select count(distinct model_number) into v_remaining from erp_catalog_raw where applied_hash is distinct from apply_hash;

  return jsonb_build_object(
    'models_applied', coalesce(cardinality(v_models), 0),
    'remaining',      v_remaining,
    'assembly_rows_changed', v_assembly,
    'writer',         coalesce(v_res, '{}'::jsonb)
  );
end;
$function$;


CREATE OR REPLACE FUNCTION public.erp_apply_relations(p_limit integer DEFAULT 60)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_masters text[];
  v_rows    jsonb;
  v_deleted int := 0;
  v_res     jsonb := '{}'::jsonb;
  v_remaining int;
begin
  select array_agg(m) into v_masters
  from (select distinct master_model as m from erp_catalog_raw
         where master_model <> '' and rel_applied_hash is distinct from apply_hash order by 1 limit greatest(p_limit, 1)) x;

  if v_masters is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
             'master', r.master_model, 'single', r.single_model, 'qty', coalesce(nullif(r.raw->>'QTY', ''), '1'))), '[]'::jsonb)
      into v_rows
    from erp_catalog_raw r
    where r.master_model = any (v_masters) and r.single_model <> '';

    -- same trailing-"*" name matching as wf0_import_bundle
    with want as (
      select pp.id as parent_id, cp.id as child_id
      from erp_catalog_raw r
      join product_info_master pp on pp.model_number = r.master_model
      join lateral (
        select p.id from product_info_master p
        where p.model_number in (r.single_model, r.single_model || '*',
                                 case when r.single_model like '%*' then left(r.single_model, length(r.single_model) - 1) end)
        order by case when p.model_number = r.single_model then 0 when p.model_number = r.single_model || '*' then 1 else 2 end
        limit 1
      ) cp on true
      where r.master_model = any (v_masters) and r.single_model <> ''
    ), parents as (select distinct parent_id from want)
    delete from product_relations pr
    using parents
    where pr.parent_product_id = parents.parent_id
      and pr.relation_type = 'COMPONENT'
      and not exists (select 1 from want w where w.parent_id = pr.parent_product_id and w.child_id = pr.child_product_id);
    get diagnostics v_deleted = row_count;

    if jsonb_array_length(v_rows) > 0 then
      v_res := erp_write_relations(v_rows);
    end if;

    update erp_catalog_raw set rel_applied_hash = apply_hash where master_model = any (v_masters);
  end if;

  select count(distinct master_model) into v_remaining
  from erp_catalog_raw where master_model <> '' and rel_applied_hash is distinct from apply_hash;

  return jsonb_build_object(
    'masters_applied',    coalesce(cardinality(v_masters), 0),
    'remaining',          v_remaining,
    'relations_removed',  v_deleted,
    'writer',             v_res
  );
end;
$function$;

revoke execute on function erp_write_products(jsonb), erp_write_relations(jsonb) from public, anon, authenticated;
grant execute on function erp_write_products(jsonb), erp_write_relations(jsonb) to service_role;
