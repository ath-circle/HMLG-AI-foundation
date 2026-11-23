-- =============================================================
-- 150_erp_catalog.sql · ERP catalog export as the source of product data
--
-- Layers:
--   1. erp_catalog_raw        the ERP export, one row per (Master, Single) line, every column kept as-is
--                             (JSONB, keyed by the ERP header). Nothing is translated here.
--      erp_catalog_changes    the cells that changed (old and new value) whenever an upload changes a line.
--   2. erp_field_map          which ERP column feeds which product field (edit rows, no code change).
--      erp_value_map          value replacements applied before a value reaches the product table.
--   3. erp_apply_catalog()    raw -> product_info_master / product_identifiers / attributes
--      erp_apply_relations()  raw -> product_relations (set components, with quantities)
--
-- A line is "pending" when its apply_hash (only the cells the apply step reads) differs from the one last applied,
-- so a stock count or a last-sale date changing in the ERP does not queue work.
--
-- Ways in: erp_ingest(rows) is the only writer of erp_catalog_raw. The Upload page calls it today; an ERP API
-- sync calls the same function later. Applying to the product tables is a separate, explicit step
-- (erp_diff() shows what would change first).
--
-- erp_apply_catalog() does not re-implement the product write: it turns the pending ERP lines into the row
-- shape wf0_import_website_export already takes and calls it, so UPC handling, Additional Dimension parsing,
-- taxonomy, variant groups, bundle snapshots and "a blank cell never erases a value" stay exactly as they were.
-- The website export is no longer an input; wf0_import_website_export is now only the writer behind this.
--
-- The ERP header names are used verbatim. A header that appears more than once gets " (2)", " (3)" on its later
-- occurrences ("Master (2)" is the Master flag, "Single (2)" the Single flag, "CBF (2)" the second CBF).
--
-- Cost, vendor and factory columns live in the raw rows: service_role only, never in a view the AI or the
-- browser reads.
-- =============================================================

alter table source_files drop constraint ck_source_files_type;
alter table source_files add constraint ck_source_files_type check (source_type = any (array[
  'WEBSITE_EXPORT','CATALOG_MODEL','CATALOG_MASTER','PRODUCT_INFO','NEW_ARRIVAL','MARKETPLACE_TEMPLATE','MANUAL_INPUT','ERP_EXPORT']));


-- -------------------------------------------------------------
-- 1 · raw
-- -------------------------------------------------------------
create table erp_catalog_raw (
  id               uuid primary key default gen_random_uuid(),

  master_model     text not null default '',   -- ERP "Master": the set this line belongs to ('' for a plain single)
  single_model     text not null default '',   -- ERP "Single": the piece ('' on the set's own line)
  row_kind         text generated always as (
                     case when master_model = '' then 'SINGLE'
                          when single_model = '' then 'MASTER'
                          else 'COMPONENT' end) stored,
  model_number     text generated always as (
                     case when single_model <> '' then single_model else master_model end) stored,

  raw              jsonb not null,             -- every non-empty ERP cell, keyed by header
  row_hash         text  not null,             -- md5 of the whole raw row: what the change log compares
  apply_hash       text  not null,             -- md5 of only the cells the apply step reads (erp_apply_hash): stock counts and sale dates do not make a line pending
  erp_modify_time  timestamp,                  -- ERP "Modify Time", no time zone given by the ERP

  source_file_id   uuid references source_files(id) on delete set null,
  first_seen_at    timestamptz not null default now(),
  last_seen_at     timestamptz not null default now(),
  last_changed_at  timestamptz not null default now(),

  applied_hash     text,                       -- apply_hash last written to the product tables
  rel_applied_hash text,                       -- apply_hash last written to product_relations

  constraint uk_erp_raw unique (master_model, single_model)
);

create index ix_erp_raw_model     on erp_catalog_raw(model_number);
create index ix_erp_raw_master    on erp_catalog_raw(master_model) where master_model <> '';
create index ix_erp_raw_pending   on erp_catalog_raw(model_number) where applied_hash is distinct from apply_hash;

comment on table erp_catalog_raw is
  'The ERP catalog export, one row per (Master, Single) line, every cell kept as the ERP wrote it. Only erp_ingest writes it. Contains cost/vendor/factory: service_role only.';

create table erp_catalog_changes (
  id              uuid primary key default gen_random_uuid(),
  raw_id          uuid not null references erp_catalog_raw(id) on delete cascade,
  source_file_id  uuid references source_files(id) on delete set null,
  changed_at      timestamptz not null default now(),
  changed_keys    text[] not null,
  old_values      jsonb not null default '{}'::jsonb,   -- only the cells that changed
  new_values      jsonb not null default '{}'::jsonb
);
create index ix_erp_changes_raw on erp_catalog_changes(raw_id, changed_at desc);

alter table erp_catalog_raw     enable row level security;
alter table erp_catalog_changes enable row level security;
revoke all on erp_catalog_raw, erp_catalog_changes from public, anon, authenticated;
grant all on erp_catalog_raw, erp_catalog_changes to service_role;


-- -------------------------------------------------------------
-- 2 · translation config
-- -------------------------------------------------------------
create table erp_field_map (
  erp_column   text primary key,               -- ERP header, exactly as in erp_catalog_raw.raw
  target_key   text not null,                  -- key of the row shape wf0_import_website_export takes
  slot         int,                            -- null = one value; n = n-th entry of a list (features, additional_dimensions)
  active       boolean not null default true,
  note         text,
  constraint ck_efm_slot check ((slot is null) = (target_key not in ('features', 'additional_dimensions')))
);

comment on table erp_field_map is
  'Which ERP column feeds which product field. An ERP column not listed here stays in erp_catalog_raw only. target_key = model-row key of wf0_import_website_export (description, long_description, categories, collection, setup_size, carton_dimension, cbf, gross_weight, net_weight, pcs, freight, fabric_*, country, unit_price, promo_price, features, additional_dimensions). UPC is built in erp_catalog_payload (the value paired with UPC Code Type HMLG).';

insert into erp_field_map (erp_column, target_key, slot, note) values
  ('Description',              'description',          null, null),
  ('Product Romance',          'long_description',     null, 'Chosen over "Features & Benefits" by the user, 2026-11-20'),
  ('Categories',               'categories',           null, 'Same "Dept;Item type" text the website export had'),
  ('Collection Name',          'collection',           null, null),
  ('Setup Size',               'setup_size',           null, null),
  ('OVERALL CARTON DIMENSION', 'carton_dimension',     null, null),
  ('CBF',                      'cbf',                  null, 'First CBF column; the others are "Master CBF" and "CBF (2)"'),
  ('Gross Weight',             'gross_weight',         null, null),
  ('Net Weight',               'net_weight',           null, null),
  ('PCS',                      'pcs',                  null, null),
  ('Freight Type',             'freight',              null, null),
  ('Fabric Color',             'fabric_color',         null, null),
  ('Fabric Content',           'fabric_content',       null, null),
  ('Fabric Cleaning Code',     'fabric_cleaning_code', null, null),
  ('Fabric Type',              'fabric_type',          null, null),
  ('Country_Of_Origin',        'country',              null, null),
  ('Unit Price',               'unit_price',           null, null),
  ('Promotional Price',        'promo_price',          null, null);

insert into erp_field_map (erp_column, target_key, slot, note)
select 'Bullet Point ' || n, 'features', n, case when n = 1 then 'Replaces the website export''s Feature 1-10' end from generate_series(1, 15) n;

insert into erp_field_map (erp_column, target_key, slot)
select 'Additional Dimension ' || n, 'additional_dimensions', n from generate_series(1, 10) n;

create table erp_value_map (
  erp_column  text not null,
  from_value  text not null,
  to_value    text not null,
  note        text,
  primary key (erp_column, from_value)
);
comment on table erp_value_map is
  'Exact-match value replacement for an ERP column, applied before the value reaches the product table (e.g. a country written another way). Empty on purpose: the first ERP sample needed none.';

alter table erp_field_map enable row level security;
alter table erp_value_map enable row level security;
revoke all on erp_field_map, erp_value_map from public, anon, authenticated;
grant all on erp_field_map, erp_value_map to service_role;


-- -------------------------------------------------------------
-- The cells the apply step reads: every mapped column (erp_field_map) plus the ones the apply code uses directly.
-- After editing erp_field_map, run erp_rehash() so existing lines pick up the new column set.
-- -------------------------------------------------------------
create or replace function erp_apply_hash(p_raw jsonb) returns text
language sql
stable
as $$
  select md5(coalesce(jsonb_object_agg(c, p_raw -> c)::text, '{}'))
  from (
    select erp_column as c from erp_field_map where active
    union
    select unnest(array['Master', 'Single', 'QTY', 'UPC_Code', 'UPC Code Type', 'Need Assembled'])
  ) cols
  where p_raw ? c;
$$;

create or replace function erp_rehash() returns int
language sql
as $$
  with u as (
    update erp_catalog_raw set apply_hash = erp_apply_hash(raw)
     where apply_hash is distinct from erp_apply_hash(raw)
    returning 1)
  select count(*)::int from u;
$$;


-- -------------------------------------------------------------
-- 3 · ingest
-- -------------------------------------------------------------
create or replace function erp_ingest(
  p_rows      jsonb,
  p_file_name text default null,
  p_file_hash text default null
) returns jsonb
language plpgsql
as $$
declare
  v_file_id uuid;
  v_total   int;
  v_new     int := 0;
  v_changed int := 0;
  v_same    int := 0;
begin
  v_total := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total = 0 then raise exception 'No rows to import.'; end if;

  if p_file_hash is not null then
    insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
    values ('ERP_EXPORT', coalesce(p_file_name, 'erp.xlsx'), p_file_hash, 'KNOWN', 'ERP_CATALOG', 'PARSED', now())
    on conflict (file_hash) do update set status = 'PARSED'
    returning id into v_file_id;
  end if;

  create temporary table tmp_erp_in on commit drop as
  select distinct on (master, single) master, single, raw, md5(raw::text) as row_hash, erp_apply_hash(raw) as apply_hash,
         case when raw->>'Modify Time' ~ '^\d{4}-\d{2}-\d{2}' then (raw->>'Modify Time')::timestamp end as modify_time
  from (
    select btrim(coalesce(r.elem->>'Master', '')) as master,
           btrim(coalesce(r.elem->>'Single', '')) as single,
           r.elem as raw, r.ord
    from jsonb_array_elements(p_rows) with ordinality as r(elem, ord)
  ) x
  where master <> '' or single <> ''
  order by master, single, ord desc;

  select count(*) filter (where e.id is null),
         count(*) filter (where e.id is not null and e.row_hash <> i.row_hash),
         count(*) filter (where e.id is not null and e.row_hash = i.row_hash)
    into v_new, v_changed, v_same
  from tmp_erp_in i
  left join erp_catalog_raw e on e.master_model = i.master and e.single_model = i.single;

  insert into erp_catalog_changes (raw_id, source_file_id, changed_keys, old_values, new_values)
  select e.id, v_file_id, d.keys, coalesce(d.old_v, '{}'::jsonb), coalesce(d.new_v, '{}'::jsonb)
  from tmp_erp_in i
  join erp_catalog_raw e on e.master_model = i.master and e.single_model = i.single
  cross join lateral (
    select array_agg(k order by k) as keys,
           jsonb_object_agg(k, e.raw -> k) filter (where e.raw ? k) as old_v,
           jsonb_object_agg(k, i.raw -> k) filter (where i.raw ? k) as new_v
    from (select jsonb_object_keys(e.raw) as k union select jsonb_object_keys(i.raw)) ks
    where e.raw -> k is distinct from i.raw -> k
  ) d
  where e.row_hash <> i.row_hash;

  insert into erp_catalog_raw (master_model, single_model, raw, row_hash, apply_hash, erp_modify_time, source_file_id)
  select master, single, raw, row_hash, apply_hash, modify_time, v_file_id from tmp_erp_in
  on conflict (master_model, single_model) do update set
    raw             = excluded.raw,
    last_changed_at = case when erp_catalog_raw.row_hash <> excluded.row_hash then now() else erp_catalog_raw.last_changed_at end,
    row_hash        = excluded.row_hash,
    apply_hash      = excluded.apply_hash,
    erp_modify_time = excluded.erp_modify_time,
    source_file_id  = excluded.source_file_id,
    last_seen_at    = now();

  return jsonb_build_object(
    'source_file_id', v_file_id,
    'rows_in_file',   v_total,
    'lines_new',      v_new,
    'lines_changed',  v_changed,
    'lines_unchanged', v_same
  );
end;
$$;


-- -------------------------------------------------------------
-- 4 · translate raw -> the row shape wf0_import_website_export takes
-- -------------------------------------------------------------
create or replace function erp_catalog_payload(p_ids uuid[]) returns jsonb
language sql
stable
as $$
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
    ), '[]'::jsonb)
  from pick p;
$$;


-- -------------------------------------------------------------
-- 5 · preview: what applying the pending lines would change
-- -------------------------------------------------------------
create or replace function erp_diff()
returns table (field text, same int, differ int, db_empty int, erp_empty int)
language plpgsql
stable
as $$
#variable_conflict use_column
begin
  return query
  with pending as (
    select array_agg(id) as ids from erp_catalog_raw where applied_hash is distinct from apply_hash
  ), items as (
    select e as elem from pending, jsonb_array_elements(erp_catalog_payload(pending.ids)) e
  ), joined as (
    select i.elem, to_jsonb(p) as prod
    from items i
    join product_info_master p on p.model_number = i.elem->>'model'
  ), pairs as (
    select m.k as field,
           nullif(btrim(j.elem->>m.k), '') as a,
           nullif(btrim(j.prod->>m.col), '') as b
    from joined j
    cross join (values
      ('description', 'description'), ('long_description', 'long_description'), ('categories', 'internal_category_raw'),
      ('collection', 'collection_name'), ('setup_size', 'setup_size_raw'), ('carton_dimension', 'carton_dimension_raw'),
      ('cbf', 'cbf'), ('gross_weight', 'gross_weight'), ('net_weight', 'net_weight'), ('pcs', 'pcs_raw'), ('freight', 'freight_type_raw'),
      ('fabric_color', 'fabric_color'), ('fabric_content', 'fabric_content'), ('fabric_cleaning_code', 'fabric_cleaning_code'),
      ('fabric_type', 'fabric_type'), ('country', 'country_of_origin'), ('unit_price', 'unit_price'), ('promo_price', 'promo_price'),
      ('upc', 'upc')
    ) as m(k, col)
    union all
    select 'features',
           nullif(array_to_string(array(select jsonb_array_elements_text(j.elem->'features')), ' | '), ''),
           nullif(array_to_string(array(select jsonb_array_elements_text(j.prod->'features')), ' | '), '')
    from joined j
  ), normed as (
    select field,
           case when a ~ '^-?[0-9]+(\.[0-9]+)?$' then trim_scale(a::numeric)::text else regexp_replace(a, '\s+', ' ', 'g') end as a,
           case when b ~ '^-?[0-9]+(\.[0-9]+)?$' then trim_scale(b::numeric)::text else regexp_replace(b, '\s+', ' ', 'g') end as b
    from pairs
  )
  select n.field,
         (count(*) filter (where n.a is not distinct from n.b))::int,
         (count(*) filter (where n.a is not null and n.b is not null and n.a <> n.b))::int,
         (count(*) filter (where n.a is not null and n.b is null))::int,
         (count(*) filter (where n.a is null and n.b is not null))::int
  from normed n
  group by n.field
  union all
  select '(models pending)', 0, (select count(distinct model_number) from erp_catalog_raw where applied_hash is distinct from apply_hash)::int, 0, 0
  union all
  select '(models new to the database)', 0,
         (select count(distinct r.model_number) from erp_catalog_raw r
           where r.applied_hash is distinct from r.apply_hash
             and not exists (select 1 from product_info_master p where p.model_number = r.model_number))::int, 0, 0
  order by 1;
end;
$$;


-- -------------------------------------------------------------
-- 6 · apply: products
-- Does not return until a chunk is fully written; the caller repeats while "remaining" > 0.
-- -------------------------------------------------------------
create or replace function erp_apply_catalog(p_limit int default 250) returns jsonb
language plpgsql
as $$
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
    v_res := wf0_import_website_export(erp_catalog_payload(v_ids), null, null);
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
$$;


-- -------------------------------------------------------------
-- 7 · apply: set components
-- For each set (Master) whose ERP lines changed: the ERP's component list replaces the stored one
-- (a component the ERP no longer lists is removed), then the usual bundle refresh runs.
-- A set with no component lines in the ERP file is left alone.
-- -------------------------------------------------------------
create or replace function erp_apply_relations(p_limit int default 60) returns jsonb
language plpgsql
as $$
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
      v_res := wf0_import_bundle(v_rows, null, null);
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
$$;


-- -------------------------------------------------------------
-- 8 · status for the Upload page
-- -------------------------------------------------------------
create or replace function erp_status() returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'lines',                   (select count(*) from erp_catalog_raw),
    'models',                  (select count(distinct model_number) from erp_catalog_raw),
    'pending_models',          (select count(distinct model_number) from erp_catalog_raw where applied_hash is distinct from apply_hash),
    'pending_relation_masters',(select count(distinct master_model) from erp_catalog_raw where master_model <> '' and rel_applied_hash is distinct from apply_hash),
    'last_file',               (select jsonb_build_object('file_name', file_name, 'uploaded_at', uploaded_at)
                                  from source_files where source_type = 'ERP_EXPORT' order by uploaded_at desc limit 1)
  );
$$;


revoke execute on function erp_ingest(jsonb, text, text), erp_catalog_payload(uuid[]), erp_diff(),
                           erp_apply_catalog(int), erp_apply_relations(int), erp_status(), erp_apply_hash(jsonb), erp_rehash()
  from public, anon, authenticated;
grant execute on function erp_ingest(jsonb, text, text), erp_catalog_payload(uuid[]), erp_diff(),
                          erp_apply_catalog(int), erp_apply_relations(int), erp_status(), erp_apply_hash(jsonb), erp_rehash()
  to service_role;
