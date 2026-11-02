-- sql/128: the website catalog upload and the content imports no longer depend on the order they are run in.
--
-- Before, three things depended on the order (catalog - import - catalog is a normal sequence):
--   1) both write product_info_master.long_description (the catalog from its Long Description column, the import as the New
--      Arrival "Product Marketing Copy"); the later catalog upload put the ERP text back over the imported copy.
--      Now product_info_master.long_description_imported is set when an import writes the copy (backfilled below for the copy
--      already imported), and the catalog upload keeps such a long_description as it is. A model the import never wrote the copy
--      for still takes the catalog's text, as before.
--   2) the catalog upload changed a component's features / fabric / size / description without refreshing the snapshot its sets
--      hold (bundle_components); the upload now rebuilds the snapshot of every set that contains a model of the file.
--   3) (already handled by sql/126) applying an import rebuilds the snapshot of the sets it touches.
-- Not covered: an import file applied BEFORE the model is in the catalog skips that model (models_not_found); the catalog has to
-- have it first.
-- Same functions as sql/74's wf0_import_website_export and sql/126's ci_apply plus those parts.

alter table product_info_master add column if not exists long_description_imported boolean not null default false;
comment on column product_info_master.long_description_imported is
  'True once a content import wrote this model''s long_description (Product Marketing Copy). The website catalog upload then no longer replaces it.';
comment on column product_info_master.long_description is
  'Also the New Arrival "Product Marketing Copy" (column J). Written by the website catalog upload and the content import; once an import has written it (long_description_imported) the catalog upload leaves it alone, a later import replaces it (content_import_changes logs what an import replaced).';

update product_info_master p set long_description_imported = true
 where not p.long_description_imported
   and p.model_number in (select c.model_number from content_import_changes c
                          join content_import_batches b on b.id = c.batch_id
                          where c.field = 'long_description' and b.status = 'APPLIED');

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
  v_variant_groups   jsonb;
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
    promo_expire_on             = coalesce(excluded.promo_expire_on, product_info_master.promo_expire_on),
    oversea_direct_price        = coalesce(excluded.oversea_direct_price, product_info_master.oversea_direct_price),
    availability_raw            = coalesce(excluded.availability_raw, product_info_master.availability_raw),
    confirmed_raw                = coalesce(excluded.confirmed_raw, product_info_master.confirmed_raw),
    estimated_raw                 = coalesce(excluded.estimated_raw, product_info_master.estimated_raw),
    product_url                    = coalesce(excluded.product_url, product_info_master.product_url),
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
  v_variant_groups := wf0_derive_variant_groups();

  -- What this file just wrote to a component (features, fabric, size, copy) is not in its sets' snapshots yet (sql/88).
  perform wf0_refresh_bundle_components(array(
    select distinct pr.parent_product_id
    from product_relations pr
    join product_info_master c on c.id = pr.child_product_id
    join tmp_import_rows t on t.model_number = c.model_number
    where pr.relation_type = 'COMPONENT'));

  return jsonb_build_object(
    'source_file_id',        v_source_file_id,
    'rows_in_file',          v_total_rows,
    'products_written',      v_pim_written,
    'upc_written',           v_upc_written,
    'upc_skipped',           v_upc_skipped,
    'attributes_written',    v_attr_written,
    'products_with_extra_dims', v_extra_written,
    'variant_groups',        v_variant_groups
  );
end;
$$;

create or replace function ci_apply(p_batch_id uuid, p_mark_approved boolean, p_by text) returns jsonb
language plpgsql as $$
declare
  b content_import_batches%rowtype;
  n_ld int := 0; n_sf int := 0; n_cc int := 0; n_attr int := 0; n_fields int := 0; n_opts int := 0; n_missing int := 0;
begin
  select * into b from content_import_batches where id = p_batch_id for update;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;
  if b.status <> 'STAGED' then raise exception 'batch is already %', b.status; end if;
  if not b.approved and not coalesce(p_mark_approved, false) then
    raise exception 'DRAFT: this file is marked as a draft - it can only be applied after it is marked approved';
  end if;

  if b.kind = 'NEW_ARRIVAL' then
    drop table if exists _ci_items;
    create temp table _ci_items on commit drop as
      select p.id as pid, x.model, nullif(btrim(x.copy), '') as copy, ci_text_array(x.features) as feats,
             p.long_description as old_ld, p.selling_features as old_sf
      from jsonb_to_recordset(b.payload -> 'items') as x(model text, copy text, features jsonb)
      join product_info_master p on p.model_number = x.model;
    select count(*) into n_missing from jsonb_to_recordset(b.payload -> 'items') as x(model text)
      where not exists (select 1 from product_info_master p where p.model_number = x.model);

    -- long_description: written unless it is the same text apart from whitespace.
    insert into content_import_changes (batch_id, model_number, field, old_value, new_value)
      select b.id, model, 'long_description', to_jsonb(old_ld), to_jsonb(copy)
      from _ci_items where copy is not null and ci_norm(old_ld) <> ci_norm(copy);
    update product_info_master p set long_description = i.copy
      from _ci_items i
     where p.id = i.pid and i.copy is not null and ci_norm(p.long_description) <> ci_norm(i.copy);
    get diagnostics n_ld = row_count;
    -- From here on the website catalog upload leaves this model's long_description alone (sql/128).
    update product_info_master p set long_description_imported = true
      from _ci_items i
     where p.id = i.pid and i.copy is not null and not p.long_description_imported;

    insert into content_import_changes (batch_id, model_number, field, old_value, new_value)
      select b.id, model, 'selling_features', to_jsonb(old_sf), to_jsonb(feats)
      from _ci_items where cardinality(feats) > 0 and old_sf is distinct from feats;
    update product_info_master p set selling_features = i.feats
      from _ci_items i
     where p.id = i.pid and cardinality(i.feats) > 0 and p.selling_features is distinct from i.feats;
    get diagnostics n_sf = row_count;

    -- Style#1-3 / Color#1-3 (the file is newer than what is stored): a model with any Style cell filled gets that Style
    -- as a whole in place of the stored one, the same for Color; a model with none of them is left alone.
    -- Stored like a New Template's attributes (filter_style / filter_color: value_text joined with ", ", value_json per slot).
    insert into canonical_fields (field_code, display_name, description, data_type, storage_type)
      select v.code, 'Filter · ' || v.label,
             'Website filter attribute from the New Template (' || v.label || '). Several slots are stored in order, joined with ", " in the text value.',
             'TEXT', 'ATTRIBUTE'
      from (values ('filter_style', 'Style'), ('filter_color', 'Color')) as v(code, label)
    on conflict (field_code) do nothing;

    drop table if exists _ci_na;
    create temp table _ci_na on commit drop as
      select p.id as pid, x.model, a.attr, cf.id as fid, array_to_string(a.vals, ', ') as vt,
             (select jsonb_agg(jsonb_build_object('slot', a.attr || '_' || t.i, 'value', t.v) order by t.i)
                from unnest(a.vals) with ordinality as t(v, i)) as vj
      from jsonb_to_recordset(b.payload -> 'attrs') as x(model text, style jsonb, color jsonb)
      join product_info_master p on p.model_number = x.model
      cross join lateral (values ('Style', ci_text_array(x.style)), ('Color', ci_text_array(x.color))) as a(attr, vals)
      join canonical_fields cf on cf.field_code = ci_attr_code(a.attr)
      where cardinality(a.vals) > 0;

    insert into content_import_changes (batch_id, model_number, field, old_value, new_value)
      select b.id, n.model, ci_attr_code(n.attr), to_jsonb(pa.value_text), to_jsonb(n.vt)
      from _ci_na n
      left join product_attributes pa on pa.product_id = n.pid and pa.canonical_field_id = n.fid
      where pa.value_text is distinct from n.vt;

    insert into product_attributes (product_id, canonical_field_id, value_text, value_number, value_json,
                                    source_method, source_field, source_raw_value, review_status)
      select n.pid, n.fid, n.vt, null, n.vj, 'DIRECT', 'new arrival: ' || n.attr, n.vt, 'APPROVED'
      from _ci_na n
    on conflict (product_id, canonical_field_id) do update
      set value_text = excluded.value_text, value_number = excluded.value_number, value_json = excluded.value_json,
          source_method = excluded.source_method, source_field = excluded.source_field,
          source_raw_value = excluded.source_raw_value, review_status = excluded.review_status
      where product_attributes.value_text is distinct from excluded.value_text
         or product_attributes.value_json is distinct from excluded.value_json;
    get diagnostics n_attr = row_count;

    -- Collection copy: re-applying a batch replaces its own rows only.
    delete from collection_copy where batch_id = b.id;
    insert into collection_copy (collection_name, copy_text, member_models, anchor_model_number, release_month, batch_id)
      select nullif(btrim(x.collection_name), ''), btrim(x.copy), ci_text_array(x.members), x.anchor, b.release_month, b.id
      from jsonb_to_recordset(b.payload -> 'blocks') as x(collection_name text, copy text, members jsonb, anchor text)
      where btrim(coalesce(x.copy, '')) <> '';
    get diagnostics n_cc = row_count;

  else
    -- Options first (so the picker lists are current), then fields, then values.
    insert into attribute_options (category, attribute, value, sort_order, active, export_value, release_month)
      select x.category, x.attribute, x.value, coalesce(x.sort, 0), true, nullif(x.raw, x.value), b.release_month
      from jsonb_to_recordset(b.payload -> 'options') as x(category text, attribute text, value text, raw text, sort int)
    on conflict (category, attribute, value) do update
      set sort_order = excluded.sort_order, active = true, export_value = excluded.export_value,
          release_month = excluded.release_month, updated_at = now();
    get diagnostics n_opts = row_count;
    update attribute_options e set active = false, updated_at = now()
     where e.active
       and exists (select 1 from jsonb_to_recordset(b.payload -> 'options') as o(category text, attribute text) where o.category = e.category and o.attribute = e.attribute)
       and not exists (select 1 from jsonb_to_recordset(b.payload -> 'options') as o(category text, attribute text, value text)
                        where o.category = e.category and o.attribute = e.attribute and o.value = e.value);

    drop table if exists _ci_vals, _ci_agg;
    create temp table _ci_vals on commit drop as
      select r.model, r.sheet, r.category, x.attr, x.slot, x.value, x.ord
      from jsonb_to_recordset(b.payload -> 'rows') as r(model text, sheet text, category text, "values" jsonb),
           jsonb_to_recordset(r."values") as x(attr text, slot text, value text, ord int);

    insert into canonical_fields (field_code, display_name, description, data_type, storage_type)
      select distinct ci_attr_code(attr), 'Filter · ' || attr,
             'Website filter attribute from the New Template (' || attr || '). Several slots are stored in order, joined with ", " in the text value.',
             'TEXT', 'ATTRIBUTE'
      from _ci_vals
    on conflict (field_code) do nothing;
    get diagnostics n_fields = row_count;

    create temp table _ci_agg on commit drop as
      select p.id as pid, v.model, v.attr, cf.id as fid,
             string_agg(v.value, ', ' order by v.ord) as vt,
             jsonb_agg(jsonb_build_object('slot', v.slot, 'value', v.value) order by v.ord) as vj,
             max(v.sheet) as sheet, count(*) as slots
      from _ci_vals v
      join product_info_master p on p.model_number = v.model
      join canonical_fields cf on cf.field_code = ci_attr_code(v.attr)
      group by p.id, v.model, v.attr, cf.id;
    select count(distinct model) into n_missing from _ci_vals v
      where not exists (select 1 from product_info_master p where p.model_number = v.model);

    insert into content_import_changes (batch_id, model_number, field, old_value, new_value)
      select b.id, a.model, ci_attr_code(a.attr), to_jsonb(pa.value_text), to_jsonb(a.vt)
      from _ci_agg a
      left join product_attributes pa on pa.product_id = a.pid and pa.canonical_field_id = a.fid
      where pa.value_text is distinct from a.vt;

    insert into product_attributes (product_id, canonical_field_id, value_text, value_number, value_json,
                                    source_method, source_field, source_raw_value, review_status)
      select a.pid, a.fid, a.vt,
             case when a.slots = 1 and a.vt ~ '^-?[0-9]+(\.[0-9]+)?$' then a.vt::numeric end,
             a.vj, 'DIRECT', 'new template: ' || a.sheet || ' / ' || a.attr, a.vt, 'APPROVED'
      from _ci_agg a
    on conflict (product_id, canonical_field_id) do update
      set value_text = excluded.value_text, value_number = excluded.value_number, value_json = excluded.value_json,
          source_method = excluded.source_method, source_field = excluded.source_field,
          source_raw_value = excluded.source_raw_value, review_status = excluded.review_status
      where product_attributes.value_text is distinct from excluded.value_text
         or product_attributes.value_json is distinct from excluded.value_json;
    get diagnostics n_attr = row_count;
  end if;

  -- A set keeps a snapshot of its components (product_info_master.bundle_components: their copy, features and attributes, filter_style /
  -- filter_color included). What this file just wrote to a component is not in its sets' snapshots yet, so the sets of every model
  -- in the file get their snapshot rebuilt.
  perform wf0_refresh_bundle_components(array(
    select distinct pr.parent_product_id
    from product_relations pr
    join product_info_master c on c.id = pr.child_product_id
    where pr.relation_type = 'COMPONENT'
      and c.model_number in (
        select x ->> 'model' from jsonb_array_elements(coalesce(b.payload -> 'items', '[]'::jsonb)) x
        union select x ->> 'model' from jsonb_array_elements(coalesce(b.payload -> 'attrs', '[]'::jsonb)) x
        union select x ->> 'model' from jsonb_array_elements(coalesce(b.payload -> 'rows', '[]'::jsonb)) x)));

  update content_import_batches
     set status = 'APPLIED', approved = true, applied_by = p_by, applied_at = now(),
         summary = jsonb_build_object('long_description_written', n_ld, 'selling_features_written', n_sf,
                                      'collection_copies_written', n_cc, 'attributes_written', n_attr,
                                      'fields_created', n_fields, 'options_written', n_opts,
                                      'models_not_found', n_missing)
   where id = b.id;
  return (select summary from content_import_batches where id = b.id);
end;
$$;

revoke all on function wf0_import_website_export(jsonb, text, text), ci_apply(uuid, boolean, text) from public, anon, authenticated;
grant execute on function wf0_import_website_export(jsonb, text, text), ci_apply(uuid, boolean, text) to service_role;
