-- =============================================================
-- 142_selection_rules.sql · Selection rules per marketplace; writing style in brand voice; category guidance
--
-- The field prompts are now built from modules instead of the old ROLE / GLOBAL SELECTION / REFERENCE sections:
--   Call 1 (plan)   selection rules (marketplace)  + set rules (set item-type cells)  + the field's own selection
--                   section  + category preference JSON
--   Call 2 (write)  brand voice (marketplace)      + set copy rules (set cells)        + the field's own writing
--                   section  + category preference JSON
--   1-call fields   selection rules + brand voice + the field's own prompt + preference JSON
--
--   marketplace_selection_rules   one row per marketplace; '' = general. The general text comes first, then the
--                                 marketplace's own (both are used, unlike brand voice where empty items fall back)
--   marketplace_brand_voice       + writing_style: free-text writing rules (e.g. Wholesale's content flow)
--   taxonomy_preferences          + guidance: free-text category priorities (e.g. "Functional seating: lead with
--                                 the mechanism"); added to the preference JSON as category_guidance, ALL first
--
-- wf2_field_context returns selection_rules beside brand_voice. Which marketplace's rules: the '*' setting
-- selection_rules (a code, or false), otherwise the batch's marketplace (or the one it borrows with rules_from),
-- then its parent.
-- =============================================================

create table if not exists marketplace_selection_rules (
  marketplace_code text primary key,            -- '' = general (every marketplace)
  rules            text not null default '',
  notes            text,
  updated_at       timestamptz not null default now(),
  updated_by       text
);
alter table marketplace_selection_rules enable row level security;

alter table marketplace_brand_voice add column if not exists writing_style text not null default '';
alter table taxonomy_preferences    add column if not exists guidance      text not null default '';

create or replace function selection_rules_text(p_marketplace_code text)
returns text
language sql
stable
as $$
  select nullif(concat_ws(e'\n\n',
           nullif(btrim((select rules from marketplace_selection_rules where marketplace_code = '')), ''),
           case when coalesce(p_marketplace_code, '') <> '' then
             nullif(btrim((select rules from marketplace_selection_rules where marketplace_code = p_marketplace_code)), '') end
         ), '')
$$;

-- Brand voice text, now with the writing style block at the end.
create or replace function brand_voice_text(p_marketplace_code text)
returns text
language sql
stable
as $$
  with g as (select * from marketplace_brand_voice where marketplace_code = ''),
       m as (select * from marketplace_brand_voice where marketplace_code = coalesce(p_marketplace_code, '')),
       v as (
         select nullif(coalesce(nullif(m.brand, ''), g.brand), '') as brand,
                nullif(coalesce(nullif(m.goal, ''), g.goal), '')    as goal,
                coalesce(nullif(m.shopper, '{}'),   g.shopper)   as shopper,
                coalesce(nullif(m.rewards, '{}'),   g.rewards)   as rewards,
                coalesce(nullif(m.emphasize, '{}'), g.emphasize) as emphasize,
                coalesce(nullif(m.sound, '{}'),     g.sound)     as sound,
                coalesce(nullif(m.rules, '{}'),     g.rules)     as rules,
                nullif(btrim(coalesce(nullif(m.writing_style, ''), g.writing_style)), '') as writing_style
         from (select 1) one left join g on true left join m on true
       )
  select nullif(concat_ws(e'\n',
           'Brand voice:',
           'Brand: '     || brand,
           'Shopper: '   || nullif(array_to_string(shopper, '; '), ''),
           'Goal: '      || goal,
           'Rewards: '   || nullif(array_to_string(rewards, '; '), ''),
           'Emphasize: ' || nullif(array_to_string(emphasize, '; '), ''),
           'Sound: '     || nullif(array_to_string(sound, '; '), ''),
           'Rules: '     || nullif(array_to_string(rules, '; '), ''),
           e'\nWriting style:\n' || writing_style), 'Brand voice:')
  from v
$$;

-- Preference JSON, now with the categories' free-text guidance (ALL first, then category, then item type).
create or replace function taxonomy_preference_json(p_category text, p_item_type text)
returns jsonb
language sql
stable
as $$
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
  cr as (
    select jsonb_agg(c.topic || ': ' || c.rule order by c.topic) as j
    from compliance_rules c
    where c.active
      and (c.applies_to = '{}' or p_category = any (c.applies_to)
           or (p_category || ' | ' || p_item_type) = any (c.applies_to))
  )
  select case when pf.j is null and kw.j is null and cr.j is null and gd.j is null then null else
    jsonb_build_object('taxonomy_preference', jsonb_strip_nulls(jsonb_build_object(
      'category',  coalesce(p_category, 'ALL'),
      'item_type', coalesce(p_item_type, 'ALL'),
      'how_to_use', 'Only use a point when the product info confirms it. Write P1 points first. "A ≠ B" means keep A and B apart; "(meaning: ...)" explains a term.',
      'category_guidance', gd.j,
      'preferred_features', pf.j,
      'preferred_keywords', kw.j,
      'compliance_rules', cr.j)))
  end
  from pf, kw, cr, gd
$$;

create or replace function wf2_field_context(p_batch_id uuid, p_item_ids uuid[])
returns jsonb
language sql
stable
as $$
  with b0 as (
    select m.id as marketplace_id, m.marketplace_code, pm.marketplace_code as parent_code
    from batches bt
    join marketplaces m on m.id = bt.marketplace_id
    left join marketplaces pm on pm.id = m.parent_marketplace_id
    where bt.id = p_batch_id
  ),
  it0 as (
    select bi.id, bi.product_id, p.internal_category, p.internal_item_type, p.collection_name,
           field_rules_resolve(b0.marketplace_code, p.internal_category, p.internal_item_type) as own
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    cross join b0
    where bi.batch_id = p_batch_id and bi.id = any (p_item_ids)
  ),
  it as (
    select it0.*,
           coalesce(src.marketplace_code, b0.marketplace_code) as eff_code,
           coalesce(src.id, b0.marketplace_id)                  as eff_marketplace_id,
           case when src.marketplace_code is null then b0.parent_code else spm.marketplace_code end as eff_parent,
           case when src.marketplace_code is null then it0.own
                else field_rules_resolve(src.marketplace_code, it0.internal_category, it0.internal_item_type) end as cfg
    from it0
    cross join b0
    left join marketplaces src on src.marketplace_code = it0.own #>> '{fields,*,rules_from}'
    left join marketplaces spm on spm.id = src.parent_marketplace_id
  ),
  mods as (
    select it.id,
           case
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'boolean'
                  and not (it.cfg #>> '{fields,*,brand_voice}')::boolean then null
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'string'
                  then brand_voice_text(it.cfg #>> '{fields,*,brand_voice}')
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.eff_code)
                  then brand_voice_text(it.eff_code)
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.eff_parent)
                  then brand_voice_text(it.eff_parent)
             else brand_voice_text('')
           end as voice,
           case
             when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'boolean'
                  and not (it.cfg #>> '{fields,*,selection_rules}')::boolean then null
             when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'string'
                  then selection_rules_text(it.cfg #>> '{fields,*,selection_rules}')
             when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.eff_code)
                  then selection_rules_text(it.eff_code)
             when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.eff_parent)
                  then selection_rules_text(it.eff_parent)
             else selection_rules_text('')
           end as selection
    from it
  )
  select coalesce(jsonb_object_agg(it.id, jsonb_build_object(
           'category',  it.internal_category,
           'item_type', it.internal_item_type,
           'config',    it.cfg,
           'rules_from', case when it.eff_code <> (select marketplace_code from b0) then it.eff_code end,
           'brand_voice', mods.voice,
           'selection_rules', mods.selection,
           'taxonomy_preference', taxonomy_preference_json(it.internal_category, it.internal_item_type),
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(to_jsonb(v) || jsonb_build_object('marketplace_collection_name',
                                     to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                              where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
           'attributes', coalesce(f.attributes, '{}'::jsonb)
         )), '{}'::jsonb)
  from it
  join mods on mods.id = it.id
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.eff_marketplace_id and cmn.final_name is not null
  where coalesce((it.own #>> '{fields,*,use_field_prompts}')::boolean, false)
    and exists (
    select 1 from jsonb_each(it.cfg -> 'fields') fe
    where fe.key not in ('*', 'plan') and coalesce((fe.value ->> 'enabled')::boolean, true)
  )
$$;

revoke all on table marketplace_selection_rules from public, anon, authenticated;
revoke all on function selection_rules_text(text) from public, anon, authenticated;
revoke all on function brand_voice_text(text) from public, anon, authenticated;
revoke all on function taxonomy_preference_json(text, text) from public, anon, authenticated;
revoke all on function wf2_field_context(uuid, uuid[]) from public, anon, authenticated;
grant all on table marketplace_selection_rules to service_role;
grant execute on function selection_rules_text(text) to service_role;
grant execute on function brand_voice_text(text) to service_role;
grant execute on function taxonomy_preference_json(text, text) to service_role;
grant execute on function wf2_field_context(uuid, uuid[]) to service_role;
