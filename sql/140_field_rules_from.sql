-- =============================================================
-- 140_field_rules_from.sql · A test marketplace can run another marketplace's field rules
--
-- The '*' setting rules_from on a marketplace's own cells (e.g. Overstock-test1030: {"rules_from": "WFAIR"})
-- makes its batches resolve every field rule, the brand voice and the marketplace collection names as that
-- marketplace would, while the switch (use_field_prompts) is still read from the test marketplace itself.
-- So a production marketplace's split rules can be tried end to end while its own switch stays off.
-- Without rules_from nothing changes.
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
