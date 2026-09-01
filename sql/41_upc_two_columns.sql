-- =============================================================
-- 41_upc_two_columns.sql · Two columns instead of a shared-ownership table
--
-- 40_multi_upc_support.sql let one product own several product_identifiers
-- rows, but a global barcode-uniqueness rule still sat underneath it
-- (uk_pident_barcode - one UPC belongs to one product, a real platform
-- requirement for single-item marketplace submissions). Running the real
-- file against it surfaced the actual shape of the data: two different
-- composite SKUs (California King vs Eastern King of the same bed) can
-- legitimately share a carton, because the footboard-storage box is the
-- identical physical part in both. Forcing one owner onto a shared carton
-- code isn't a data problem to solve - there often isn't a correct answer.
-- 2211 of 4119 distinct codes (54%) hit exactly this.
--
-- The fix is to stop claiming a single owner at all. model_number is the
-- real key; a code that only ever appears alone goes in the new `upc`
-- column, still a normal single value. A cell listing several codes (a
-- multi-carton set) goes in `master_upc`, a plain array with no uniqueness
-- rule - two products can list the same carton code in their array and
-- that's simply true, not a conflict to arbitrate.
--
-- product_identifiers keeps its original single-value-per-scope shape and
-- goes back to being what it always was: real per-marketplace identifiers
-- (Wayfair/Amazon/Overstock/etc SKUs from the ERP by-master file), not a
-- dumping ground for the website's own barcode data.
-- =============================================================

alter table product_info_master
  add column if not exists upc        text,
  add column if not exists master_upc text[];

comment on column product_info_master.upc is
  'This product''s own barcode, when the Website Export listed exactly one. Null if it ships as a multi-carton set - see master_upc.';
comment on column product_info_master.master_upc is
  'Every carton barcode for a multi-piece set, in file order. No uniqueness across products: two composite SKUs can legitimately share a physical carton (e.g. two sizes of the same bed sharing a footboard-storage box), and this column does not try to arbitrate that.';

-- -------------------------------------------------------------
-- Backfill from what 39/40 already wrote into product_identifiers
-- (marketplace_id null = the website's own UPC, not a channel submission).
-- -------------------------------------------------------------
with website_upc as (
  select product_id, array_agg(identifier_value order by identifier_value) as codes
  from product_identifiers
  where identifier_type = 'UPC' and marketplace_id is null and active
  group by product_id
)
update product_info_master p
set upc        = case when array_length(w.codes, 1) = 1 then w.codes[1] else null end,
    master_upc = case when array_length(w.codes, 1) > 1  then w.codes    else null end
from website_upc w
where w.product_id = p.id;

-- That data now lives on product_info_master; remove it from
-- product_identifiers so there is exactly one place it's read from, not two
-- that can drift apart.
delete from product_identifiers
where identifier_type = 'UPC' and marketplace_id is null;

-- Back to the original shape: product_identifiers only holds real
-- per-marketplace identifiers now, which are single-valued in every case
-- seen so far (Wayfair/Amazon/Overstock/etc each register one code).
drop index if exists uk_pident_scope_single;
drop index if exists uk_pident_scope_multi;

create unique index uk_pident_scope on product_identifiers
  (product_id, coalesce(marketplace_id, '00000000-0000-0000-0000-000000000000'::uuid), identifier_type);


-- -------------------------------------------------------------
-- wf0_import_website_export: no more cross-model conflict arbitration.
-- A row's UPC cell is either one value (-> upc) or several (-> master_upc).
-- NEVER_OVERWRITE_WITH_NULL still applies to both, same as every other
-- column: a blank cell in a re-export never erases what's already there.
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
  v_master_upc_written int := 0;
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

  -- ---- Split each row's UPC cell once, as a set-based pass rather than a
  -- per-row correlated subquery (the first version of this migration did
  -- that and timed out on the real 4938-row file - cheap per row, expensive
  -- as N separate subquery evaluations). Same grouped-aggregate shape the
  -- Additional Dimension parsing already uses below. ----
  create temporary table tmp_upc_codes on commit drop as
  select t.model_number,
         array_agg(v) as codes
  from tmp_import_rows t
  cross join lateral unnest(string_to_array(t.upc, ';')) as raw(v0)
  cross join lateral (select nullif(btrim(raw.v0), '') as v) as clean
  where t.upc is not null and clean.v is not null
  group by t.model_number;

  -- ---- product_info_master, NEVER_OVERWRITE_WITH_NULL ----
  insert into product_info_master (
    model_number, description, long_description, internal_category_raw, collection_name,
    setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight, pcs_raw, freight_type_raw,
    features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type, country_of_origin,
    unit_price, promo_price, promo_expire_on, oversea_direct_price, availability_raw, confirmed_raw,
    estimated_raw, product_url, upc, master_upc
  )
  select
    t.model_number, t.description, t.long_description, t.internal_category_raw, t.collection_name,
    t.setup_size_raw, t.carton_dimension_raw, t.cbf, t.gross_weight, t.net_weight, t.pcs_raw, t.freight_type_raw,
    t.features, t.fabric_color, t.fabric_content, t.fabric_cleaning_code, t.fabric_type, t.country_of_origin,
    t.unit_price, t.promo_price, t.promo_expire_on, t.oversea_direct_price, t.availability_raw, t.confirmed_raw,
    t.estimated_raw, t.product_url,
    case when array_length(c.codes, 1) = 1 then c.codes[1] else null end,
    case when array_length(c.codes, 1) > 1  then c.codes    else null end
  from tmp_import_rows t
  left join tmp_upc_codes c on c.model_number = t.model_number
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
    upc                             = coalesce(excluded.upc, product_info_master.upc),
    master_upc                      = case when array_length(excluded.master_upc, 1) > 0
                                            then excluded.master_upc else product_info_master.master_upc end,
    data_version                    = product_info_master.data_version + 1,
    updated_at                       = now();
  get diagnostics v_pim_written = row_count;

  select count(*) into v_upc_written from tmp_import_rows t
    join product_info_master p on p.model_number = t.model_number
    where p.upc is not null;
  select count(*) into v_master_upc_written from tmp_import_rows t
    join product_info_master p on p.model_number = t.model_number
    where p.master_upc is not null;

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
    'source_file_id',          v_source_file_id,
    'rows_in_file',            v_total_rows,
    'products_written',        v_pim_written,
    'products_with_single_upc', v_upc_written,
    'products_with_master_upc', v_master_upc_written,
    'attributes_written',      v_attr_written,
    'products_with_extra_dims', v_extra_written
  );
end;
$$;

revoke all on function wf0_import_website_export(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_website_export(jsonb, text, text) to service_role;
