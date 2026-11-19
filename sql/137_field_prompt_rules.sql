-- =============================================================
-- 137_field_prompt_rules.sql · Per-field prompts: Marketplace → Category → Item type → Field
--
-- One row = one cell: (marketplace or Global, category or Default, item type or Default, field).
--   marketplace_code null = Global (every marketplace); category null = Default (every category);
--   item_type needs a category (an item type lives under one category).
-- settings is a jsonb object; a key that is ABSENT inherits from the next layer up. Inheritance is per key,
-- so a cell that only changes the character limit keeps the prompt text of the layer above.
--
-- Special fields:
--   '*'    rules shared by every field of that cell (system_prompt is put in front of each field's own
--          system_prompt; any other key is a default for every field).
--   'plan' Call 1, the shared content plan. Runs once per product, only when at least one field uses it.
-- Every other field name is an output field (product_name, product_description, feature_bullets, ...).
--
-- Settings keys (all optional):
--   use_field_prompts (bool) on '*': the switch. Only scopes that resolve to true use these rules; everything
--                            else keeps the one-call prompt rows, so Global rows alone change nothing live.
--   enabled (bool)           false switches the field off at this layer and below
--   mode ('plan'|'direct')   2 calls: write from the plan's slice / 1 call: write straight from the facts
--   label                    the field's name as shown to the model (fills {field_label})
--   system_prompt, user_template, model, max_completion_tokens
--   plan_keys (text[])       which top-level keys of the plan this field gets as {content_plan}
--   facts, attributes, required_any_of (text[])   'plan' and direct-mode fields: what is sent / required
--   image_attempts (0|1|2)   'plan' and direct-mode fields: 0 none, 1 first try only, 2 always (photo required)
--   output_schema            'plan' only: the strict JSON schema of the plan
--   output ('text'|'list'), items (int)   an output field's shape
--   validation               the field's rule in validation_config form (min_chars, item_max_chars, ...)
--   assembly, lookups        a template that turns the generated value into the final one (the
--                            description's HTML); see fieldAssemble() in listing-api
--
-- Which layer wins (most specific first):
--   content keys:   item type > category > Default, and within one of those the marketplace before Global
--   platform rules (validation, items, output, assembly, lookups):  the marketplace before Global,
--                   then item type > category > Default  — so a category rule never overrides a
--                   marketplace's own length / format limits.
-- =============================================================

create table if not exists field_prompt_rules (
  id               uuid primary key default gen_random_uuid(),
  marketplace_code text,
  category         text,
  item_type        text,
  field            text not null check (btrim(field) <> ''),
  settings         jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  notes            text,
  updated_at       timestamptz not null default now(),
  updated_by       text,
  check (item_type is null or category is not null)
);
create unique index if not exists field_prompt_rules_cell
  on field_prompt_rules (coalesce(marketplace_code, ''), coalesce(category, ''), coalesce(item_type, ''), field);
alter table field_prompt_rules enable row level security;

-- The settings keys that resolve marketplace-first.
create or replace function field_rule_platform_keys()
returns text[] language sql immutable as $$
  select array['validation', 'items', 'output', 'assembly', 'lookups']
$$;

-- Every field's settings for one marketplace / category / item type, after inheritance.
-- {"fields": {field: {key: value}}, "sources": {field: {key: "Overstock / Seating / Default"}}}
create or replace function field_rules_resolve(p_marketplace_code text, p_category text, p_item_type text)
returns jsonb
language sql
stable
as $$
  with m as (
    select r.field, r.settings,
           case when r.item_type is not null then 2 when r.category is not null then 1 else 0 end as lvl,
           case when r.marketplace_code is null then 0 else 1 end as mk,
           concat_ws(' / ', coalesce(r.marketplace_code, 'Global'), coalesce(r.category, 'Default'), coalesce(r.item_type, 'Default')) as label
    from field_prompt_rules r
    where (r.marketplace_code is null or r.marketplace_code = p_marketplace_code)
      and (r.category is null or r.category = p_category)
      and (r.item_type is null or (r.item_type = p_item_type and r.category = p_category))
  ),
  win as (
    select distinct on (m.field, e.key) m.field, e.key, e.value, m.label
    from m, jsonb_each(m.settings) e
    order by m.field, e.key,
             case when e.key = any (field_rule_platform_keys()) then m.mk * 10 + m.lvl else m.lvl * 10 + m.mk end desc
  )
  select jsonb_build_object(
    'fields',  coalesce((select jsonb_object_agg(f.field, f.obj) from
                 (select field, jsonb_object_agg(key, value) as obj from win group by field) f), '{}'::jsonb),
    'sources', coalesce((select jsonb_object_agg(f.field, f.obj) from
                 (select field, jsonb_object_agg(key, label) as obj from win group by field) f), '{}'::jsonb)
  )
$$;

-- listing-api: for the items of one round, the resolved field rules plus every fact / attribute of the product
-- (listing-api filters them by each field's own lists). Items whose scope is not switched on (use_field_prompts)
-- or has no enabled output field are left out, so they keep using the one-call prompt rows.
create or replace function wf2_field_context(p_batch_id uuid, p_item_ids uuid[])
returns jsonb
language sql
stable
as $$
  with b as (
    select m.id as marketplace_id, m.marketplace_code
    from batches bt join marketplaces m on m.id = bt.marketplace_id
    where bt.id = p_batch_id
  ),
  it as (
    select bi.id, bi.product_id, p.internal_category, p.internal_item_type, p.collection_name,
           field_rules_resolve(b.marketplace_code, p.internal_category, p.internal_item_type) as cfg
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    cross join b
    where bi.batch_id = p_batch_id and bi.id = any (p_item_ids)
  )
  select coalesce(jsonb_object_agg(it.id, jsonb_build_object(
           'category',  it.internal_category,
           'item_type', it.internal_item_type,
           'config',    it.cfg,
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(to_jsonb(v) || jsonb_build_object('marketplace_collection_name',
                                     to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                              where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
           'attributes', coalesce(f.attributes, '{}'::jsonb)
         )), '{}'::jsonb)
  from it
  cross join b
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = b.marketplace_id and cmn.final_name is not null
  where coalesce((it.cfg #>> '{fields,*,use_field_prompts}')::boolean, false)
    and exists (
    select 1 from jsonb_each(it.cfg -> 'fields') fe
    where fe.key not in ('*', 'plan') and coalesce((fe.value ->> 'enabled')::boolean, true)
  )
$$;

revoke all on table field_prompt_rules from public, anon, authenticated;
revoke all on function field_rules_resolve(text, text, text) from public, anon, authenticated;
revoke all on function wf2_field_context(uuid, uuid[]) from public, anon, authenticated;
grant all on table field_prompt_rules to service_role;
grant execute on function field_rules_resolve(text, text, text) to service_role;
grant execute on function wf2_field_context(uuid, uuid[]) to service_role;
