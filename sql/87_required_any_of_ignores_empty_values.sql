-- =============================================================
-- 87_required_any_of_ignores_empty_values.sql · has_required_facts stops
-- counting a present-but-empty value as "has a fact"
--
-- has_required_facts / select_has_required_facts gate whether an item even
-- gets sent to the AI (listing-api treats false as SKIPPED / "Missing
-- Info", see the two `if (!item...has_required_facts)` checks in
-- supabase/functions/listing-api/index.ts). The gate used `fact_payload ?
-- req` - jsonb's "does this top-level key exist" operator - which only
-- checks presence, not content.
--
-- product_info_master.features is `text[] not null default '{}'` (sql/05).
-- to_jsonb() of an empty array is `[]`, which is not sql null and not the
-- jsonb 'null' literal, so write_facts/select_facts happily keeps a
-- "features": [] entry in fact_payload. If a prompt's Call 1 Required Any
-- Of list includes "features" (the Wayfair prompt does), a product with
-- completely empty features - and nothing else on the whitelist filled in
-- either - still has `fact_payload ? 'features'` = true, so
-- has_required_facts comes back true even though there is nothing for the
-- AI to work with. Concretely this let a bundle/master row like
-- "8517PWT*2" (long_description null, features '{}', fabric_type null,
-- attributes '{}') sail past the gate and get sent to the AI with almost
-- no real content, instead of being cleanly skipped as Missing Info.
--
-- Fix: a key only counts as "has a fact" when its value is not null AND
-- not one of the empty placeholders a NOT NULL DEFAULT column can produce
-- - '[]' (empty array, e.g. features), '{}' (empty object) and '""' (empty
-- string). Applied identically to both the WRITE-stage gate
-- (has_required_facts) and the SELECT-stage gate
-- (select_has_required_facts) since they're structurally the same check
-- over write_facts/select_facts. Everything else in wf2_next_items is
-- unchanged - same signature, same CTEs.
-- =============================================================

create or replace function wf2_next_items(
  p_batch_id uuid,
  p_limit    int default 5
) returns jsonb
language plpgsql
stable
as $$
declare
  v_result jsonb;
  v_marketplace_code text;
  v_marketplace_id   uuid;
begin
  select m.id, m.marketplace_code into v_marketplace_id, v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id,
           bi.template_version_id, bi.selection_result,
           p.internal_category, p.internal_item_type, p.collection_name
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ),
  -- The marketplace-specific collection name Call 1 should use, resolved
  -- once per item against this batch's own marketplace. Only a confirmed
  -- (final_name) row counts as a real name - see the header note above.
  mkt_coll as (
    select pk.id as item_id,
           coalesce(cmn.final_name, '【collection name placeholder】') as marketplace_collection_name
    from picked pk
    left join collection_marketplace_names cmn
           on cmn.collection_name = pk.collection_name
          and cmn.marketplace_id = v_marketplace_id
          and cmn.final_name is not null
  ),
  rules as (
    select pk.id as item_id,
           r.rule_id, r.target_sheet, r.target_field_key, r.target_field_instance,
           r.output_path, r.prompt_version_id,
           mf.id as marketplace_field_id, mf.display_name
    from picked pk
    cross join lateral effective_mapping_rules(pk.mapping_set_id) r
    left join marketplace_fields mf
           on mf.template_version_id = pk.template_version_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  ),
  chosen as (
    select pk.id as item_id,
           coalesce(
             resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'WRITE'),
             (select rr.prompt_version_id from rules rr where rr.item_id = pk.id and rr.prompt_version_id is not null limit 1)
           ) as write_prompt_version_id,
           resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'SELECT')
             as select_prompt_version_id
    from picked pk
  ),
  write_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           pv.validation_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.write_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  select_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.select_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  write_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(
                     to_jsonb(v) || jsonb_build_object('marketplace_collection_name', to_jsonb(mc.marketplace_collection_name))
                   ) e
              where e.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join write_prompt wp on wp.item_id = pk.id
    left join mkt_coll mc on mc.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  ),
  -- Deliberately separate from write_facts, not a union: the SELECT
  -- prompt's own whitelist is the sole gate on what raw Product Truth the
  -- Content Planner sees.
  select_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(
                     to_jsonb(v) || jsonb_build_object('marketplace_collection_name', to_jsonb(mc.marketplace_collection_name))
                   ) e
              where e.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join select_prompt sp on sp.item_id = pk.id
    left join mkt_coll mc on mc.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'write_prompt', jsonb_build_object(
             'prompt_version_id', wp.prompt_version_id,
             'prompt_code',       wp.prompt_code,
             'version',           wp.version,
             'system_prompt',     wp.system_prompt,
             'user_template',     wp.user_template,
             'input_schema',      wp.input_schema,
             'output_schema',     wp.output_schema,
             'model_config',      wp.model_config,
             'validation_config', coalesce(wp.validation_config, '{}'::jsonb),
             'applies_to',        wp.scope_label
           ),
           'select_prompt', case when sp.prompt_version_id is null then null else jsonb_build_object(
             'prompt_version_id', sp.prompt_version_id,
             'prompt_code',       sp.prompt_code,
             'version',           sp.version,
             'system_prompt',     sp.system_prompt,
             'user_template',     sp.user_template,
             'input_schema',      sp.input_schema,
             'output_schema',     sp.output_schema,
             'model_config',      sp.model_config,
             'applies_to',        sp.scope_label
           ) end,
           'facts',      wf.fact_payload,
           'attributes', wf.attribute_payload,
           'select_facts',      coalesce(sf.fact_payload, '{}'::jsonb),
           'select_attributes', coalesce(sf.attribute_payload, '{}'::jsonb),
           'image_url', (
             select a.source_url
             from product_assets a
             where a.product_id = pk.product_id
               and a.status = 'ACTIVE'
               and a.source_url is not null
             order by
               case
                 when lower(split_part(a.source_url, '/', -1))
                      = lower(pk.model_number) || '.jpg'            then 1
                 when lower(a.source_url) like '%\_nobg\_front%'    then 2
                 when lower(a.source_url) like '%\_front%'          then 3
                 when lower(a.source_url) like '%swatch%'           then 90
                 when split_part(a.source_url, '/', -1) ~ '^[0-9a-f]{20,}\.'  then 95
                 else 50
               end,
               a.sequence_no
             limit 1
           ),
           -- A key only counts as "has a fact" when its value is non-null
           -- and not one of the empty placeholders a NOT NULL DEFAULT
           -- column can produce ('[]' / '{}' / '""') - see header note.
           'has_required_facts', (
             select bool_or(
               ((wf.fact_payload -> req) is not null
                 and wf.fact_payload -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
               or
               ((wf.attribute_payload -> req) is not null
                 and wf.attribute_payload -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
             )
             from jsonb_array_elements_text(
                    coalesce(wp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
           'select_has_required_facts', case when sp.prompt_version_id is null then null else (
             select bool_or(
               (((coalesce(sf.fact_payload, '{}'::jsonb)) -> req) is not null
                 and (coalesce(sf.fact_payload, '{}'::jsonb)) -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
               or
               (((coalesce(sf.attribute_payload, '{}'::jsonb)) -> req) is not null
                 and (coalesce(sf.attribute_payload, '{}'::jsonb)) -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
             )
             from jsonb_array_elements_text(
                    coalesce(sp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ) end,
           'rules', (
             select jsonb_agg(jsonb_build_object(
                      'rule_id',              rr.rule_id,
                      'output_path',          rr.output_path,
                      'target_sheet',         rr.target_sheet,
                      'target_field_key',     rr.target_field_key,
                      'target_field_instance',rr.target_field_instance,
                      'marketplace_field_id', rr.marketplace_field_id,
                      'display_name',         rr.display_name
                    ) order by rr.target_field_instance)
             from rules rr where rr.item_id = pk.id
           )
         ))
  into v_result
  from picked pk
  join write_prompt wp on wp.item_id = pk.id
  join write_facts  wf on wf.item_id = pk.id
  left join select_prompt sp on sp.item_id = pk.id
  left join select_facts  sf on sf.item_id = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function wf2_next_items(uuid, int) to service_role;
