-- =============================================================
-- 40_multi_upc_support.sql · A model can carry more than one UPC
--
-- model_number is the real unique key. UPC never was one - a single model
-- can legitimately have several: a multi-carton bundle ships with one
-- barcode per carton, and the Website Export encodes that as a semicolon-
-- separated cell ("194840250517;194840250524;194840250531").
--
-- Both the original PowerShell script and the port here treated any cell
-- containing ';' as unparseable and skipped the whole row. That was silent
-- and large: 2055 of 4938 rows in the real file - 42% - have a multi-value
-- UPC cell. None of those barcodes ever reached product_identifiers.
--
-- Fixing the import alone isn't enough: uk_pident_scope was
-- (product_id, marketplace_id, identifier_type) unique, which physically
-- cannot hold more than one UPC per product per marketplace. That constraint
-- has to change first, or every one of these inserts would just collide with
-- itself on the second value.
--
-- Only UPC/EAN/GTIN (barcodes) get the multi-value treatment. ASIN / SKU /
-- MPN / LISTING_ID stay single-per-product-per-marketplace - a product
-- legitimately has exactly one ASIN on Amazon, and silently allowing a
-- second row there would hide a real data problem instead of catching one.
-- =============================================================

drop index if exists uk_pident_scope;

create unique index uk_pident_scope_single on product_identifiers
  (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type)
  where identifier_type not in ('UPC', 'EAN', 'GTIN');

create unique index uk_pident_scope_multi on product_identifiers
  (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type, identifier_value)
  where identifier_type in ('UPC', 'EAN', 'GTIN');

comment on index uk_pident_scope_multi is
  'Barcodes only: a product can carry several (one per carton in a multi-piece set). Prevents an exact duplicate row, not a second value.';
comment on index uk_pident_scope_single is
  'Everything except barcodes: one value per product per marketplace per identifier type, same as before.';


-- -------------------------------------------------------------
-- wf0_import_website_export: split the UPC cell on ';' instead of skipping
-- it. Each value is checked against the others independently - two models
-- sharing one specific code are still excluded on that code (the schema's
-- uk_pident_barcode enforces one product per barcode, so guessing which
-- model is "right" isn't this function's call to make), but a model's other,
-- non-conflicting codes still get written.
-- -------------------------------------------------------------
create or replace function wf0_import_website_export(
  p_rows      jsonb,
  p_file_name text default null,
  p_file_hash text default null
) returns jsonb
language plpgsql
as $$
declare
  v_source_file_id uuid;
  v_pim_written     int := 0;
  v_upc_written     int := 0;
  v_upc_skipped     int := 0;
  v_attr_written    int := 0;
  v_extra_written   int := 0;
  v_total_rows      int;
begin
  v_total_rows := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total_rows = 0 then
    raise exception 'No rows to import.';
  end if;

  if p_file_hash is not null then
    insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
    values ('WEBSITE_EXPORT', coalesce(p_file_name, 'upload.xlsx'), p_file_hash, 'KNOWN', 'WEBSITE_EXPORT_CATALOG', 'PARSED', now())
    on conflict (file_hash) do update set status = 'PARSED'
    returning id into v_source_file_id;
  end if;

  create temporary table tmp_import_rows on commit drop as
  select distinct on (model_number) *
  from (
    select
      r.elem->>'model'               as model_number,
      r.elem->>'description'          as description,
      r.elem->>'long_description'     as long_description,
      r.elem->>'categories'           as internal_category_raw,
      r.elem->>'collection'           as collection_name,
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
      nullif(r.elem->>'promo_expire_on', '')::date        as promo_expire_on,
      nullif(r.elem->>'oversea_direct_price', '')::numeric as oversea_direct_price,
      r.elem->>'availability'         as availability_raw,
      r.elem->>'confirmed'            as confirmed_raw,
      r.elem->>'estimated'            as estimated_raw,
      r.elem->>'url'                  as product_url,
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
    unit_price, promo_price, promo_expire_on, oversea_direct_price, availability_raw, confirmed_raw,
    estimated_raw, product_url
  )
  select
    model_number, description, long_description, internal_category_raw, collection_name,
    setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight, pcs_raw, freight_type_raw,
    features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type, country_of_origin,
    unit_price, promo_price, promo_expire_on, oversea_direct_price, availability_raw, confirmed_raw,
    estimated_raw, product_url
  from tmp_import_rows
  on conflict (model_number) do update set
    description            = coalesce(excluded.description, product_info_master.description),
    long_description        = coalesce(excluded.long_description, product_info_master.long_description),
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
    promo_expire_on             = coalesce(excluded.promo_expire_on, product_info_master.promo_expire_on),
    oversea_direct_price        = coalesce(excluded.oversea_direct_price, product_info_master.oversea_direct_price),
    availability_raw            = coalesce(excluded.availability_raw, product_info_master.availability_raw),
    confirmed_raw                = coalesce(excluded.confirmed_raw, product_info_master.confirmed_raw),
    estimated_raw                 = coalesce(excluded.estimated_raw, product_info_master.estimated_raw),
    product_url                    = coalesce(excluded.product_url, product_info_master.product_url),
    data_version                    = product_info_master.data_version + 1,
    updated_at                       = now();
  get diagnostics v_pim_written = row_count;

  -- ---- UPC: split each cell on ';' - a model can have several (one per
  -- carton in a multi-piece set). Each individual value is still checked
  -- against every other value in play: two different models both claiming
  -- the exact same code is excluded on that code alone (uk_pident_barcode
  -- says one product owns a given barcode; this function does not get to
  -- guess which model that should be), while the rest of that model's own
  -- codes are written normally. ----
  create temporary table tmp_upc_candidates on commit drop as
  select t.model_number, btrim(u.upc) as upc
  from tmp_import_rows t
  cross join lateral unnest(string_to_array(t.upc, ';')) as u(upc)
  where t.upc is not null and btrim(u.upc) <> '';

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
  on conflict (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type, identifier_value)
    where identifier_type in ('UPC', 'EAN', 'GTIN')
  do update set updated_at = now();
  get diagnostics v_upc_written = row_count;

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

  -- ---- assembly_required / swivel: re-derived for every product whose
  -- Features text currently mentions them, not just this batch, mirroring
  -- the script's own unrestricted scan (cheap, idempotent). ----
  insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method)
  select p.id, cf.id, true, 'PARSER'
  from product_info_master p
  join canonical_fields cf on cf.field_code = 'assembly_required'
  where exists (select 1 from unnest(p.features) f where f ilike '%assembly required%')
  on conflict (product_id, canonical_field_id) do update set value_boolean = true, updated_at = now();

  insert into product_attributes (product_id, canonical_field_id, value_boolean, source_method)
  select p.id, cf.id, true, 'PARSER'
  from product_info_master p
  join canonical_fields cf on cf.field_code = 'swivel'
  where exists (select 1 from unnest(p.features) f where f ilike '%swivel%')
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

  -- ---- Category alignment + re-split, same as the script's own final step ----
  update product_info_master p
  set internal_category_code = cw.internal_category_code
  from category_crosswalk cw
  where cw.alias_source = 'WEBSITE_CATEGORY'
    and cw.alias_value = p.internal_category_raw
    and p.internal_category_code is null;

  perform derive_product_taxonomy();

  return jsonb_build_object(
    'source_file_id',        v_source_file_id,
    'rows_in_file',          v_total_rows,
    'products_written',      v_pim_written,
    'upc_written',           v_upc_written,
    'upc_skipped',           v_upc_skipped,
    'attributes_written',    v_attr_written,
    'products_with_extra_dims', v_extra_written
  );
end;
$$;

revoke all on function wf0_import_website_export(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_website_export(jsonb, text, text) to service_role;
