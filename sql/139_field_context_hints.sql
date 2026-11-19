-- =============================================================
-- 139_field_context_hints.sql · Brand voice + taxonomy preference in the per-field context
--
-- wf2_field_context (sql/137) now also returns, per item:
--   brand_voice           brand_voice_text() of the batch's marketplace (sql/138); listing-api puts it in front
--                         of every output field's system prompt.
--   taxonomy_preference   taxonomy_preference_json(category, item type); listing-api attaches it to the plan
--                         (Call 1) input, or to each direct-mode field's input when there is no plan.
--
-- Which voice: the '*' setting brand_voice decides —
--   a marketplace code   use that marketplace's voice (a test marketplace borrows its live one: "OVSTK")
--   false                no brand voice
--   absent               the batch's own marketplace, then its parent marketplace
-- The 'plan' setting taxonomy_preference = false leaves the preference JSON out.
--
-- Only scopes switched on with use_field_prompts reach this function, so the one-call path is unchanged.
-- =============================================================

create or replace function wf2_field_context(p_batch_id uuid, p_item_ids uuid[])
returns jsonb
language sql
stable
as $$
  with b as (
    select m.id as marketplace_id, m.marketplace_code, pm.marketplace_code as parent_code
    from batches bt
    join marketplaces m on m.id = bt.marketplace_id
    left join marketplaces pm on pm.id = m.parent_marketplace_id
    where bt.id = p_batch_id
  ),
  it as (
    select bi.id, bi.product_id, p.internal_category, p.internal_item_type, p.collection_name,
           field_rules_resolve(b.marketplace_code, p.internal_category, p.internal_item_type) as cfg
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    cross join b
    where bi.batch_id = p_batch_id and bi.id = any (p_item_ids)
  ),
  voice as (
    select it.id,
           case
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'boolean'
                  and not (it.cfg #>> '{fields,*,brand_voice}')::boolean then null
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'string'
                  then brand_voice_text(it.cfg #>> '{fields,*,brand_voice}')
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = b.marketplace_code)
                  then brand_voice_text(b.marketplace_code)
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = b.parent_code)
                  then brand_voice_text(b.parent_code)
             else brand_voice_text('')
           end as text
    from it cross join b
  )
  select coalesce(jsonb_object_agg(it.id, jsonb_build_object(
           'category',  it.internal_category,
           'item_type', it.internal_item_type,
           'config',    it.cfg,
           'brand_voice', voice.text,
           'taxonomy_preference',
              case when coalesce((it.cfg #>> '{fields,plan,taxonomy_preference}')::boolean, true)
                   then taxonomy_preference_json(it.internal_category, it.internal_item_type) end,
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(to_jsonb(v) || jsonb_build_object('marketplace_collection_name',
                                     to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                              where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
           'attributes', coalesce(f.attributes, '{}'::jsonb)
         )), '{}'::jsonb)
  from it
  cross join b
  join voice on voice.id = it.id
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

revoke all on function wf2_field_context(uuid, uuid[]) from public, anon, authenticated;
grant execute on function wf2_field_context(uuid, uuid[]) to service_role;
