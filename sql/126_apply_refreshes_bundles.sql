-- sql/126: applying a Content Import file rebuilds the component snapshot of the sets it touches.
--
-- A set's bundle_components (what the AI sees of each piece: copy, features, attributes with filter_style / filter_color) is a
-- snapshot taken when the catalog is uploaded. A Style / Color / copy imported afterwards never reached it: 262 of the 5,663
-- components had a Style in the database that their set's snapshot lacked. ci_apply now ends by refreshing the snapshot of the sets
-- that contain any model of the file (New Arrival: items and Style/Color rows; New Template: its rows).
-- Same function as sql/125's ci_apply plus that call.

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

revoke all on function ci_apply(uuid, boolean, text) from public, anon, authenticated;
grant execute on function ci_apply(uuid, boolean, text) to service_role;
