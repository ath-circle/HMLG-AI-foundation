-- =============================================================
-- 194_ordered_preferred_features.sql · Category preferences: preferred features are ONE ordered list (no P1 / P2 / P3)
--
-- features is now {"points": [..]}: the order is the priority, first = most important. A more specific level
-- (item type > category > ALL) comes before the levels above it; duplicates keep the most specific one. The old
-- {"P1": [..], "P2": [..]} shape is still read (P1, then P2, then P3 after the points), so rolling back to an older
-- version keeps working. preferred_features in the JSON is now an array.
-- The ALL row's "No Assembly" feature becomes a rule in the ALL guidance: no assembly -> the last bullet; assembly needed
-- -> mentioned briefly in the description. The change is recorded as a new version of 'shared'.
-- =============================================================
CREATE OR REPLACE FUNCTION public.taxonomy_preference_json(p_category text, p_item_type text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  with chain as (
    select p.*, case when p.item_type is not null then 2 when p.category is not null then 1 else 0 end as lvl
    from taxonomy_preferences p
    where (p.category is null or p.category = p_category)
      and (p.item_type is null or (p.item_type = p_item_type and p.category = p_category))
  ),
  kept as (
    select * from chain
    where lvl >= coalesce((select max(lvl) from chain where not inherit), 0)
  ),
  feats as (
    select e.value #>> '{}' as x, k.lvl, case when f.key = 'points' then 0 else 1 end as kr, f.key as prio, e.ord
    from kept k, jsonb_each(k.features) f, jsonb_array_elements(f.value) with ordinality e(value, ord)
    where jsonb_typeof(f.value) = 'array'
  ),
  fd as (select distinct on (lower(x)) x, lvl, kr, prio, ord from feats order by lower(x), lvl desc, kr, prio, ord),
  pf as (select jsonb_agg(x order by lvl desc, kr, prio, ord) as j from fd),
  kws as (
    select u.x, k.lvl, u.ord from kept k, unnest(k.keywords) with ordinality u(x, ord)
  ),
  kd as (select distinct on (lower(x)) x, lvl, ord from kws order by lower(x), lvl, ord),
  kw as (select jsonb_agg(x order by lvl, ord) as j from kd),
  gd as (select jsonb_agg(btrim(guidance) order by lvl) as j from kept where btrim(guidance) <> ''),
  nsp as (
    select jsonb_agg(l.x order by l.lvl, l.ord) as j from (
      select distinct on (lower(t.x)) t.x, t.lvl, t.ord from (
        select btrim(u.x) as x, k.lvl, u.ord from kept k,
          regexp_split_to_table(k.not_selling_points, E'\n') with ordinality u(x, ord)
        where btrim(k.not_selling_points) <> ''
      ) t where t.x <> '' order by lower(t.x), t.lvl, t.ord
    ) l
  ),
  cr as (
    select jsonb_agg(c.topic || ': ' || c.rule order by c.topic) as j
    from compliance_rules c
    where c.active
      and (c.applies_to = '{}' or p_category = any (c.applies_to)
           or (p_category || ' | ' || p_item_type) = any (c.applies_to))
  )
  select case when pf.j is null and kw.j is null and cr.j is null and gd.j is null and nsp.j is null then null else
    jsonb_build_object('taxonomy_preference', jsonb_strip_nulls(jsonb_build_object(
      'category',  coalesce(p_category, 'ALL'),
      'item_type', coalesce(p_item_type, 'ALL'),
      'how_to_use', 'Only use a point when the product info confirms it. Points are listed from most to least important: lead with the earlier ones. "A ≠ B" means keep A and B apart; "(meaning: ...)" explains a term.'
        || case when nsp.j is not null then ' Never present anything in not_selling_points as a selling point or highlight; mention it only when needed to describe the product accurately.' else '' end,
      'category_guidance', gd.j,
      'preferred_features', pf.j,
      'preferred_keywords', kw.j,
      'not_selling_points', nsp.j,
      'compliance_rules', cr.j)))
  end
  from pf, kw, cr, gd, nsp
$function$;

update public.taxonomy_preferences set features = jsonb_build_object('points', coalesce((
    select jsonb_agg(e.value order by pr.key, e.ord)
    from jsonb_each(features) pr, jsonb_array_elements(pr.value) with ordinality e(value, ord)
    where jsonb_typeof(pr.value) = 'array' and lower(e.value #>> '{}') <> 'no assembly'), '[]'::jsonb))
  where not features ? 'points';
update fp_draft.taxonomy_preferences set features = jsonb_build_object('points', coalesce((
    select jsonb_agg(e.value order by pr.key, e.ord)
    from jsonb_each(features) pr, jsonb_array_elements(pr.value) with ordinality e(value, ord)
    where jsonb_typeof(pr.value) = 'array' and lower(e.value #>> '{}') <> 'no assembly'), '[]'::jsonb))
  where not features ? 'points';

update public.taxonomy_preferences   set guidance = 'Assembly: if the product needs no assembly (No Assembly), make it the LAST bullet. If assembly is required, mention it only briefly in the description; do not make it a bullet or a highlight.' where category is null and item_type is null and btrim(guidance) = '';
update fp_draft.taxonomy_preferences set guidance = 'Assembly: if the product needs no assembly (No Assembly), make it the LAST bullet. If assembly is required, mention it only briefly in the description; do not make it a bullet or a highlight.' where category is null and item_type is null and btrim(guidance) = '';

-- the published shared rules changed: record them as the next shared version
insert into field_prompt_scope_versions (scope, version, kind, note, doc, published_by)
select 'shared', (select max(version) + 1 from field_prompt_scope_versions where scope = 'shared'), 'publish',
       'Preferred features are one ordered list (no P1/P2/P3); assembly rule in the ALL guidance', field_prompts_doc('live', 'shared'), 'system';

select fp_draft_sync_functions();
notify pgrst, 'reload schema';
