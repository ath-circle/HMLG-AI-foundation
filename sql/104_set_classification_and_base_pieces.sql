-- =============================================================
-- 104_set_classification_and_base_pieces.sql
--
-- Two things, both about product_info_master rows that carry a "Set" label:
--
-- A. WHAT COUNTS AS A SET (item type, which is what a prompt's Scope picks).
--    sql/88 labelled every row that has COMPONENT children "<Department> Set".
--    Checked against the data (2026-10-14), that lumped three different things
--    together:
--      - real sets          "5pc Set (QB+NS+DR+MR+CH)", "2pc Set (Sofa+Love)"
--      - sectionals         "(5)5-Piece Modular Sectional ..." - ONE sofa built
--                           from modules; its components are modules
--      - carton-prefixed singles "(4) Twin Bunk Bed with Twin Trundle" - the
--                           "(N)" is a carton count, the item is one product
--    and the website crosswalk maps its "all categories" listing
--    ("Bedroom;Chests | Bedroom;Dressers | ...") straight to a Set label, so
--    single pieces (a Night Stand, a Mirror, a platform bed) carried one too.
--    A prompt scoped to "Bedroom Set" therefore also caught single pieces.
--
--    Now:
--      real set (has components, not a sectional, not "(N) ..." unless it
--        says "set"/"pc")            -> "<Department> Set"  (unchanged)
--      sectional with components     -> "Sectional Set"     (new, own type)
--      one-SKU dining pack, no components ("6-Piece Pack Dinette Set")
--                                    -> "Dining Set Packs"  (new, own type)
--      everything else               -> the type the website category itself
--                                       gives it, or NULL (falls to the
--                                       "ALL" prompt) - never a Set label
--    "Sectional Set" and "Dining Set Packs" are deliberately NOT "...Set"
--    labels a SET prompt scopes: tick them in Scope only if you want them.
--
--    The rule lives in apply_bundle_set_labels(); derive_product_taxonomy()
--    calls it for every row (catalog upload), wf0_import_bundle() calls it
--    for just the masters the Bundle sheet touched - so a Bundle upload no
--    longer waits for the next catalog upload to be labelled.
--
-- B. THE FIRST PIECE OF A "-1*N" SET. For Bedroom / Dining / Youth sets the
--    master model ("1355-1*9", "5599-71*7") stands for the whole set but its
--    Bundle rows list only the OTHER pieces (night stand, dresser, mirror,
--    chest / side chairs), so bundle_components was one piece short: the
--    bed / table was missing. That piece exists as its own row, model
--    "<root>*" ("1355-1*" = "(3) Queen Bed"), with size, features and a
--    description. link_bundle_base_pieces() adds it as a COMPONENT (qty 1)
--    when the description's piece count is exactly one more than the linked
--    quantity, and refreshes bundle_components. wf0_import_bundle() runs it
--    for the masters it touches.
-- =============================================================

create or replace function bundle_is_sectional(p_description text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_description, '') ~* 'sectional'
$$;

-- "Real set" = not a sectional, and either not carton-prefixed or it says set / Npc
-- (e.g. "(5) 5pc Set California King Wall Platform Bed (CKB+2NS+2NS-P)").
create or replace function bundle_is_real_set(p_description text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_description, '') !~* 'sectional'
     and (coalesce(p_description, '') !~ '^\s*\(\d+\)'
          or coalesce(p_description, '') ~* '\mset\M|\d\s*-?\s*pc')
$$;

create or replace function apply_bundle_set_labels(p_ids uuid[] default null)
returns int
language plpgsql
as $$
declare
  v_changed int;
begin
  with base as (
    select p.id,
           p.internal_category as dept,
           p.description,
           exists (select 1 from product_relations r
                    where r.parent_product_id = p.id and r.relation_type = 'COMPONENT') as has_comp,
           -- what derive_product_taxonomy()'s first pass gives this row
           coalesce(cw.internal_item_type,
                    case when p.internal_category_raw like '%|%' then null
                         else nullif(btrim(split_part(p.internal_category_raw, ';', 2)), '') end) as first_pass
      from product_info_master p
      left join category_crosswalk cw
             on cw.alias_source = 'WEBSITE_CATEGORY'
            and cw.active
            and cw.alias_value = p.internal_category_raw
     where p.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress')
       and (p_ids is null or p.id = any (p_ids))
  ), decided as (
    select b.id,
           case
             when b.has_comp and b.dept = 'Seating' and bundle_is_sectional(b.description)
               then 'Sectional Set'
             when b.has_comp and bundle_is_real_set(b.description)
               then bundle_department_set_label(b.dept)
             when not b.has_comp and b.first_pass = 'Dining Sets'
                  and coalesce(b.description, '') ~* '\mset\M|\mpack\M|\d\s*-?\s*pc|piece'
                  and coalesce(b.description, '') !~ '^\s*\(\d+\)'
               then 'Dining Set Packs'
             when b.first_pass is not null
                  and b.first_pass not in ('Bedroom Set', 'Dining Sets', 'Living Room Set',
                                           'Youth Bedroom Set', 'Office Set', 'Mattress Set')
               then b.first_pass
             else null
           end as new_type
      from base b
  )
  update product_info_master p
     set internal_item_type = d.new_type,
         updated_at = now()
    from decided d
   where d.id = p.id
     and p.internal_item_type is distinct from d.new_type;
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$$;

revoke all on function apply_bundle_set_labels(uuid[]) from public, anon, authenticated;
grant execute on function apply_bundle_set_labels(uuid[]) to service_role;


create or replace function link_bundle_base_pieces(p_ids uuid[] default null)
returns int
language plpgsql
as $$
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

  if v_ids is not null then
    perform wf0_refresh_bundle_components(v_ids);
  end if;
  return coalesce(array_length(v_ids, 1), 0);
end;
$$;

revoke all on function link_bundle_base_pieces(uuid[]) from public, anon, authenticated;
grant execute on function link_bundle_base_pieces(uuid[]) to service_role;


-- derive_product_taxonomy(): same first pass; the bundle pass is now the rule above.
create or replace function derive_product_taxonomy()
returns table (classified int, room_level_only int, unclassified int)
language plpgsql
as $$
begin
  update product_info_master p
  set internal_category = coalesce(
        cw.internal_category,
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

  perform apply_bundle_set_labels(null);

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


-- wf0_import_bundle(): as sql/88, plus - for the masters this file touches only -
-- link the first piece and apply the label rule (no full-table recompute: that
-- is what hits PostgREST's 8s ceiling, see sql/90).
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
  v_affected        uuid[];
  v_base_linked     int := 0;
  v_labels_changed  int := 0;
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

  select array_agg(distinct pp.id) into v_affected
  from tmp_bundle_rows t
  join product_info_master pp on pp.model_number = t.master;

  v_refresh := wf0_refresh_bundle_components(v_affected);
  v_base_linked := link_bundle_base_pieces(v_affected);
  v_labels_changed := apply_bundle_set_labels(v_affected);

  return jsonb_build_object(
    'source_file_id',   v_source_file_id,
    'rows_in_file',      v_total_rows,
    'relations_written', v_written,
    'masters_not_found',  v_missing_master,
    'singles_not_found',  v_missing_single,
    'bundle_components_refresh', v_refresh,
    'base_pieces_linked', v_base_linked,
    'set_labels_changed', v_labels_changed
  );
end;
$$;

revoke all on function wf0_import_bundle(jsonb, text, text) from public, anon, authenticated;
grant execute on function wf0_import_bundle(jsonb, text, text) to service_role;


-- One-time fix for what is already in the table: link the missing first pieces,
-- then re-derive (which applies the new label rule to every row).
select link_bundle_base_pieces(null);
select derive_product_taxonomy();
