-- =============================================================
-- 193_not_selling_points.sql · Category preferences get a "not selling points" list
--
-- Hints that keep the AI from presenting an ordinary / weak attribute as a selling point, for example
-- "LVL, MDF, No Veneer should not be used as selling points". One entry per line, inherited like the guidance (ALL first);
-- it goes into the preference JSON as not_selling_points, with one sentence added to how_to_use.
-- Also in the draft/publish document, the saver, and (through fp_draft_sync_functions) the test copy.
-- =============================================================
alter table public.taxonomy_preferences   add column if not exists not_selling_points text not null default '';
alter table fp_draft.taxonomy_preferences add column if not exists not_selling_points text not null default '';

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
    select f.key as prio, e.value #>> '{}' as x, k.lvl, e.ord
    from kept k, jsonb_each(k.features) f, jsonb_array_elements(f.value) with ordinality e(value, ord)
    where jsonb_typeof(f.value) = 'array'
  ),
  fd as (select distinct on (lower(x)) prio, x, lvl, ord from feats order by lower(x), lvl, prio, ord),
  pf as (select jsonb_object_agg(prio, arr) as j from
           (select prio, jsonb_agg(x order by lvl, ord) as arr from fd group by prio) s),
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
      'how_to_use', 'Only use a point when the product info confirms it. Write P1 points first. "A ≠ B" means keep A and B apart; "(meaning: ...)" explains a term.'
        || case when nsp.j is not null then ' Never present anything in not_selling_points as a selling point or highlight; mention it only when needed to describe the product accurately.' else '' end,
      'category_guidance', gd.j,
      'preferred_features', pf.j,
      'preferred_keywords', kw.j,
      'not_selling_points', nsp.j,
      'compliance_rules', cr.j)))
  end
  from pf, kw, cr, gd, nsp
$function$;

CREATE OR REPLACE FUNCTION public.field_prompts_save(p_changes jsonb, p_by text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'fp_draft', 'public'
AS $function$
declare
  n_rules int := 0; n_deleted int := 0; n_sel int := 0; n_voice int := 0; n_pref int := 0; c int;
  r jsonb;
begin
  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'rules', '[]'::jsonb)) loop
    if jsonb_typeof(r -> 'settings') <> 'object' then
      raise exception 'rules: settings must be an object';
    end if;
    if r ->> 'item_type' is not null and r ->> 'category' is null then
      raise exception 'rules: an item type needs a category';
    end if;
    if r -> 'settings' = '{}'::jsonb then
      delete from field_prompt_rules
       where coalesce(marketplace_code, '') = coalesce(r ->> 'marketplace_code', '')
         and coalesce(category, '') = coalesce(r ->> 'category', '')
         and coalesce(item_type, '') = coalesce(r ->> 'item_type', '')
         and field = r ->> 'field';
      get diagnostics c = row_count; n_deleted := n_deleted + c;
    else
      insert into field_prompt_rules (marketplace_code, category, item_type, field, settings, updated_by)
      values (r ->> 'marketplace_code', r ->> 'category', r ->> 'item_type', r ->> 'field', r -> 'settings', p_by)
      on conflict ((coalesce(marketplace_code, '')), (coalesce(category, '')), (coalesce(item_type, '')), field)
      do update set settings = excluded.settings, updated_at = now(), updated_by = excluded.updated_by;
      n_rules := n_rules + 1;
    end if;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'selection', '[]'::jsonb)) loop
    insert into marketplace_selection_rules (marketplace_code, rules, updated_by)
    values (coalesce(r ->> 'marketplace_code', ''), coalesce(r ->> 'rules', ''), p_by)
    on conflict (marketplace_code) do update set rules = excluded.rules, updated_at = now(), updated_by = excluded.updated_by;
    n_sel := n_sel + 1;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'voices', '[]'::jsonb)) loop
    insert into marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style, updated_by)
    select coalesce(r ->> 'marketplace_code', ''), coalesce(x.brand, ''), coalesce(x.goal, ''),
           coalesce(x.shopper, '{}'), coalesce(x.rewards, '{}'), coalesce(x.emphasize, '{}'), coalesce(x.sound, '{}'),
           coalesce(x.rules, '{}'), coalesce(x.writing_style, ''), p_by
    from jsonb_to_record(r) as x(brand text, goal text, shopper text[], rewards text[], emphasize text[], sound text[],
                                 rules text[], writing_style text)
    on conflict (marketplace_code) do update set
      brand = excluded.brand, goal = excluded.goal, shopper = excluded.shopper, rewards = excluded.rewards,
      emphasize = excluded.emphasize, sound = excluded.sound, rules = excluded.rules,
      writing_style = excluded.writing_style, updated_at = now(), updated_by = excluded.updated_by;
    n_voice := n_voice + 1;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'preferences', '[]'::jsonb)) loop
    if coalesce((r ->> 'delete')::boolean, false) then
      delete from taxonomy_preferences
       where coalesce(category, '') = coalesce(r ->> 'category', '') and coalesce(item_type, '') = coalesce(r ->> 'item_type', '');
    else
      insert into taxonomy_preferences (category, item_type, features, keywords, inherit, guidance, not_selling_points, updated_by)
      select r ->> 'category', r ->> 'item_type', coalesce(r -> 'features', '{}'::jsonb),
             coalesce(x.keywords, '{}'), coalesce((r ->> 'inherit')::boolean, true), coalesce(r ->> 'guidance', ''), coalesce(r ->> 'not_selling_points', ''), p_by
      from jsonb_to_record(r) as x(keywords text[])
      on conflict ((coalesce(category, '')), (coalesce(item_type, ''))) do update set
        features = excluded.features, keywords = excluded.keywords, inherit = excluded.inherit,
        guidance = excluded.guidance, not_selling_points = excluded.not_selling_points, updated_at = now(), updated_by = excluded.updated_by;
    end if;
    n_pref := n_pref + 1;
  end loop;

  return jsonb_build_object('rules', n_rules, 'rules_deleted', n_deleted, 'selection', n_sel, 'voices', n_voice, 'preferences', n_pref);
end
$function$;

CREATE OR REPLACE FUNCTION public.field_prompts_doc(p_source text DEFAULT 'live'::text, p_scope text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare s text := case when p_source = 'draft' then 'fp_draft' else 'public' end; r jsonb;
begin
  execute format($f$
    select jsonb_build_object(
      'rules', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'category', category,
                 'item_type', item_type, 'field', field, 'settings', settings)
                 order by coalesce(marketplace_code, ''), coalesce(category, ''), coalesce(item_type, ''), field)
               from %1$I.field_prompt_rules where (%2$L::text is null or coalesce(marketplace_code, 'shared') = %2$L)), '[]'::jsonb),
      'selection', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'rules', rules)
                 order by marketplace_code) from %1$I.marketplace_selection_rules
                 where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)), '[]'::jsonb),
      'voices', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'brand', brand, 'goal', goal,
                 'shopper', shopper, 'rewards', rewards, 'emphasize', emphasize, 'sound', sound, 'rules', rules,
                 'writing_style', writing_style) order by marketplace_code) from %1$I.marketplace_brand_voice
                 where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)), '[]'::jsonb),
      'preferences', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'item_type', item_type,
                 'features', features, 'keywords', keywords, 'inherit', inherit, 'guidance', guidance, 'not_selling_points', not_selling_points)
                 order by coalesce(category, ''), coalesce(item_type, '')) from %1$I.taxonomy_preferences
                 where (%2$L::text is null or %2$L = 'shared')), '[]'::jsonb))
  $f$, s, p_scope) into r;
  return r;
end
$function$;

CREATE OR REPLACE FUNCTION public.field_prompts_apply_doc(p_doc jsonb, p_target text, p_by text, p_scope text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
declare s text := case when p_target = 'draft' then 'fp_draft' else 'public' end;
begin
  execute format($f$delete from %1$I.field_prompt_rules where (%2$L::text is null or coalesce(marketplace_code, 'shared') = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.field_prompt_rules (marketplace_code, category, item_type, field, settings, updated_by)
    select marketplace_code, category, item_type, field, settings, %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'rules') as x(marketplace_code text, category text, item_type text, field text, settings jsonb)$f$,
    s, p_by, p_doc::text);
  execute format($f$delete from %1$I.marketplace_selection_rules
    where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.marketplace_selection_rules (marketplace_code, rules, updated_by)
    select marketplace_code, rules, %2$L from jsonb_to_recordset(%3$L::jsonb -> 'selection') as x(marketplace_code text, rules text)$f$,
    s, p_by, p_doc::text);
  execute format($f$delete from %1$I.marketplace_brand_voice
    where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style, updated_by)
    select marketplace_code, coalesce(brand, ''), coalesce(goal, ''), coalesce(shopper, '{}'), coalesce(rewards, '{}'),
           coalesce(emphasize, '{}'), coalesce(sound, '{}'), coalesce(rules, '{}'), coalesce(writing_style, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'voices') as x(marketplace_code text, brand text, goal text, shopper text[], rewards text[],
         emphasize text[], sound text[], rules text[], writing_style text)$f$, s, p_by, p_doc::text);
  execute format($f$delete from %1$I.taxonomy_preferences where (%2$L::text is null or %2$L = 'shared')$f$, s, p_scope);
  execute format($f$insert into %1$I.taxonomy_preferences (category, item_type, features, keywords, inherit, guidance, not_selling_points, updated_by)
    select category, item_type, coalesce(features, '{}'::jsonb), coalesce(keywords, '{}'), coalesce(inherit, true), coalesce(guidance, ''), coalesce(not_selling_points, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'preferences') as x(category text, item_type text, features jsonb, keywords text[], inherit boolean, guidance text, not_selling_points text)$f$,
    s, p_by, p_doc::text);
end
$function$;

select fp_draft_sync_functions();
notify pgrst, 'reload schema';
