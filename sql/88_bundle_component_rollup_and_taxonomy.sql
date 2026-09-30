-- =============================================================
-- 88_bundle_component_rollup_and_taxonomy.sql · Give a bundle/master row
-- (model_number like "8517PWT*2") real content and a real taxonomy,
-- for every master that already has its components defined in
-- product_relations. Two independent halves:
--
--   A. bundle_components - a structured rollup of each component's own
--      facts, stored on the master row itself, plus a conservative
--      backfill of a few scalar fields when every component agrees.
--      Built for every confirmed bundle master regardless of whether the
--      master already has its own long_description - that field is a
--      collection-level blurb (confirmed live: masters that have one
--      share the same generic paragraph as every other product in that
--      collection, e.g. "The Cinderella Collection is your little
--      child's dream...", with no per-piece detail), not a description of
--      what is actually in this specific set, so it does not make
--      bundle_components redundant.
--   B. taxonomy - internal_item_type is either null (54% of these
--      masters - their internal_category_raw is just the bare department
--      name, no subcategory) or a single-piece type inherited from the
--      split (the other 46% - e.g. "8517PWT*2", a 2-piece sofa+loveseat
--      set, currently reads as plain "Sofas", indistinguishable from a
--      single sofa). Both get corrected to a "<Department> Set" label.
--      "Dining Sets" and "Bed Frames" are left alone - confirmed live
--      that those two are already an accurate set-level label, not a
--      single-piece one, so overriding them would make things worse, not
--      better.
--
-- Both halves are scoped to *confirmed* bundles only - rows that exist as
-- parent_product_id in product_relations (relation_type = 'COMPONENT').
-- That is the only reliable signal: model_number containing "*" is NOT
-- enough (a modular sectional's own single, sellable pieces - e.g.
-- "8338BE-2*" = "(2)Love Seat" - also carry a "*", and product_relations
-- has no row for them). Scoping to "has product_relations children" also
-- keeps this from clobbering ordinary singles that happen to share a bare
-- department-only internal_category_raw too (confirmed live: 35 real
-- singles across Bedroom/Dining/Seating/Youth/Office/Mattress have no
-- subcategory either - e.g. a plain "Chair" or "Night Stand" - and must
-- stay unclassified exactly as they are today, not get relabeled "Set").
-- The 992 masters with zero components defined yet get neither half here;
-- there is nothing to roll up or reclassify until their Bundle sheet rows
-- are imported.
-- =============================================================


-- -------------------------------------------------------------
-- A.1 · storage
-- -------------------------------------------------------------
alter table product_info_master
  add column if not exists bundle_components jsonb not null default '[]';

comment on column product_info_master.bundle_components is
  'Only non-empty on a bundle/master row (one with product_relations children).
   Structured per-component rollup - [{model_number, description,
   long_description, features, fabric_type, fabric_content, setup_size_raw,
   quantity, attributes}, ...], ordered by model_number, built from
   v_product_for_ai / v_product_facts (never the raw table - keeps the same
   cost/supplier fields AI must never see out of a bundle too). Built by
   wf0_refresh_bundle_components(); not written to directly. A prompt
   whitelists it like any other fact (Call 1 Fact for AI) to write set-level
   copy that actually knows what is in the set. Populated unconditionally,
   even when the master''s own long_description is already filled - that
   field is collection-level boilerplate (see header note), not a
   description of this specific set''s pieces, so the two do not overlap.';


-- -------------------------------------------------------------
-- A.2 · wf0_refresh_bundle_components
--
-- p_parent_product_ids = null -> every current bundle master (full
-- backfill / occasional maintenance run). A specific array -> just those
-- masters (what wf0_import_bundle now calls with, scoped to the master
-- codes touched by that one import).
--
-- Conservative backfill of the master's OWN scalar columns - only when
-- currently null/empty on the master, and only when doing so does not
-- require guessing:
--   fabric_type / fabric_content - filled only if every component agrees
--     on one non-null value (8517PWT-2 and -3 both say "Microfiber" /
--     "10%Polyurethane, 90% polyester" - copy either one across).
--   features - filled only if the master's own features array is still
--     empty; value is the deduplicated union of every component's
--     features (order becomes alphabetical via the dedup step - fine for
--     a fact list, a prompt does not depend on original order).
--   long_description - deliberately NEVER touched, filled or not - see
--     header note on why it and bundle_components serve different jobs.
-- Anything setup_size_raw-shaped (differs per component, no sane single
-- value) only ever lives inside bundle_components, never promoted to the
-- master's own column.
-- -------------------------------------------------------------
create or replace function wf0_refresh_bundle_components(
  p_parent_product_ids uuid[] default null
) returns jsonb
language plpgsql
as $$
declare
  v_updated int := 0;
begin
  with scope as (
    select distinct pr.parent_product_id
    from product_relations pr
    where pr.relation_type = 'COMPONENT'
      and (p_parent_product_ids is null or pr.parent_product_id = any(p_parent_product_ids))
  ),
  children as (
    select pr.parent_product_id, pr.quantity,
           v.model_number, v.description, v.long_description, v.features,
           v.fabric_type, v.fabric_content, v.setup_size_raw,
           coalesce(vf.attributes, '{}'::jsonb) as attributes
    from product_relations pr
    join scope s on s.parent_product_id = pr.parent_product_id
    join v_product_for_ai v on v.id = pr.child_product_id
    left join v_product_facts vf on vf.product_id = pr.child_product_id
    where pr.relation_type = 'COMPONENT'
  ),
  agg as (
    select
      parent_product_id,
      jsonb_agg(jsonb_build_object(
        'model_number',     model_number,
        'description',      description,
        'long_description', long_description,
        'features',         to_jsonb(features),
        'fabric_type',       fabric_type,
        'fabric_content',    fabric_content,
        'setup_size_raw',    setup_size_raw,
        'quantity',          quantity,
        'attributes',        attributes
      ) order by model_number) as components_json,
      case when count(distinct fabric_type) filter (where fabric_type is not null) = 1
           then max(fabric_type) filter (where fabric_type is not null) end as agreed_fabric_type,
      case when count(distinct fabric_content) filter (where fabric_content is not null) = 1
           then max(fabric_content) filter (where fabric_content is not null) end as agreed_fabric_content
    from children
    group by parent_product_id
  ),
  feat as (
    select parent_product_id, array_agg(distinct f order by f) as union_features
    from children, unnest(features) as f
    group by parent_product_id
  )
  update product_info_master m
  set bundle_components = a.components_json,
      fabric_type    = coalesce(m.fabric_type, a.agreed_fabric_type),
      fabric_content = coalesce(m.fabric_content, a.agreed_fabric_content),
      features = case when coalesce(array_length(m.features, 1), 0) = 0
                       then coalesce(ft.union_features, '{}'::text[])
                       else m.features end,
      updated_at = now()
  from agg a
  left join feat ft on ft.parent_product_id = a.parent_product_id
  where m.id = a.parent_product_id;

  get diagnostics v_updated = row_count;

  return jsonb_build_object(
    'masters_updated', v_updated,
    'scope', case when p_parent_product_ids is null then 'all_bundle_masters' else 'targeted' end
  );
end;
$$;

revoke all on function wf0_refresh_bundle_components(uuid[]) from public, anon, authenticated;
grant execute on function wf0_refresh_bundle_components(uuid[]) to service_role;


-- -------------------------------------------------------------
-- A.3 · wf0_import_bundle now closes the loop itself
--
-- Same signature, same body as sql/44 up through the write, plus one line:
-- after (re)writing product_relations, refresh bundle_components for
-- exactly the master codes this import touched. A Bundle-sheet upload is
-- now "components are known AND the master has real content", not just
-- the former - no separate manual step to remember.
-- -------------------------------------------------------------
create or replace function wf0_import_bundle(
  p_rows      jsonb,
  p_file_name text default null,
  p_file_hash text default null
) returns jsonb
language plpgsql
as $$
declare
  v_source_file_id uuid;
  v_written         int := 0;
  v_missing_master  int := 0;
  v_missing_single  int := 0;
  v_total_rows      int;
  v_refresh         jsonb;
begin
  v_total_rows := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  if v_total_rows = 0 then
    raise exception 'No rows to import.';
  end if;

  if p_file_hash is not null then
    insert into source_files (source_type, file_name, file_hash, structure_type, parse_profile, status, uploaded_at)
    values ('WEBSITE_EXPORT', coalesce(p_file_name, 'upload.xlsx'), p_file_hash, 'KNOWN', 'WEBSITE_EXPORT_BUNDLE', 'PARSED', now())
    on conflict (file_hash) do update set status = 'PARSED'
    returning id into v_source_file_id;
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
  join product_info_master cp on cp.model_number = t.single
  where pp.id <> cp.id
  on conflict (parent_product_id, child_product_id, relation_type) do update set
    quantity = excluded.quantity, updated_at = now();
  get diagnostics v_written = row_count;

  select count(*) into v_missing_master
  from tmp_bundle_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.master);

  select count(*) into v_missing_single
  from tmp_bundle_rows t
  where not exists (select 1 from product_info_master p where p.model_number = t.single);

  v_refresh := wf0_refresh_bundle_components(
    (select array_agg(distinct pp.id)
     from tmp_bundle_rows t
     join product_info_master pp on pp.model_number = t.master)
  );

  return jsonb_build_object(
    'source_file_id',   v_source_file_id,
    'rows_in_file',      v_total_rows,
    'relations_written', v_written,
    'masters_not_found',  v_missing_master,
    'singles_not_found',  v_missing_single,
    'bundle_components_refresh', v_refresh
  );
end;
$$;

revoke all on function wf0_import_bundle(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_bundle(jsonb, text, text) to service_role;


-- -------------------------------------------------------------
-- B.1 · the two families whose internal_category_raw is a "|"-joined
-- union of every component's own category (confirmed live: exactly 2
-- distinct strings, covering 10 rows total - one Bedroom, one Seating).
-- Only a bundle can ever produce this shape (a single component has one
-- category, never several piped together), so this is safe as a plain
-- category_crosswalk override - same mechanism sql/26 already uses for
-- every other exception.
-- -------------------------------------------------------------
insert into category_crosswalk
  (alias_source, alias_value, internal_category_code, internal_category, internal_item_type, notes, active)
values
  ('WEBSITE_CATEGORY',
   'Bedroom;Chests | Bedroom;Dresser Mirrors | Bedroom;Dressers | Bedroom;Full Beds | Bedroom;Headboards | Bedroom;King Beds | Bedroom;Media Chests | Bedroom;Night Stands | Bedroom;Queen Beds | Bedroom;Stools & Benches | Bedroom;Vanity Dressers & Mirrors',
   'BEDROOM_SET_ALL', 'Bedroom', 'Bedroom Set',
   'Bundle master whose raw category unions every component''s own category instead of naming the set itself', true),
  ('WEBSITE_CATEGORY',
   'Seating;Accent Chairs | Seating;Chairs | Seating;Chaises | Seating;Futons & Click-Clacks | Seating;Lift Chairs | Seating;Love Seats | Seating;Ottomans & Benches | Seating;Recliners | Seating;Sectionals | Seating;Settees | Seating;Sofas',
   'LIVING_ROOM_SET_ALL', 'Seating', 'Living Room Set',
   'Bundle master (modular sectional) whose raw category unions every component''s own category instead of naming the set itself', true)
on conflict (alias_source, alias_value) do update set
  internal_category_code = excluded.internal_category_code,
  internal_category      = excluded.internal_category,
  internal_item_type     = excluded.internal_item_type,
  notes                  = excluded.notes,
  active                 = true,
  updated_at             = now();


-- -------------------------------------------------------------
-- B.2 · derive_product_taxonomy() gets a second pass, covering both known
-- gaps for a confirmed bundle master (parent_product_id in
-- product_relations):
--   null            - internal_category_raw is just the bare department
--                     name, no subcategory (805 of the 815 originally-null
--                     rows). True today for a real bundle ("8517PWT*2")
--                     and for a real single with no listed subcategory
--                     ("1589NF-1", a plain Chair) alike - which is exactly
--                     why this pass is scoped to confirmed bundles only.
--   blacklisted     - internal_category_raw DID have a subcategory, but
--                     it names a single piece, not the set (confirmed
--                     live: 553 of the 703 already-classified bundle
--                     masters read this way - e.g. "8517PWT*2", a 2-piece
--                     sofa+loveseat set, currently just "Sofas",
--                     indistinguishable from a single sofa). "Dining
--                     Sets" and "Bed Frames" are NOT in this list -
--                     confirmed live those two are already an accurate
--                     set-level label for a bundle, not a single-piece
--                     one, so leave them exactly as they are.
--
-- Same name/signature/return shape as sql/26 - re-running this after any
-- product or bundle import (as its own docs already say to) now backfills
-- both halves in one call; nothing else about the first pass changes.
--
-- The six labels below are placeholders - relabeling later needs no
-- redeploy, just:
--   update product_info_master set internal_item_type = '<new label>'
--   where internal_item_type = '<old label>';
-- -------------------------------------------------------------
create or replace function derive_product_taxonomy()
returns table (classified int, room_level_only int, unclassified int)
language plpgsql
as $$
begin
  update product_info_master p
  set internal_category = coalesce(
        cw.internal_category,
        -- A joined value names several categories at once, so splitting it
        -- yields a fragment; leave it unclassified instead.
        case when p.internal_category_raw like '%|%' then null
             else nullif(btrim(split_part(p.internal_category_raw, ';', 1)), '') end),
      internal_item_type = coalesce(
        cw.internal_item_type,
        case when p.internal_category_raw like '%|%' then null
             else nullif(btrim(split_part(p.internal_category_raw, ';', 2)), '') end),
      updated_at = now()
  from product_info_master src
  left join category_crosswalk cw
         on cw.alias_source = 'WEBSITE_CATEGORY'
        and cw.active
        and cw.alias_value = src.internal_category_raw
  where src.id = p.id;

  -- Bundle-only second pass: a confirmed bundle master still unclassified,
  -- OR classified with a single-piece item_type borrowed from the split,
  -- gets its own "<Department> Set" item_type instead.
  update product_info_master p
  set internal_item_type = case p.internal_category
        when 'Bedroom'  then 'Bedroom Set'
        when 'Dining'   then 'Dining Sets'  -- plural, matches the website's own pre-existing "Dining Sets" label
        when 'Seating'  then 'Living Room Set'
        when 'Youth'    then 'Youth Bedroom Set'
        when 'Office'   then 'Office Set'
        when 'Mattress' then 'Mattress Set'
        else null
      end,
      updated_at = now()
  where p.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress')
    and (
      p.internal_item_type is null
      or p.internal_item_type in (
        'Sectionals', 'Sofas', 'Recliners', 'Chairs', 'Ottomans & Benches',
        'Love Seats', 'Chaises', 'Accent Chairs', 'Mattresses'
      )
    )
    and exists (
      select 1 from product_relations pr
      where pr.parent_product_id = p.id and pr.relation_type = 'COMPONENT'
    );

  return query
  select
    count(*) filter (where pim.internal_item_type is not null)::int,
    count(*) filter (where pim.internal_category is not null
                       and pim.internal_item_type is null)::int,
    count(*) filter (where pim.internal_category is null)::int
  from product_info_master pim;
end;
$$;

revoke all on function derive_product_taxonomy() from public, anon, authenticated;
grant execute on function derive_product_taxonomy() to service_role;


-- -------------------------------------------------------------
-- Backfill now, for every bundle master that already has components -
-- both halves, one time, so this migration takes effect immediately
-- instead of waiting for the next catalog/bundle import.
-- -------------------------------------------------------------
select derive_product_taxonomy();
select wf0_refresh_bundle_components(null);
