-- =============================================================
-- 138_prompt_hints.sql · Brand voice, taxonomy preferences and compliance rules
--
-- The three parts of prompt_hints_final.xlsx that had no table (loaded by scripts/import_prompt_hints.py):
--
--   marketplace_brand_voice   one row per marketplace; marketplace_code '' = the general Homelegance voice.
--                             A list or text left empty on a marketplace falls back to the general row.
--                             Voice only: positioning, expression, emphasis. Lengths and counts stay in
--                             field_prompt_rules (sql/137).
--   taxonomy_preferences      one row per (category, item type); null = ALL. Lower levels ADD to the levels
--                             above (ALL → category → item type) unless the row says inherit = false.
--                             features = {"P1": [...], "P2": [...], "P3": [...]}; keywords = shopper phrases.
--                             item_type is free text on purpose: rows the live taxonomy does not have yet
--                             (e.g. "Queen Beds | Mattress") are kept and listed by v_taxonomy_preferences_unmatched.
--   compliance_rules          short rules the model must follow; applies_to holds 'Category' or
--                             'Category | Item type' entries, empty = every product.
--
-- Read by:
--   brand_voice_text(marketplace_code)              the text block put in front of every field prompt
--   taxonomy_preference_json(category, item_type)   the small JSON attached to Call 1 (null when nothing applies)
--
-- Nothing here changes generation yet: listing-api does not call these functions until it is wired up.
-- =============================================================

create table if not exists marketplace_brand_voice (
  marketplace_code text primary key,            -- '' = general (every marketplace)
  brand            text not null default '',
  goal             text not null default '',
  shopper          text[] not null default '{}',
  rewards          text[] not null default '{}',
  emphasize        text[] not null default '{}',
  sound            text[] not null default '{}',
  rules            text[] not null default '{}',
  notes            text,
  updated_at       timestamptz not null default now(),
  updated_by       text
);

create table if not exists taxonomy_preferences (
  id           uuid primary key default gen_random_uuid(),
  category     text,
  item_type    text,
  features     jsonb  not null default '{}'::jsonb,
  keywords     text[] not null default '{}',
  inherit      boolean not null default true,
  notes        text,
  updated_at   timestamptz not null default now(),
  updated_by   text,
  check (item_type is null or category is not null),
  check (jsonb_typeof(features) = 'object')
);
create unique index if not exists taxonomy_preferences_cell
  on taxonomy_preferences (coalesce(category, ''), coalesce(item_type, ''));

create table if not exists compliance_rules (
  id          uuid primary key default gen_random_uuid(),
  topic       text not null unique,
  rule        text not null,
  source      text,
  applies_to  text[] not null default '{}',     -- {'Mattress', 'Youth | Bunk & Loft Beds'}; empty = all
  active      boolean not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

alter table marketplace_brand_voice enable row level security;
alter table taxonomy_preferences    enable row level security;
alter table compliance_rules        enable row level security;

-- The voice of one marketplace, each empty item taken from the general row.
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
                coalesce(nullif(m.rules, '{}'),     g.rules)     as rules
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
           'Rules: '     || nullif(array_to_string(rules, '; '), '')), 'Brand voice:')
  from v
$$;

-- ALL + category + item type preferences merged (general first, duplicates kept once), plus the compliance
-- rules that apply. A row with inherit = false stops the climb: levels above it are left out.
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
  cr as (
    select jsonb_agg(c.topic || ': ' || c.rule order by c.topic) as j
    from compliance_rules c
    where c.active
      and (c.applies_to = '{}' or p_category = any (c.applies_to)
           or (p_category || ' | ' || p_item_type) = any (c.applies_to))
  )
  select case when pf.j is null and kw.j is null and cr.j is null then null else
    jsonb_build_object('taxonomy_preference', jsonb_strip_nulls(jsonb_build_object(
      'category',  coalesce(p_category, 'ALL'),
      'item_type', coalesce(p_item_type, 'ALL'),
      'how_to_use', 'Only use a point when the product info confirms it. Write P1 points first. "A ≠ B" means keep A and B apart; "(meaning: ...)" explains a term.',
      'preferred_features', pf.j,
      'preferred_keywords', kw.j,
      'compliance_rules', cr.j)))
  end
  from pf, kw, cr
$$;

-- Preference rows whose (category, item type) no product has yet: the taxonomy decision still open.
create or replace view v_taxonomy_preferences_unmatched as
  select p.category, p.item_type,
         (select count(*) from product_info_master m where m.internal_category = p.category) as products_in_category
  from taxonomy_preferences p
  where p.item_type is not null
    and not exists (select 1 from product_info_master m
                    where m.internal_category = p.category and m.internal_item_type = p.item_type)
  order by 1, 2;

revoke all on table marketplace_brand_voice, taxonomy_preferences, compliance_rules from public, anon, authenticated;
revoke all on v_taxonomy_preferences_unmatched from public, anon, authenticated;
revoke all on function brand_voice_text(text) from public, anon, authenticated;
revoke all on function taxonomy_preference_json(text, text) from public, anon, authenticated;
grant all on table marketplace_brand_voice, taxonomy_preferences, compliance_rules to service_role;
grant select on v_taxonomy_preferences_unmatched to service_role;
grant execute on function brand_voice_text(text) to service_role;
grant execute on function taxonomy_preference_json(text, text) to service_role;
