-- =============================================================
-- 159_all_erp_upcs.sql · Every barcode the ERP lists is searchable, not only the HMLG one
--
-- The ERP's UPC_Code / UPC Code Type are parallel " / " lists: the product's own barcode (HMLG) and the
-- ones each marketplace uses (WFAIR, AMZLEX, OVSTK, WMDV, HOMDP, CYMAX, CLICK, LEXICON, ...). A set's own line has
-- only the marketplace ones (no HMLG, and no multi-carton master_upc: the ERP has none), so a lookup by UPC could
-- not find a new set, nor a product asked for by its Amazon or Wayfair code.
--
-- product_upc_codes keeps every (type, code) pair of an ERP line, replaced as a whole each time the product is
-- applied. wf_lookup_model_numbers_by_upc and wf_lookup_model_upcs (what dropbox-export reads) search it in
-- addition to upc / master_upc; their old results come first and unchanged.
-- =============================================================

create table product_upc_codes (
  product_id  uuid not null references product_info_master(id) on delete cascade,
  code_type   text not null,
  upc         text not null,
  primary key (product_id, code_type, upc)
);
create index ix_puc_upc on product_upc_codes(upc);

comment on table product_upc_codes is
  'Every barcode of an ERP line with the ERP''s own code type (HMLG, WFAIR, AMZLEX, ...). Written by erp_write_products; replaced per product. Searched by the UPC lookups next to product_info_master.upc / master_upc.';

alter table product_upc_codes enable row level security;
revoke all on product_upc_codes from public, anon, authenticated;
grant all on product_upc_codes to service_role;


CREATE OR REPLACE FUNCTION public.erp_catalog_payload(p_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  with pick as (
    -- the same model can have several lines (standalone, and under each set it belongs to); one carries the product facts
    select distinct on (r.model_number) r.model_number, r.raw
    from erp_catalog_raw r
    where r.id = any (p_ids)
    order by r.model_number, (r.row_kind = 'SINGLE') desc, r.last_changed_at desc
  ), vals as (
    select p.model_number, m.target_key, m.slot,
           coalesce(vm.to_value, p.raw->>m.erp_column) as v
    from pick p
    join erp_field_map m on m.active
    left join erp_value_map vm on vm.erp_column = m.erp_column and vm.from_value = p.raw->>m.erp_column
    where nullif(btrim(coalesce(vm.to_value, p.raw->>m.erp_column)), '') is not null
  )
  select coalesce(jsonb_agg(
      jsonb_build_object('model', p.model_number)
      || coalesce((select jsonb_object_agg(v.target_key, btrim(v.v)) from vals v
                    where v.model_number = p.model_number and v.slot is null), '{}'::jsonb)
      || jsonb_build_object(
           'features', coalesce((select jsonb_agg(btrim(v.v) order by v.slot) from vals v
                                  where v.model_number = p.model_number and v.target_key = 'features'), '[]'::jsonb),
           'additional_dimensions', coalesce((select jsonb_agg(btrim(v.v) order by v.slot) from vals v
                                  where v.model_number = p.model_number and v.target_key = 'additional_dimensions'), '[]'::jsonb))
      || coalesce((
           -- UPC_Code and UPC Code Type are parallel " / " lists; the HMLG entry is the product's own barcode.
           -- The marketplace-specific entries stay in the raw row.
           select jsonb_build_object('upc', btrim(u.val))
           from unnest(string_to_array(p.raw->>'UPC_Code', '/')) with ordinality as u(val, i)
           join unnest(string_to_array(p.raw->>'UPC Code Type', '/')) with ordinality as t(typ, j) on t.j = u.i
           where btrim(t.typ) = 'HMLG' and btrim(u.val) <> ''
           limit 1), '{}'::jsonb)
      || jsonb_build_object('upcs', coalesce((
           -- every (type, code) pair, for product_upc_codes
           select jsonb_agg(distinct jsonb_build_object('type', btrim(t.typ), 'upc', btrim(u.val)))
           from unnest(string_to_array(p.raw->>'UPC_Code', '/')) with ordinality as u(val, i)
           join unnest(string_to_array(p.raw->>'UPC Code Type', '/')) with ordinality as t(typ, j) on t.j = u.i
           where btrim(u.val) <> '' and btrim(t.typ) <> ''), '[]'::jsonb))
    ), '[]'::jsonb)
  from pick p;
$function$;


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


create or replace function wf_lookup_model_numbers_by_upc(p_upcs text[])
returns table (upc text, model_number text)
language sql
stable
as $$
  select u, p.model_number
  from unnest(p_upcs) as u
  left join product_info_master p
    on p.upc = u
    or p.master_upc @> array[u]
    or exists (select 1 from product_upc_codes pc where pc.product_id = p.id and pc.upc = u);
$$;

create or replace function wf_lookup_model_upcs(p_model_numbers text[])
returns table (model_number text, upcs text[])
language sql
stable
as $$
  select p.model_number,
         array(
           select y.code from (
             select a.code, min(a.ord) as ord from (
               select x.code, x.ord
               from unnest(coalesce(p.master_upc, case when p.upc is not null then array[p.upc] end, '{}'::text[])) with ordinality as x(code, ord)
               union all
               select pc.upc, 100000 + row_number() over (order by pc.code_type, pc.upc)
               from product_upc_codes pc where pc.product_id = p.id
             ) a
             group by a.code
           ) y
           order by y.ord) as upcs
  from product_info_master p
  where p.model_number = any(p_model_numbers)
    and (p.upc is not null or p.master_upc is not null
         or exists (select 1 from product_upc_codes pc where pc.product_id = p.id));
$$;
