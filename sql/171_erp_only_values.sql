-- =============================================================
-- 171_erp_only_values.sql · Product values come only from the ERP (photos stay in R2)
--
-- 1. _bak_pim_before_erp_only: a copy of product_info_master as it was before this clean-up (rollback snapshot).
-- 2. erp_clear_non_erp(): empties a product field when no ERP row of that model has a value for the column that feeds it
--    (erp_field_map). A set's fields that set_rollup_fields fills from its components are left alone (they derive from ERP
--    rows), and so is a long_description marked long_description_imported. It also empties the columns no ERP column feeds
--    that still hold values on a few old rows. Run once here; safe to run again.
-- 3. erp_write_products: the ERP cell is the value. It used to keep the old value when the ERP cell was empty
--    (NEVER_OVERWRITE_WITH_NULL of the old website export), which is how old data survived the switch. A set's empty
--    fields are refilled from its components right after (set_rollup_apply).
-- =============================================================

create table if not exists _bak_pim_before_erp_only as select * from product_info_master;
revoke all on _bak_pim_before_erp_only from public, anon, authenticated;

create or replace function erp_clear_non_erp() returns jsonb
language plpgsql
as $$
declare
  v_res jsonb;
begin
  create temporary table tmp_erp_has on commit drop as
  select r.model_number,
         bool_or(nullif(r.raw ->> 'Description', '') is not null)               as description,
         bool_or(nullif(r.raw ->> 'Product Romance', '') is not null)           as long_description,
         bool_or(nullif(r.raw ->> 'Collection Name', '') is not null)           as collection_name,
         bool_or(nullif(r.raw ->> 'Setup Size', '') is not null)                as setup_size_raw,
         bool_or(nullif(r.raw ->> 'OVERALL CARTON DIMENSION', '') is not null)  as carton_dimension_raw,
         bool_or(nullif(r.raw ->> 'CBF', '') is not null)                       as cbf,
         bool_or(nullif(r.raw ->> 'Gross Weight', '') is not null)              as gross_weight,
         bool_or(nullif(r.raw ->> 'Net Weight', '') is not null)                as net_weight,
         bool_or(nullif(r.raw ->> 'PCS', '') is not null)                       as pcs_raw,
         bool_or(nullif(r.raw ->> 'Freight Type', '') is not null)              as freight_type_raw,
         bool_or(nullif(r.raw ->> 'Fabric Color', '') is not null)              as fabric_color,
         bool_or(nullif(r.raw ->> 'Fabric Content', '') is not null)            as fabric_content,
         bool_or(nullif(r.raw ->> 'Fabric Cleaning Code', '') is not null)      as fabric_cleaning_code,
         bool_or(nullif(r.raw ->> 'Fabric Type', '') is not null)               as fabric_type,
         bool_or(nullif(r.raw ->> 'Country_Of_Origin', '') is not null)         as country_of_origin,
         bool_or(nullif(r.raw ->> 'Categories', '') is not null)                as internal_category_raw,
         bool_or(nullif(r.raw ->> 'Unit Price', '') is not null)                as unit_price,
         bool_or(nullif(r.raw ->> 'Promotional Price', '') is not null)         as promo_price,
         bool_or(exists (select 1 from jsonb_each_text(r.raw) e
                          where e.key like 'Bullet Point %' and nullif(btrim(e.value), '') is not null)) as features
    from erp_catalog_raw r
   where r.model_number is not null
   group by r.model_number;

  create temporary table tmp_is_set on commit drop as
  select distinct parent_product_id as id from product_relations where relation_type = 'COMPONENT';

  with u as (
    update product_info_master p set
      description          = case when not coalesce(h.description, false)          then null else p.description end,
      long_description     = case when not coalesce(h.long_description, false) and not p.long_description_imported
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'long_description'))
                                  then null else p.long_description end,
      collection_name      = case when not coalesce(h.collection_name, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'collection_name'))
                                  then null else p.collection_name end,
      setup_size_raw       = case when not coalesce(h.setup_size_raw, false)       then null else p.setup_size_raw end,
      carton_dimension_raw = case when not coalesce(h.carton_dimension_raw, false) then null else p.carton_dimension_raw end,
      cbf                  = case when not coalesce(h.cbf, false)                  then null else p.cbf end,
      gross_weight         = case when not coalesce(h.gross_weight, false)         then null else p.gross_weight end,
      net_weight           = case when not coalesce(h.net_weight, false)           then null else p.net_weight end,
      pcs_raw              = case when not coalesce(h.pcs_raw, false)              then null else p.pcs_raw end,
      freight_type_raw     = case when not coalesce(h.freight_type_raw, false)     then null else p.freight_type_raw end,
      fabric_color         = case when not coalesce(h.fabric_color, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_color'))
                                  then null else p.fabric_color end,
      fabric_content       = case when not coalesce(h.fabric_content, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_content'))
                                  then null else p.fabric_content end,
      fabric_cleaning_code = case when not coalesce(h.fabric_cleaning_code, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_cleaning_code'))
                                  then null else p.fabric_cleaning_code end,
      fabric_type          = case when not coalesce(h.fabric_type, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_type'))
                                  then null else p.fabric_type end,
      country_of_origin    = case when not coalesce(h.country_of_origin, false)
                                  and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'country_of_origin'))
                                  then null else p.country_of_origin end,
      internal_category_raw = case when not coalesce(h.internal_category_raw, false) then null else p.internal_category_raw end,
      unit_price           = case when not coalesce(h.unit_price, false)           then null else p.unit_price end,
      promo_price          = case when not coalesce(h.promo_price, false)          then null else p.promo_price end,
      features             = case when not coalesce(h.features, false)             then '{}' else p.features end,
      -- no ERP column feeds these; a few old rows still hold values
      homelegance_item_no  = null, port_of_origin = null, product_type = null, case_pack = null, product_packing = null,
      packing_material = null, packing_standard = null, carton_burst_strength = null, internal_only_info = '{}'::jsonb,
      updated_at = now()
    from product_info_master p0
    left join tmp_erp_has h on h.model_number = p0.model_number
    left join tmp_is_set s on s.id = p0.id
    where p.id = p0.id
      and (   (not coalesce(h.description, false) and p.description is not null)
           or (not coalesce(h.long_description, false) and p.long_description is not null and not p.long_description_imported
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'long_description')))
           or (not coalesce(h.collection_name, false) and p.collection_name is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'collection_name')))
           or (not coalesce(h.setup_size_raw, false) and p.setup_size_raw is not null)
           or (not coalesce(h.carton_dimension_raw, false) and p.carton_dimension_raw is not null)
           or (not coalesce(h.cbf, false) and p.cbf is not null)
           or (not coalesce(h.gross_weight, false) and p.gross_weight is not null)
           or (not coalesce(h.net_weight, false) and p.net_weight is not null)
           or (not coalesce(h.pcs_raw, false) and p.pcs_raw is not null)
           or (not coalesce(h.freight_type_raw, false) and p.freight_type_raw is not null)
           or (not coalesce(h.fabric_color, false) and p.fabric_color is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_color')))
           or (not coalesce(h.fabric_content, false) and p.fabric_content is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_content')))
           or (not coalesce(h.fabric_cleaning_code, false) and p.fabric_cleaning_code is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_cleaning_code')))
           or (not coalesce(h.fabric_type, false) and p.fabric_type is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'fabric_type')))
           or (not coalesce(h.country_of_origin, false) and p.country_of_origin is not null
               and not (s.id is not null and exists (select 1 from set_rollup_fields f where f.active and f.field = 'country_of_origin')))
           or (not coalesce(h.internal_category_raw, false) and p.internal_category_raw is not null)
           or (not coalesce(h.unit_price, false) and p.unit_price is not null)
           or (not coalesce(h.promo_price, false) and p.promo_price is not null)
           or (not coalesce(h.features, false) and coalesce(array_length(p.features, 1), 0) > 0)
           or p.homelegance_item_no is not null or p.port_of_origin is not null or p.product_type is not null or p.case_pack is not null
           or p.product_packing is not null or p.packing_material is not null or p.packing_standard is not null
           or p.carton_burst_strength is not null or p.internal_only_info <> '{}'::jsonb)
    returning 1
  )
  select jsonb_build_object('products_changed', count(*)) into v_res from u;
  return v_res;
end;
$$;

revoke execute on function erp_clear_non_erp() from public, anon, authenticated;
grant execute on function erp_clear_non_erp() to service_role;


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
      coalesce(r.elem->'upcs', '[]'::jsonb) as upcs,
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
    description            = excluded.description,
    long_description        = case when product_info_master.long_description_imported then product_info_master.long_description
                                   else excluded.long_description end,
    internal_category_raw   = excluded.internal_category_raw,
    collection_name          = excluded.collection_name,
    setup_size_raw           = excluded.setup_size_raw,
    carton_dimension_raw     = excluded.carton_dimension_raw,
    cbf                      = excluded.cbf,
    gross_weight             = excluded.gross_weight,
    net_weight               = excluded.net_weight,
    pcs_raw                  = excluded.pcs_raw,
    freight_type_raw         = excluded.freight_type_raw,
    features                 = excluded.features,
    fabric_color             = excluded.fabric_color,
    fabric_content           = excluded.fabric_content,
    fabric_cleaning_code     = excluded.fabric_cleaning_code,
    fabric_type              = excluded.fabric_type,
    country_of_origin        = excluded.country_of_origin,
    unit_price                = excluded.unit_price,
    promo_price                = excluded.promo_price,
    data_version                    = product_info_master.data_version + 1,
    updated_at                       = now();
  get diagnostics v_pim_written = row_count;

  -- a set's empty fields that its components agree on come back (they are derived from ERP rows too)
  perform set_rollup_apply((select array_agg(p.id) from product_info_master p join tmp_import_rows t on t.model_number = p.model_number));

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

  -- every ERP barcode with its type, replaced as a whole for the products of this batch
  delete from product_upc_codes
   where product_id in (select p.id from tmp_import_rows t join product_info_master p on p.model_number = t.model_number);
  insert into product_upc_codes (product_id, code_type, upc)
  select distinct p.id, u.elem->>'type', u.elem->>'upc'
  from tmp_import_rows t
  join product_info_master p on p.model_number = t.model_number
  cross join lateral jsonb_array_elements(t.upcs) as u(elem)
  where nullif(u.elem->>'upc', '') is not null and nullif(u.elem->>'type', '') is not null;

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
