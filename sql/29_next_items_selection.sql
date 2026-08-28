-- =============================================================
-- 29_next_items_selection.sql · Carry the selection verdict to the reviewer
--
-- wf2_apply_selection writes the verdict onto batch_items; this hands it to
-- the Edge Function so it lands next to the generated copy in Airtable.
-- Derived from the definition in 27 with one field added, rather than a
-- second hand-maintained copy of the whole query.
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
           bi.template_version_id, bi.selection_result,
           p.internal_category, p.internal_item_type
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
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
           -- Scope wins when a prompt is tagged for this product; otherwise
           -- fall back to the prompt the rule points at, whose output shape
           -- the rule was written against.
           coalesce(
             resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type),
             rr.prompt_version_id
           ) as prompt_version_id
    from rules rr
    join picked pk on pk.id = rr.item_id
  ),
  prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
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
  -- selected, so internal manufacturing data cannot reach the model.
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
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'prompt', jsonb_build_object(
             'prompt_version_id', pr.prompt_version_id,
             'prompt_code',       pr.prompt_code,
             'version',           pr.version,
             'system_prompt',     pr.system_prompt,
             'user_template',     pr.user_template,
             'output_schema',     pr.output_schema,
             'model_config',      pr.model_config,
             'matched_scope',     case
                                    when pr.scope_item_type is not null
                                      then pr.scope_category || ' | ' || pr.scope_item_type
                                    when pr.scope_category is not null
                                      then pr.scope_category
                                    else 'all'
                                  end
           ),
           'facts',      f.fact_payload,
           'attributes', f.attribute_payload,
           -- For the reviewer only; never part of the prompt.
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
