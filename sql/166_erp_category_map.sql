-- =============================================================
-- 166_erp_category_map.sql · The rules that turn an ERP category into a PIM category and item type, as rows
--
-- erp_category_map holds them (replacing category_crosswalk and the set rules written into
-- apply_bundle_set_labels). Resolution for one product, by erp_taxonomy_resolve():
--   phase 1  the ERP "Categories" text (internal_category_raw) -> category / item type. A row with the exact text wins;
--            otherwise the text is split at ";" (left = category, right = item type; a text joined with "|" gives none).
--   phase 2  refine the phase-1 result using the product's own facts, first matching row by priority:
--            match_category_in (category in the list, null = any), match_item_type_regex (the phase-1 item type),
--            requires_components (has / has no COMPONENT relations), description_regex / description_not_regex.
--            result_item_type may use \1 for the part of the item type that match_item_type_regex captured.
--   no phase-2 row matches  ->  item type "Other" (a product with a category), null when there is no category.
--
-- This migration only creates the table, the rows and the resolver, and a diff against the current taxonomy;
-- nothing switches yet (sql/167 does, once the diff is empty).
-- =============================================================

create table erp_category_map (
  id                   uuid primary key default gen_random_uuid(),
  phase                int  not null check (phase in (1, 2)),
  priority             int  not null default 100,
  active               boolean not null default true,

  match_erp_category   text,       -- phase 1: the exact ERP Categories text
  match_category_in     text[],     -- phase 2: category must be one of these (null = any)
  match_item_type_regex text,      -- phase 2: regex on the phase-1 item type
  requires_components  boolean,    -- phase 2: true = has components, false = has none, null = either
  description_regex    text,       -- phase 2: the description must match (case-insensitive)
  description_not_regex text,      -- phase 2: the description must not match

  result_category      text,       -- phase 1 only (null keeps the split result)
  result_item_type     text not null,
  note                 text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint ck_ecm_p1 check (phase <> 1 or match_erp_category is not null)
);
create unique index uk_ecm_p1 on erp_category_map(match_erp_category) where phase = 1 and active;
create trigger trg_ecm_updated before update on erp_category_map for each row execute function set_updated_at();
comment on table erp_category_map is 'ERP category -> PIM category / item type rules (phase 1: by the ERP text, phase 2: refine by components and description). See erp_taxonomy_resolve().';

alter table erp_category_map enable row level security;
revoke all on erp_category_map from public, anon, authenticated;
grant all on erp_category_map to service_role;

insert into erp_category_map (phase, priority, match_erp_category, result_category, result_item_type, note)
select 1, 10, v.t, v.c, v.i, v.n from (values
  ('Bedroom;Chests | Bedroom;Dresser Mirrors | Bedroom;Dressers | Bedroom;Full Beds | Bedroom;Headboards | Bedroom;King Beds | Bedroom;Media Chests | Bedroom;Night Stands | Bedroom;Queen Beds | Bedroom;Stools & Benches | Bedroom;Vanity Dressers & Mirrors', 'Bedroom', 'Bedroom Set', 'Bundle master whose raw category unions every component''s own category instead of naming the set itself'),
  ('Bedroom;Full Beds', 'Bedroom', 'Beds', 'Size variant of the same product'),
  ('Bedroom;King Beds', 'Bedroom', 'Beds', 'Size variant of the same product'),
  ('Bedroom;Queen Beds', 'Bedroom', 'Beds', 'Size variant of the same product'),
  ('Mattress;California King Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Mattress;Eastern King Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Mattress;Full Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Mattress;Queen Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Mattress;Twin Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Mattress;Twin XL Mattresses', 'Mattress', 'Mattresses', 'Size variant of the same product'),
  ('Seating;Accent Chairs | Seating;Chairs | Seating;Chaises | Seating;Futons & Click-Clacks | Seating;Lift Chairs | Seating;Love Seats | Seating;Ottomans & Benches | Seating;Recliners | Seating;Sectionals | Seating;Settees | Seating;Sofas', 'Seating', 'Living Room Set', 'Bundle master (modular sectional) whose raw category unions every component''s own category instead of naming the set itself'),
  ('Youth;Full Beds', 'Youth', 'Beds', 'Size variant of the same product'),
  ('Youth;Twin Beds', 'Youth', 'Beds', 'Size variant of the same product')
) as v(t, c, i, n);

insert into erp_category_map (phase, priority, match_category_in, match_item_type_regex, requires_components, description_regex, description_not_regex, result_item_type, note)
select 2, v.pri, v.cats, v.itre, v.comps, v.dre, v.dnre, v.res, v.note from (values
  (100, '{Seating}'::text[], null, true, 'sectional', null, 'Sectionals', 'a sectional with components is Sectionals (not a set)'),
  (201, '{Bedroom}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Bedroom Set', 'a set with components, description not starting with a carton count (N)'),
  (212, '{Bedroom}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Bedroom Set', 'a set with components whose description says set / Npc, even after a carton count'),
  (203, '{Dining}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Dining Sets', 'a set with components, description not starting with a carton count (N)'),
  (214, '{Dining}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Dining Sets', 'a set with components whose description says set / Npc, even after a carton count'),
  (205, '{Seating}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Living Room Set', 'a set with components, description not starting with a carton count (N)'),
  (216, '{Seating}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Living Room Set', 'a set with components whose description says set / Npc, even after a carton count'),
  (207, '{Youth}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Youth Bedroom Set', 'a set with components, description not starting with a carton count (N)'),
  (218, '{Youth}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Youth Bedroom Set', 'a set with components whose description says set / Npc, even after a carton count'),
  (209, '{Office}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Office Set', 'a set with components, description not starting with a carton count (N)'),
  (220, '{Office}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Office Set', 'a set with components whose description says set / Npc, even after a carton count'),
  (211, '{Mattress}'::text[], null, true, null, 'sectional|^\s*\(\d+\)', 'Mattress Set', 'a set with components, description not starting with a carton count (N)'),
  (222, '{Mattress}'::text[], null, true, '\mset\M|\d\s*-?\s*pc', 'sectional', 'Mattress Set', 'a set with components whose description says set / Npc, even after a carton count'),
  (313, '{Bedroom,Dining,Seating,Youth,Office,Mattress,Occasional}'::text[], '^(?!(?:Bedroom Set|Living Room Set|Youth Bedroom Set|Office Set|Mattress Set)$)(.*?)\s*[Ss][Ee][Tt][Ss]?$', false, '\mset\M|\mpack\M|\d\s*-?\s*pc|piece', '^\s*\(\d+\)', '\1 Set Packs', 'a one-SKU pack: the ERP type ends in Set(s), no components, description says set / pack / Npc'),
  (414, null::text[], '^(?!(?:Bedroom Set|Dining Sets|Living Room Set|Youth Bedroom Set|Office Set|Mattress Set)$)(.+)$', null, null, null, '\1', 'any other item type stays as the ERP says it')
) as v(pri, cats, itre, comps, dre, dnre, res, note);


create or replace function erp_taxonomy_resolve(p_ids uuid[] default null)
returns table (id uuid, category text, item_type text)
language sql
stable
as $$
  with base as (
    select p.id, p.description, p.internal_category_raw as raw,
           exists (select 1 from product_relations r where r.parent_product_id = p.id and r.relation_type = 'COMPONENT') as has_comp
    from product_info_master p
    where p_ids is null or p.id = any (p_ids)
  ), p1 as (
    select b.*,
           coalesce(o.result_category, case when b.raw like '%|%' then null else nullif(btrim(split_part(b.raw, ';', 1)), '') end) as fp_cat,
           coalesce(o.result_item_type, case when b.raw like '%|%' then null else nullif(btrim(split_part(b.raw, ';', 2)), '') end) as fp_item
    from base b
    left join lateral (select m.* from erp_category_map m
                        where m.active and m.phase = 1 and m.match_erp_category = b.raw
                        order by m.priority limit 1) o on true
  ), p2 as (
    select p1.id, p1.fp_cat, p1.fp_item, r.match_item_type_regex as re, r.result_item_type as res, (r.id is not null) as hit
    from p1
    left join lateral (
      select m.* from erp_category_map m
      where m.active and m.phase = 2
        and (m.match_category_in is null or p1.fp_cat = any (m.match_category_in))
        and (m.match_item_type_regex is null or (p1.fp_item is not null and p1.fp_item ~ m.match_item_type_regex))
        and (m.requires_components is null or m.requires_components = p1.has_comp)
        and (m.description_regex is null or coalesce(p1.description, '') ~* m.description_regex)
        and (m.description_not_regex is null or coalesce(p1.description, '') !~* m.description_not_regex)
      order by m.priority limit 1) r on true
  )
  select p2.id, p2.fp_cat,
         case when p2.hit then (case when p2.re is not null then regexp_replace(p2.fp_item, p2.re, p2.res) else p2.res end)
              when p2.fp_cat is not null then 'Other' end
  from p2;
$$;

-- what the current taxonomy would become: every product whose result differs (empty = nothing changes)
create or replace function erp_taxonomy_diff()
returns table (model_number text, current_category text, current_item_type text, new_category text, new_item_type text)
language sql
stable
as $$
  select p.model_number, p.internal_category, p.internal_item_type, x.category, x.item_type
  from product_info_master p
  join erp_taxonomy_resolve(null) x on x.id = p.id
  where p.internal_category is distinct from x.category or p.internal_item_type is distinct from x.item_type
  order by p.model_number;
$$;

revoke execute on function erp_taxonomy_resolve(uuid[]), erp_taxonomy_diff() from public, anon, authenticated;
grant execute on function erp_taxonomy_resolve(uuid[]), erp_taxonomy_diff() to service_role;
