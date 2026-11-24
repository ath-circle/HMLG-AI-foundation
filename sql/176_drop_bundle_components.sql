-- =============================================================
-- 176_drop_bundle_components.sql · product_info_master.bundle_components is gone
--
-- The per-piece snapshot of a set (its components' copy, features, attributes) is replaced by what the AI reads at call time:
-- set_pieces (sql/175) and the per-component JSON of empty facts (sql/174). The field rules and prompt texts no longer
-- name bundle_components (the Field Prompt Manager draft was merged and published first). The functions that rebuilt
-- the snapshot after an import, a relation change or a set creation no longer do; wf0_refresh_bundle_components is dropped.
-- erp_write_relations no longer returns bundle_components_refresh.
-- =============================================================

CREATE OR REPLACE FUNCTION public.ci_apply(p_batch_id uuid, p_mark_approved boolean, p_by text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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


  update content_import_batches
     set status = 'APPLIED', approved = true, applied_by = p_by, applied_at = now(),
         summary = jsonb_build_object('long_description_written', n_ld, 'selling_features_written', n_sf,
                                      'collection_copies_written', n_cc, 'attributes_written', n_attr,
                                      'fields_created', n_fields, 'options_written', n_opts,
                                      'models_not_found', n_missing)
   where id = b.id;
  return (select summary from content_import_batches where id = b.id);
end;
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

  v_base_linked := link_bundle_base_pieces(v_affected);
  v_labels_changed := apply_bundle_set_labels(v_affected);

  return jsonb_build_object(
    'rows_in_file',      v_total_rows,
    'relations_written', v_written,
    'masters_not_found',  v_missing_master,
    'singles_not_found',  v_missing_single,
    'base_pieces_linked', v_base_linked,
    'set_labels_changed', v_labels_changed
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.link_bundle_base_pieces(p_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  v_ids uuid[];
begin
  with sets as (
    select m.id,
           split_part(m.model_number, '*', 1) || '*' as base_model,
           nullif(substring(m.description from '(?i)(\d+)\s*-?\s*(?:pc|piece)'), '')::int as declared,
           (select coalesce(sum(r.quantity), 0) from product_relations r
             where r.parent_product_id = m.id and r.relation_type = 'COMPONENT') as pcs
      from product_info_master m
     where m.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress')
       and position('*' in m.model_number) > 0
       and not bundle_is_sectional(m.description)
       and (p_ids is null or m.id = any (p_ids))
  ), ins as (
    insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
    select s.id, b.id, 'COMPONENT', 1
      from sets s
      join product_info_master b on b.model_number = s.base_model and b.id <> s.id
     where s.pcs > 0
       and s.declared - s.pcs = 1
    on conflict (parent_product_id, child_product_id, relation_type) do nothing
    returning parent_product_id
  )
  select array_agg(distinct parent_product_id) into v_ids from ins;

  return coalesce(array_length(v_ids, 1), 0);
end;
$function$;

CREATE OR REPLACE FUNCTION public.wf0_create_bundle_master(p_master_model_numbers text[])
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_model text;
  v_root text;
  v_bed_base text;
  v_suffix text;
  v_tail text;
  v_required text[];
  v_component_models text[];
  v_components jsonb;
  v_comp_count int;
  v_found_count int;
  v_missing text[];
  v_department text;
  v_department_count int;
  v_collection_name text;
  v_collection_count int;
  v_description text;
  v_item_type text;
  v_new_id uuid;
  v_results jsonb := '[]'::jsonb;
begin
  if p_master_model_numbers is null or array_length(p_master_model_numbers, 1) is null then
    raise exception 'p_master_model_numbers is required';
  end if;

  foreach v_model in array p_master_model_numbers loop
    v_model := btrim(coalesce(v_model, ''));
    if v_model = '' then
      continue;
    end if;

    if position('*' in v_model) = 0 then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    end if;
    v_root := split_part(v_model, '*', 1);
    v_suffix := split_part(v_model, '*', 2);

    -- Bedroom / Youth "*3": <base>-1*3 = bed <base>-1* + <base>-5 + <base>-6. The master's own name
    -- is <base>-1*3, so v_root ends in "-1"; the components are named from <base>, not from v_root.
    v_bed_base := null;
    if v_suffix = '3' and v_root ~ '-1$' then
      v_bed_base := substring(v_root from 1 for length(v_root) - 2);
      v_required := array['-1', '-5', '-6'];
      v_tail := '';
    -- Seating "*2" / "*3" picks the component set; whatever follows that digit
    -- (PW, PWHB, ...) is carried onto every component's model number as-is.
    -- The tail may not start with another digit, so *25 / *39 and the
    -- bedroom/dining-style *4 / *5 / *9 codes stay unrecognized.
    elsif v_suffix !~ '^[23]([^0-9].*)?$' then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    else
      v_tail := substring(v_suffix from 2);
      v_required := case left(v_suffix, 1)
        when '2' then array['-3' || v_tail, '-2' || v_tail]                -- Sofa, Love Seat
        else          array['-3' || v_tail, '-2' || v_tail, '-1' || v_tail] -- Sofa, Love Seat, Chair
      end;
    end if;

    if exists (select 1 from product_info_master where model_number = v_model) then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'already_exists');
      continue;
    end if;

    -- A trailing "*" on a model number only marks a multi-carton product, it is still a single: look for the
    -- plain component first, then the "*" one. The plain name is what gets reported when neither exists.
    select array_agg(
             coalesce(
               (select p.model_number from product_info_master p where p.model_number = coalesce(v_bed_base, v_root) || u.s),
               (select p.model_number from product_info_master p where p.model_number = coalesce(v_bed_base, v_root) || u.s || '*'),
               coalesce(v_bed_base, v_root) || u.s)
             order by u.ord)
      into v_component_models
    from unnest(v_required) with ordinality as u(s, ord);

    select
      jsonb_agg(jsonb_build_object('id', p.id, 'model_number', p.model_number, 'description', p.description)
                order by array_position(v_component_models, p.model_number)),
      count(*),
      count(distinct split_part(p.internal_category_raw, ';', 1)),
      max(split_part(p.internal_category_raw, ';', 1)),
      count(distinct p.collection_name) filter (where p.collection_name is not null),
      max(p.collection_name)
    into v_components, v_found_count, v_department_count, v_department, v_collection_count, v_collection_name
    from product_info_master p
    where p.model_number = any(v_component_models);

    v_comp_count := array_length(v_required, 1);
    if coalesce(v_found_count, 0) < v_comp_count then
      select array_agg(m) into v_missing
      from unnest(v_component_models) m
      where not exists (select 1 from product_info_master p2 where p2.model_number = m);
      v_results := v_results || jsonb_build_object(
        'model_number', v_model, 'status', 'missing_components', 'missing', to_jsonb(v_missing)
      );
      continue;
    end if;

    if v_department_count <> 1 or v_department is null then
      v_results := v_results || jsonb_build_object(
        'model_number', v_model, 'status', 'category_mismatch',
        'detail', 'components do not agree on a single department (internal_category_raw)'
      );
      continue;
    end if;
    if v_collection_count <> 1 then
      v_collection_name := null; -- components disagree (or none had one) - leave it null, not a hard failure
    end if;

    select string_agg(c->>'description', ', ' order by ord)
      into v_description
    from jsonb_array_elements(v_components) with ordinality as t(c, ord);
    v_description := v_comp_count::text || 'pc Set: ' || v_description;

    -- Classified directly here (same label as derive_product_taxonomy()'s
    -- bundle pass would give it, via the same shared function) instead of
    -- calling that function - it does a full-table recompute, which is
    -- what timed out creating just one master (see this file's header).
    v_item_type := bundle_department_set_label(v_department);

    insert into product_info_master
      (model_number, description, internal_category_raw, internal_category, internal_item_type, collection_name, sellable_standalone)
    values
      (v_model, v_description, v_department, v_department, v_item_type, v_collection_name, true)
    returning id into v_new_id;

    insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
    select v_new_id, (c->>'id')::uuid, 'COMPONENT', 1
    from jsonb_array_elements(v_components) c;

    v_results := v_results || jsonb_build_object(
      'model_number', v_model, 'status', 'created', 'master_id', v_new_id,
      'component_model_numbers', v_component_models, 'description', v_description,
      'internal_category', v_department, 'internal_item_type', v_item_type
    );
  end loop;

  return jsonb_build_object('results', v_results);
end;
$function$;

CREATE OR REPLACE FUNCTION public.wf0_link_empty_set_masters()
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  r record;
  v_ids uuid[] := '{}';
  v_linked jsonb := '[]'::jsonb;
  v_comp uuid[];
  v_sfx text[];
  s text;
  v_id uuid;
begin
  for r in
    select p.id, p.model_number,
           (regexp_match(p.model_number, '^(.*?)\*([23])([A-Z][A-Z0-9]*)?$'))[1] root,
           (regexp_match(p.model_number, '^(.*?)\*([23])([A-Z][A-Z0-9]*)?$'))[2] n,
           coalesce((regexp_match(p.model_number, '^(.*?)\*([23])([A-Z][A-Z0-9]*)?$'))[3], '') tail
    from product_info_master p
    where p.model_number ~ '\*[23]([A-Z][A-Z0-9]*)?$'
      and not exists (select 1 from product_relations rel where rel.parent_product_id = p.id)
      and coalesce(array_length(p.features, 1), 0) = 0
      and coalesce(p.long_description, '') = ''
  loop
    continue when r.root is null;
    v_sfx := case r.n when '2' then array['-3', '-2'] else array['-3', '-2', '-1'] end;
    v_comp := '{}';
    foreach s in array v_sfx loop
      select p2.id into v_id from product_info_master p2
       where p2.model_number in (r.root || s || r.tail, r.root || s || r.tail || '*')
       order by (p2.model_number like '%*') limit 1;
      exit when v_id is null;
      v_comp := v_comp || v_id;
      v_id := null;
    end loop;
    continue when coalesce(array_length(v_comp, 1), 0) <> array_length(v_sfx, 1);

    insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
    select r.id, x, 'COMPONENT', 1 from unnest(v_comp) x;
    v_ids := v_ids || r.id;
    v_linked := v_linked || jsonb_build_object('model_number', r.model_number);
  end loop;

  if array_length(v_ids, 1) > 0 then
    perform apply_bundle_set_labels(v_ids);
  end if;
  return jsonb_build_object('linked', v_linked);
end;
$function$;

drop function wf0_refresh_bundle_components(uuid[]);

drop view v_product_for_ai;
create view v_product_for_ai as
 SELECT id,
    model_number,
    description,
    long_description,
    internal_category_code,
    mbs_type,
    sellable_standalone,
    variant_group_key,
    collection_name,
    product_style,
    product_type,
    setup_size_raw,
    carton_dimension_raw,
    cbf,
    gross_weight,
    net_weight,
    pieces_per_carton,
    case_pack,
    features,
    fabric_color,
    fabric_content,
    fabric_cleaning_code,
    fabric_type,
    country_of_origin,
    additional_product_info,
    data_version,
    selling_features,
    ( SELECT cc.copy_text
           FROM collection_copy cc
          WHERE (product_info_master.model_number = ANY (cc.member_models))
          ORDER BY cc.applied_at DESC, cc.id
         LIMIT 1) AS collection_marketing_copy
   FROM product_info_master;

alter table product_info_master drop column bundle_components;
