-- =============================================================
-- 75_batch_item_input_order.sql · Keep the order the user pasted
--
-- Symptom: models pasted in one order came out in a different order in
-- Airtable's Generation Items.
--
-- Cause: wf2_prepare_batch collected the models with "select distinct", which
-- returns them in hash/sort order, then inserted every batch_item in one
-- statement (so created_at is identical for all of them). wf2_next_items
-- and wf2_next_website_items picked work "order by created_at" - a tie - so
-- the processing order (and therefore the order Airtable rows were created
-- in) was arbitrary. Nothing recorded the pasted position.
--
-- Fix: store it. batch_items.input_position = first position of the model in
-- the paste; the two pickers order by it; failed items (not in catalog, no
-- prompt for the category) are surfaced in that order too. Older batches
-- have NULL and keep their previous ordering.
--
-- Bodies below are the live functions (pg_get_functiondef) with only the
-- ordering changes. Caveat: failed items are still written to Airtable after
-- the successful ones of the same round, so in a batch that mixes both, the
-- failures trail - the relative order inside each group is now correct.
-- =============================================================

alter table batch_items add column if not exists input_position int;
comment on column batch_items.input_position is
  '1-based position of this model in the list the user pasted. NULL for batches created before sql/75.';

CREATE OR REPLACE FUNCTION public.wf2_prepare_batch(p_batch_code text, p_marketplace_code text, p_model_numbers text[])
 RETURNS uuid
 LANGUAGE plpgsql
AS $function$
declare
  v_marketplace_id uuid;
  v_batch_id       uuid;
  v_source_file_id uuid;
begin
  select id into v_marketplace_id
  from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  -- Record the paste itself as a source file so every batch item can still
  -- be traced back to an input event.
  insert into source_files (source_type, file_name, file_hash, status, metadata)
  values ('MANUAL_INPUT', p_batch_code, p_batch_code, 'PARSED',
          jsonb_build_object('origin', 'AIRTABLE', 'batch_code', p_batch_code))
  on conflict (file_hash) do update set updated_at = now()
  returning id into v_source_file_id;

  insert into batches (batch_code, batch_type, marketplace_id, status, current_stage, config_snapshot)
  values (p_batch_code, 'NEW_LISTING', v_marketplace_id, 'IN_PROGRESS', 'WF2_GENERATE',
          jsonb_build_object('source', 'AIRTABLE'))
  on conflict (batch_code) do update set
    current_stage = 'WF2_GENERATE', status = 'IN_PROGRESS', updated_at = now()
  returning id into v_batch_id;

  -- pos = where the model first appears in what the user pasted. The old
  -- "select distinct" returned models in whatever order the hash/sort gave
  -- them, so paste order was lost before a single item was inserted.
  with new_models as (
    select mn.model_number, min(mn.ord)::int as pos
    from unnest(p_model_numbers) with ordinality as mn(model_number, ord)
    where mn.model_number is not null and btrim(mn.model_number) <> ''
      and not exists (
        select 1 from batch_items bi
        where bi.batch_id = v_batch_id and bi.model_number = mn.model_number)
    group by mn.model_number
  ),
  ins_records as (
    insert into source_records (source_file_id, model_number, record_type, raw_payload)
    select v_source_file_id, nm.model_number, 'MANUAL_MODEL_INPUT',
           jsonb_build_object('model_number', nm.model_number, 'entered_via', 'AIRTABLE')
    from new_models nm
    returning id, model_number
  )
  insert into batch_items (
    batch_id, source_record_id, model_number, product_id, product_data_version,
    item_role, internal_category, internal_item_type, internal_category_code,
    marketplace_category_id, template_version_id, mapping_set_id,
    product_info_status, attribute_status, workflow1_status, workflow2_status,
    input_position
  )
  select
    v_batch_id, ir.id, ir.model_number, p.id, p.data_version,
    p.mbs_type, p.internal_category, p.internal_item_type, p.internal_category_code,
    mc.id, tv.id,
    -- Specific category first, then the marketplace-wide set.
    coalesce(ms_cat.id, ms_all.id),
    case when p.id is not null then 'FOUND' else 'MISSING' end,
    case when exists (select 1 from product_attributes a where a.product_id = p.id)
         then 'FOUND' else 'MISSING' end,
    'VALIDATED',
    case when p.id is null then 'FAILED' else 'PENDING' end,
    nm2.pos
  from ins_records ir
  join new_models nm2 on nm2.model_number = ir.model_number
  left join product_info_master p on p.model_number = ir.model_number
  left join marketplace_categories mc
         on mc.marketplace_id = v_marketplace_id
        and mc.internal_category_code = p.internal_category_code
        and mc.active
  -- Scoped to the matched category, not just the marketplace: templates are
  -- one-per-category now, so matching on marketplace_id alone fans out one
  -- row per ACTIVE template and duplicates (batch_id, source_record_id).
  left join template_versions tv
         on tv.marketplace_category_id = mc.id
        and tv.status = 'ACTIVE'
  left join mapping_sets ms_cat
         on ms_cat.marketplace_id = v_marketplace_id
        and ms_cat.marketplace_category_id = mc.id
        and ms_cat.status = 'ACTIVE'
  left join mapping_sets ms_all
         on ms_all.marketplace_id = v_marketplace_id
        and ms_all.marketplace_category_id is null
        and ms_all.status = 'ACTIVE';

  update batches set
    item_count  = (select count(*) from batch_items where batch_id = v_batch_id),
    error_count = (select count(*) from batch_items
                   where batch_id = v_batch_id and workflow2_status = 'FAILED'),
    updated_at  = now()
  where id = v_batch_id;

  return v_batch_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.wf2_next_items(p_batch_id uuid, p_limit integer DEFAULT 5)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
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
    order by bi.input_position nulls last, bi.created_at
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
              from jsonb_each(to_jsonb(v)) e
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
              from jsonb_each(to_jsonb(v)) e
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
           'has_required_facts', (
             select bool_or(wf.fact_payload ? req or wf.attribute_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(wp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
           'select_has_required_facts', case when sp.prompt_version_id is null then null else (
             select bool_or(coalesce(sf.fact_payload, '{}'::jsonb) ? req or coalesce(sf.attribute_payload, '{}'::jsonb) ? req)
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
$function$;

CREATE OR REPLACE FUNCTION public.wf2_next_website_items(p_batch_id uuid, p_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
           'batch_item_id',        x.id,
           'model_number',         x.model_number,
           'long_description',     x.long_description,
           'features',             to_jsonb(x.features),
           'fabric_cleaning_code', x.fabric_cleaning_code,
           'gross_weight',         x.gross_weight,
           'net_weight',           x.net_weight,
           'setup_size_raw',       x.setup_size_raw,
           'component_dimensions', coalesce(x.additional_product_info->'component_dimensions', '{}'::jsonb),
           'dimension_attributes', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'field_code',       cf.field_code,
                      'source_raw_value', pa.source_raw_value,
                      'value_number',     pa.value_number,
                      'unit',             pa.unit
                    ))
             from product_attributes pa
             join canonical_fields cf on cf.id = pa.canonical_field_id
             where pa.product_id = x.product_id
               and cf.field_code in (
                 'overall_width','overall_depth','overall_height',
                 'seat_width','seat_depth','seat_height',
                 'arm_width','arm_height','leg_height','distance_between_legs',
                 'required_back_clearance','inside_back_height',
                 'highest_height','lowest_height',
                 'fully_reclined_length','fully_reclined_height',
                 'headboard_height','headboard_width','footboard_height','footboard_width',
                 'rail_to_floor','length_of_leaf','pillow_dimension',
                 'drawer_interior','shelf_interior','doorway_width','weight_capacity'
               )
           ), '[]'::jsonb)
         )), '[]'::jsonb)
  from (
    select bi.id, bi.model_number, bi.product_id,
           p.long_description, p.features, p.fabric_cleaning_code,
           p.gross_weight, p.net_weight, p.setup_size_raw, p.additional_product_info
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.input_position nulls last, bi.created_at
    limit p_limit
  ) x;
$function$;

CREATE OR REPLACE FUNCTION public.wf2_claim_failed_items(p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_result jsonb;
begin
  with claimed as (
    update batch_items bi
    set ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                       || jsonb_build_object('surfaced_at', now()),
        updated_at   = now()
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'FAILED'
      and not (coalesce(bi.ai_responses, '{}'::jsonb) ? 'surfaced_at')
    returning bi.id, bi.model_number, bi.product_info_status,
              bi.internal_category, bi.internal_item_type,
              bi.selection_result,
              bi.ai_responses->>'fail_reason' as fail_reason,
              bi.input_position as pos
  )
  select jsonb_agg(jsonb_build_object(
    'batch_item_id',    c.id,
    'model_number',     c.model_number,
    'selection_result', c.selection_result,
    'reason', case
      when c.product_info_status = 'MISSING'         then 'MODEL_NOT_IN_CATALOG'
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY' then 'NO_MAPPING_FOR_CATEGORY'
      else 'GENERATION_FAILED'
    end,
    'message', case
      when c.product_info_status = 'MISSING'
        then format('Model %s is not in the product catalog, so nothing was sent to the AI. Check the spelling, or import this product first.', c.model_number)
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY'
        then format('No AI prompt is set up yet for %s, so %s was skipped.',
                    coalesce(c.internal_category || ' | ' || c.internal_item_type, 'this category'), c.model_number)
      else format('Generation failed for model %s.', c.model_number)
    end
  ) order by c.pos nulls last) into v_result
  from claimed c;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;
