-- =============================================================
-- 24_next_items_resolver.sql · Use the scoped prompt when one exists
--
-- Resolution order for each item:
--   1. a prompt tagged with this item type
--   2. a prompt tagged with this category
--   3. an untagged prompt (applies to everything)
--   4. the prompt the mapping rule points at
--
-- Step 4 is the safety net rather than a leftover: it is the prompt the rule
-- was written against, so its output shape is guaranteed to match the
-- output_paths the rule reads. Nothing tagged means nothing changes.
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
begin
  select m.marketplace_code into v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id,
           bi.template_version_id, bi.internal_category_code
    from batch_items bi
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ),
  -- The product's place in the taxonomy, which is what the prompt scope
  -- is matched against. One code can be reached by several aliases, so
  -- collapse them.
  taxonomy as (
    select pk.id as item_id,
           (select cw.internal_category from category_crosswalk cw
            where cw.internal_category_code = pk.internal_category_code
              and cw.active and cw.internal_category is not null
            limit 1) as internal_category,
           (select cw.internal_item_type from category_crosswalk cw
            where cw.internal_category_code = pk.internal_category_code
              and cw.active and cw.internal_item_type is not null
            limit 1) as internal_item_type
    from picked pk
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
    select distinct on (rr.item_id)
           rr.item_id,
           coalesce(
             resolve_prompt_version(v_marketplace_code, tx.internal_category, tx.internal_item_type),
             rr.prompt_version_id
           ) as prompt_version_id
    from rules rr
    join taxonomy tx on tx.item_id = rr.item_id
  ),
  prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           -- Assembled here, never stored, and via the same function the
           -- Airtable preview uses so the two cannot drift.
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           pv.internal_category as scope_category,
           pv.internal_item_type as scope_item_type
    from chosen ch
    join prompt_versions pv on pv.id = ch.prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  -- Fact whitelist: only keys named in input_schema.fact_whitelist are
  -- selected, so internal manufacturing data cannot reach the model
  -- regardless of how the caller behaves.
  facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join prompt pr on pr.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'prompt', jsonb_build_object(
             'prompt_version_id', pr.prompt_version_id,
             'prompt_code',       pr.prompt_code,
             'version',           pr.version,
             'system_prompt',     pr.system_prompt,
             'user_template',     pr.user_template,
             'output_schema',     pr.output_schema,
             'model_config',      pr.model_config,
             'matched_scope',     case
                                    when pr.scope_item_type is not null then 'item_type: ' || pr.scope_item_type
                                    when pr.scope_category  is not null then 'category: '  || pr.scope_category
                                    else 'all'
                                  end
           ),
           'facts',      f.fact_payload,
           'attributes', f.attribute_payload,
           -- For the reviewer only; the photo is never part of the prompt.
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
           'has_required_facts', (
             select bool_or(f.fact_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(pr.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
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
  join prompt pr on pr.item_id = pk.id
  join facts  f  on f.item_id  = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function wf2_next_items(uuid, int) to service_role;
