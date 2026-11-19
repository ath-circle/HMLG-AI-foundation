-- =============================================================
-- 141_field_own_plans.sql · Every field has its own Call 1 (no shared plan)
--
-- Field rules (sql/137) now describe each field on its own. Settings keys of a field:
--   mode 'plan' | 'direct'      2 calls (its own Call 1, then Call 2) | 1 call straight from the facts
--   Call 1 (mode 'plan'):       plan_system_prompt, plan_user_template, plan_facts, plan_attributes,
--                               plan_required_any_of, plan_output_schema, plan_model, plan_image_attempts,
--                               plan_max_completion_tokens
--   Call 2 / the direct call:   system_prompt, user_template, model, max_completion_tokens
--                               (direct also: facts, attributes, required_any_of, image_attempts)
--   output 'text'|'list'|'object' (+ output_schema for 'object'), items, validation, assembly, lookups, label
--   use_shared_rules (true)     put '*'.system_prompt + brand voice in front of Call 2, '*'.plan_system_prompt
--                               in front of Call 1
--   taxonomy_preference (true)  attach the category preference JSON to the call that reads the facts
--   plan_record (false)         not copy: the field's JSON goes into the stored plan record (Wholesale's
--                               status / review_flags / attributes)
-- '*' holds the shared texts (system_prompt, plan_system_prompt), the switches (use_field_prompts,
-- brand_voice, rules_from) and defaults for any field key. The old shared 'plan' field is no longer read.
--
-- Here: wf2_field_context always returns the taxonomy preference; each field decides whether to use it.
-- =============================================================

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
  voice as (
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
           end as text
    from it
  )
  select coalesce(jsonb_object_agg(it.id, jsonb_build_object(
           'category',  it.internal_category,
           'item_type', it.internal_item_type,
           'config',    it.cfg,
           'rules_from', case when it.eff_code <> (select marketplace_code from b0) then it.eff_code end,
           'brand_voice', voice.text,
           'taxonomy_preference', taxonomy_preference_json(it.internal_category, it.internal_item_type),
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(to_jsonb(v) || jsonb_build_object('marketplace_collection_name',
                                     to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                              where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
           'attributes', coalesce(f.attributes, '{}'::jsonb)
         )), '{}'::jsonb)
  from it
  join voice on voice.id = it.id
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.eff_marketplace_id and cmn.final_name is not null
  where coalesce((it.own #>> '{fields,*,use_field_prompts}')::boolean, false)       -- the switch: always the batch's own
    and exists (
    select 1 from jsonb_each(it.cfg -> 'fields') fe
    where fe.key not in ('*', 'plan') and coalesce((fe.value ->> 'enabled')::boolean, true)
  )
$$;

revoke all on function wf2_field_context(uuid, uuid[]) from public, anon, authenticated;
grant execute on function wf2_field_context(uuid, uuid[]) to service_role;
