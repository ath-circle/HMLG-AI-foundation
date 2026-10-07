-- =============================================================
-- 95_content_import.sql · Import channel for New Arrival copy and New Template attributes
--
-- Two kinds of file come in, both parsed in the browser (same as Upload
-- Catalog) and sent here as plain JSON:
--
--   NEW_ARRIVAL  the "new arrival" sheet: Product Marketing Copy (J),
--                Selling Features & Benefits (K), and per-collection-block
--                Collection Marketing Copy (I).
--   NEW_TEMPLATE the Casegood / Seating sheets (each product's website filter
--                attributes: Style, Color, Bed Type...) and the Values sheet
--                (the allowed options for each attribute).
--
-- Where each piece lands:
--   J  -> product_info_master.long_description  (the SAME column the website
--         catalog upload writes: "last write wins". 267 of 269 approved J texts
--         already equal it.)
--   K  -> product_info_master.selling_features  (new column, text[])
--   I  -> collection_copy                       (new table: one row per
--         collection block per month, with the models it covers. NOT keyed by
--         collection name alone: the same name has different copy in
--         different months and even within one month.)
--   template attributes -> product_attributes, one canonical_fields row per
--         attribute group (filter_style, filter_color, filter_bed_type...).
--   Values -> attribute_options (not product data: validation now, an enum
--         for the AI later).
--
-- Nothing is written to those tables on upload. A file is first STAGED in
-- content_import_batches (payload + preview), and only ci_apply() writes. A
-- DRAFT batch is refused by ci_apply() unless the caller marks it approved.
-- Every value ci_apply() changes is logged in content_import_changes with
-- what it replaced, so an overwrite can be seen and undone.
--
-- Additive only: one new nullable-by-default column, new tables, new
-- functions, and two columns appended to the END of v_product_for_ai
-- (create or replace view requires that). wf2_next_items takes facts from
-- that view by prompt whitelist and wf0_refresh_bundle_components names its
-- columns, so neither is affected by new columns.
-- =============================================================

-- ---------- 1) product_info_master.selling_features ----------
alter table product_info_master
  add column if not exists selling_features text[] not null default '{}';

comment on column product_info_master.selling_features is
  'Selling Features & Benefits (New Arrival column K): one "Title – body" bullet per element. Not the same as features, which is the ERP short feature list.';
comment on column product_info_master.long_description is
  'Also the New Arrival "Product Marketing Copy" (column J). Written by both the website catalog upload and the content import: last write wins (content_import_changes logs what an import replaced).';

-- ---------- 2) staging + audit ----------
create table if not exists content_import_batches (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null,
  release_month  text not null,
  status         text not null default 'STAGED',
  approved       boolean not null default false,
  file_name      text,
  file_hash      text,
  payload        jsonb not null,
  preview        jsonb,
  summary        jsonb,
  created_by     text,
  created_at     timestamptz not null default now(),
  applied_by     text,
  applied_at     timestamptz,
  constraint ck_cib_kind   check (kind in ('NEW_ARRIVAL', 'NEW_TEMPLATE')),
  constraint ck_cib_month  check (release_month ~ '^[0-9]{4}-[0-9]{2}$'),
  constraint ck_cib_status check (status in ('STAGED', 'APPLIED', 'SUPERSEDED'))
);
create index if not exists ix_cib_created on content_import_batches (created_at desc);
create index if not exists ix_cib_hash    on content_import_batches (kind, file_hash);

create table if not exists content_import_changes (
  id            bigserial primary key,
  batch_id      uuid not null references content_import_batches(id) on delete cascade,
  model_number  text not null,
  field         text not null,
  old_value     jsonb,
  new_value     jsonb,
  created_at    timestamptz not null default now()
);
create index if not exists ix_cic_batch on content_import_changes (batch_id);
create index if not exists ix_cic_model on content_import_changes (model_number);

-- ---------- 3) collection copy (column I) ----------
create table if not exists collection_copy (
  id                   uuid primary key default gen_random_uuid(),
  collection_name      text,
  copy_text            text not null,
  member_models        text[] not null,
  anchor_model_number  text,
  release_month        text,
  batch_id             uuid references content_import_batches(id) on delete cascade,
  applied_at           timestamptz not null default now()
);
create index if not exists ix_cc_members on collection_copy using gin (member_models);
create index if not exists ix_cc_name    on collection_copy (collection_name);

-- ---------- 4) the allowed options (the Values sheet) ----------
create table if not exists attribute_options (
  id             uuid primary key default gen_random_uuid(),
  category       text not null,
  attribute      text not null,
  value          text not null,
  sort_order     int  not null default 0,
  active         boolean not null default true,
  -- value is stored with plain spaces; export_value is the exact spelling in the
  -- template's dropdown (it has a non-breaking space in "Eastern King"), which an
  -- export must write back or Excel's list validation rejects the cell.
  export_value   text,
  release_month  text,
  updated_at     timestamptz not null default now(),
  constraint uk_attribute_options unique (category, attribute, value)
);

alter table content_import_batches enable row level security;
alter table content_import_changes enable row level security;
alter table collection_copy        enable row level security;
alter table attribute_options      enable row level security;
revoke all on content_import_batches, content_import_changes, collection_copy, attribute_options from public, anon, authenticated;
grant all on content_import_batches, content_import_changes, collection_copy, attribute_options to service_role;
grant usage, select on sequence content_import_changes_id_seq to service_role;

-- ---------- 5) what a prompt can pick as a Fact for AI ----------
-- Appended at the END: create or replace view cannot reorder or remove columns.
-- collection_marketing_copy is the newest copy whose member list holds the
-- product's model number (a product with none gets null).
create or replace view v_product_for_ai as
 select id,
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
    (select cc.copy_text
       from collection_copy cc
      where product_info_master.model_number = any (cc.member_models)
      order by cc.applied_at desc, cc.id
      limit 1) as collection_marketing_copy
   from product_info_master;


-- ---------- 6) helpers ----------
-- Whitespace/NBSP/case-insensitive form, used to tell "same text" from "edited".
create or replace function ci_norm(p text) returns text
language sql immutable as $$
  select lower(btrim(regexp_replace(replace(coalesce(p, ''), chr(160), ' '), '\s+', ' ', 'g')));
$$;

-- "Bed Type" -> filter_bed_type. The filter_ prefix keeps these apart from the
-- measured/ERP fields (arm_style, fabric_color...) in the Attributes for AI picker.
create or replace function ci_attr_code(p text) returns text
language sql immutable as $$
  select 'filter_' || btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', '_', 'g'), '_');
$$;

create or replace function ci_text_array(p jsonb) returns text[]
language sql immutable as $$
  select coalesce(array(select jsonb_array_elements_text(coalesce(p, '[]'::jsonb))), '{}'::text[]);
$$;


-- ---------- 7) preview ----------
create or replace function ci_preview(p_batch_id uuid) returns jsonb
language plpgsql stable as $$
declare
  b content_import_batches%rowtype;
  res jsonb;
begin
  select * into b from content_import_batches where id = p_batch_id;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;

  if b.kind = 'NEW_ARRIVAL' then
    with it as (
      select x.model, x.copy, ci_text_array(x.features) as feats
      from jsonb_to_recordset(b.payload -> 'items') as x(model text, copy text, features jsonb)
    ), j as (
      select it.*, p.id as pid, p.long_description as ld, p.selling_features as sf, p.collection_name as dbcoll
      from it left join product_info_master p on p.model_number = it.model
    ), blocks as (
      select x.collection_name, x.copy, ci_text_array(x.members) as members
      from jsonb_to_recordset(b.payload -> 'blocks') as x(collection_name text, copy text, members jsonb)
    )
    select jsonb_build_object(
      'kind', 'NEW_ARRIVAL',
      'items', (select count(*) from j),
      'models_not_found', (select count(*) from j where pid is null),
      'models_not_found_list', coalesce((select jsonb_agg(model order by model) from (select model from j where pid is null order by model limit 30) z), '[]'::jsonb),
      'long_description', jsonb_build_object(
        'new',             (select count(*) from j where pid is not null and ci_norm(ld) = '' and ci_norm(copy) <> ''),
        'same',            (select count(*) from j where pid is not null and ld = copy),
        'whitespace_only', (select count(*) from j where pid is not null and ld is distinct from copy and ci_norm(ld) = ci_norm(copy) and ci_norm(copy) <> ''),
        'differs',         (select count(*) from j where pid is not null and ci_norm(ld) <> '' and ci_norm(ld) <> ci_norm(copy) and ci_norm(copy) <> '')
      ),
      'differs_sample', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'current', ld, 'incoming', copy))
          from (select model, ld, copy from j where pid is not null and ci_norm(ld) <> '' and ci_norm(ld) <> ci_norm(copy) and ci_norm(copy) <> '' order by model limit 5) z), '[]'::jsonb),
      'selling_features', jsonb_build_object(
        'new',     (select count(*) from j where pid is not null and cardinality(feats) > 0 and cardinality(sf) = 0),
        'same',    (select count(*) from j where pid is not null and cardinality(feats) > 0 and sf = feats),
        'changed', (select count(*) from j where pid is not null and cardinality(feats) > 0 and cardinality(sf) > 0 and sf <> feats)
      ),
      'collection_copies', jsonb_build_object(
        'blocks',  (select count(*) from blocks where btrim(coalesce(copy, '')) <> ''),
        'members', (select coalesce(sum(cardinality(members)), 0) from blocks where btrim(coalesce(copy, '')) <> '')
      ),
      'collection_name_mismatch', coalesce((select jsonb_agg(jsonb_build_object('collection', bl.collection_name, 'model', m.model, 'in_catalog', m.dbcoll))
          from blocks bl
          cross join lateral (select j.model, j.dbcoll from j where j.model = any (bl.members) and j.pid is not null
                                and bl.collection_name is not null and ci_norm(j.dbcoll) <> ci_norm(bl.collection_name) limit 3) m), '[]'::jsonb),
      'warnings', coalesce(b.payload -> 'warnings', '[]'::jsonb)
    ) into res;

  else
    with v as (
      select r.model, r.category, x.attr, x.slot, x.value, x.ord, coalesce(x.off, false) as off
      from jsonb_to_recordset(b.payload -> 'rows') as r(model text, sheet text, category text, "values" jsonb),
           jsonb_to_recordset(r."values") as x(attr text, slot text, value text, ord int, off boolean)
    ), agg as (
      select model, max(category) as category, attr, string_agg(value, ', ' order by ord) as vt
      from v group by model, attr
    ), a2 as (
      select agg.*, p.id as pid, pa.value_text as cur
      from agg
      left join product_info_master p on p.model_number = agg.model
      left join canonical_fields cf on cf.field_code = ci_attr_code(agg.attr)
      left join product_attributes pa on pa.product_id = p.id and pa.canonical_field_id = cf.id
    ), rowsx as (
      select x.model from jsonb_to_recordset(b.payload -> 'rows') as x(model text)
    ), opts as (
      select x.category, x.attribute, x.value
      from jsonb_to_recordset(b.payload -> 'options') as x(category text, attribute text, value text)
    )
    select jsonb_build_object(
      'kind', 'NEW_TEMPLATE',
      'products', (select count(*) from rowsx),
      'models_not_found', (select count(distinct model) from a2 where pid is null),
      'models_not_found_list', coalesce((select jsonb_agg(model order by model) from (select distinct model from a2 where pid is null order by model limit 30) z), '[]'::jsonb),
      'attribute_values', (select count(*) from v),
      'by_category', coalesce((select jsonb_object_agg(category, n) from (select category, count(distinct model) n from v group by category) z), '{}'::jsonb),
      'attributes', jsonb_build_object(
        'new',     (select count(*) from a2 where pid is not null and cur is null),
        'same',    (select count(*) from a2 where pid is not null and cur = vt),
        'changed', (select count(*) from a2 where pid is not null and cur is not null and cur <> vt)
      ),
      'new_fields', coalesce((select jsonb_agg(distinct ci_attr_code(a.attr)) from agg a
          where not exists (select 1 from canonical_fields cf where cf.field_code = ci_attr_code(a.attr))), '[]'::jsonb),
      'off_list_count', (select count(*) from v where off),
      'off_list', coalesce((select jsonb_agg(jsonb_build_object('model', model, 'category', category, 'attribute', attr, 'value', value))
          from (select model, category, attr, value from v where off order by model limit 20) z), '[]'::jsonb),
      'options', jsonb_build_object(
        'lists',  (select count(distinct (category, attribute)) from opts),
        'values', (select count(*) from opts),
        'added',  (select count(*) from opts o where not exists (select 1 from attribute_options e where e.category = o.category and e.attribute = o.attribute and e.value = o.value)),
        'removed', (select count(*) from attribute_options e
                     where e.active and exists (select 1 from opts o where o.category = e.category and o.attribute = e.attribute)
                       and not exists (select 1 from opts o where o.category = e.category and o.attribute = e.attribute and o.value = e.value))
      ),
      'warnings', coalesce(b.payload -> 'warnings', '[]'::jsonb)
    ) into res;
  end if;
  return res;
end;
$$;


-- ---------- 8) stage ----------
create or replace function ci_stage(
  p_kind text, p_release_month text, p_approved boolean,
  p_file_name text, p_file_hash text, p_created_by text, p_payload jsonb
) returns jsonb
language plpgsql as $$
declare
  v_id uuid;
  v_reused boolean := false;
begin
  if p_kind not in ('NEW_ARRIVAL', 'NEW_TEMPLATE') then raise exception 'unknown kind: %', p_kind; end if;

  -- Same file already waiting: hand it back instead of staging a duplicate.
  select id into v_id from content_import_batches
   where kind = p_kind and file_hash = p_file_hash and status = 'STAGED' and p_file_hash is not null
   order by created_at desc limit 1;
  if v_id is not null then
    update content_import_batches set approved = approved or coalesce(p_approved, false) where id = v_id;
    v_reused := true;
  else
    -- A newer file for the same month replaces one still waiting.
    update content_import_batches set status = 'SUPERSEDED'
     where kind = p_kind and release_month = p_release_month and status = 'STAGED';
    insert into content_import_batches (kind, release_month, approved, file_name, file_hash, payload, created_by)
    values (p_kind, p_release_month, coalesce(p_approved, false), p_file_name, p_file_hash, p_payload, p_created_by)
    returning id into v_id;
  end if;

  update content_import_batches set preview = ci_preview(v_id) where id = v_id;
  return jsonb_build_object(
    'batch_id', v_id, 'reused', v_reused,
    'approved', (select approved from content_import_batches where id = v_id),
    'preview', (select preview from content_import_batches where id = v_id));
end;
$$;


-- ---------- 9) apply ----------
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
$$;

create or replace function ci_discard(p_batch_id uuid) returns void
language sql as $$
  update content_import_batches set status = 'SUPERSEDED' where id = p_batch_id and status = 'STAGED';
$$;

revoke all on function ci_norm(text), ci_attr_code(text), ci_text_array(jsonb) from public, anon, authenticated;
revoke all on function ci_preview(uuid), ci_stage(text, text, boolean, text, text, text, jsonb),
                       ci_apply(uuid, boolean, text), ci_discard(uuid) from public, anon, authenticated;
grant execute on function ci_norm(text), ci_attr_code(text), ci_text_array(jsonb) to service_role;
grant execute on function ci_preview(uuid), ci_stage(text, text, boolean, text, text, text, jsonb),
                          ci_apply(uuid, boolean, text), ci_discard(uuid) to service_role;
