-- =============================================================
-- 177_next_items_without_prompt.sql · An item written field by field no longer needs a Prompt Manager prompt
--
-- wf2_next_items used to return an item only when a Prompt Manager WRITE prompt resolved for its marketplace / category /
-- item type, even though a scope written field by field (use_field_prompts) never reads that prompt. For such an item the
-- write_prompt is now null instead of the item being skipped. An item of a scope still on the old flow is skipped without
-- a prompt, as before; wf2_flag_unprocessable (it marks such items FAILED) leaves the field-by-field ones alone.
-- (The color-variant followers keep working: listing-api builds their call from the approved copy.)
-- =============================================================

create or replace function item_uses_field_prompts(p_marketplace_code text, p_category text, p_item_type text) returns boolean
language sql
stable
as $$
  -- the test wf2_field_context makes: the scope is switched on and at least one field is written
  select coalesce((c #>> '{fields,*,use_field_prompts}')::boolean, false)
         and exists (select 1 from jsonb_each(c -> 'fields') fe
                      where fe.key not in ('*', 'plan') and coalesce((fe.value ->> 'enabled')::boolean, true))
    from (select field_rules_resolve(p_marketplace_code, p_category, p_item_type) as c) x
$$;

revoke execute on function item_uses_field_prompts(text, text, text) from public, anon, authenticated;
grant execute on function item_uses_field_prompts(text, text, text) to service_role;

CREATE OR REPLACE FUNCTION public.wf2_next_items(p_batch_id uuid, p_limit integer DEFAULT 5, p_followers boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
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
           bi.follows_item_id,
           p.internal_category, p.internal_item_type, p.collection_name
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
      -- Normal pass: everything that is not waiting on another model. Follower pass:
      -- only the color-variant followers whose primary has already been generated.
      and (
        (not p_followers and bi.follows_item_id is null)
        or (p_followers and bi.follows_item_id is not null and exists (
              select 1 from batch_items pr
              where pr.id = bi.follows_item_id and pr.workflow2_status = 'GENERATED'))
      )
    order by bi.created_at
    limit p_limit
  ),
  -- Product Truth attributes of just the picked products, computed once. Joining the
  -- v_product_facts view directly re-aggregated all ~5,700 products for every picked row
  -- (and twice more for the SELECT facts): 2-5 s per round and growing with load.
  pf as materialized (
    select f.product_id, f.attributes
    from v_product_facts f
    where f.product_id = any(array(select product_id from picked))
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
  fm as (
    select pk.id as item_id,
           coalesce(item_uses_field_prompts(v_marketplace_code, pk.internal_category, pk.internal_item_type), false) as on_fields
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
    left join write_prompt wp on wp.item_id = pk.id
    left join mkt_coll mc on mc.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join pf vf on vf.product_id = pk.product_id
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
    left join pf vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'write_prompt', case when wp.prompt_version_id is null then null else jsonb_build_object(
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
           ) end,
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
           'follows', case when pk.follows_item_id is null then null else (
             select jsonb_build_object(
                      'model_number', pr.model_number,
                      'color',        pp.fabric_color,
                      'own_color',    own.fabric_color,
                      'copy',         pr.ai_responses -> 'last_parsed',
                      'plan',         pr.ai_responses -> 'last_selection_parsed',
                      'plan_prompt_version_id', pr.selection_prompt_version_id)
             from batch_items pr
             join product_info_master pp  on pp.id  = pr.product_id
             join product_info_master own on own.id = pk.product_id
             where pr.id = pk.follows_item_id) end,
           'facts',      wf.fact_payload,
           'attributes', wf.attribute_payload,
           'select_facts',      coalesce(sf.fact_payload, '{}'::jsonb),
           'select_attributes', coalesce(sf.attribute_payload, '{}'::jsonb),
           -- Photos come from R2 (uploaded through the Photo Upload page into wholesale/, one row per
           -- file in r2_media_files). The function turns the key into a resized link.
           'photo_key', r2_photo_key(pk.model_number),
           -- A set's pieces: one photo per piece that has one (at most 6), so the AI sees the pieces too.
           'component_photos', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'model_number', x.model_number, 'description', x.description,
                      'quantity', x.quantity, 'key', x.k) order by x.ord)
             from (
               select c.model_number, c.description, r.quantity, r2_photo_key(c.model_number) as k,
                      row_number() over (order by r.sequence_no nulls last, c.model_number) as ord
               from product_relations r
               join product_info_master c on c.id = r.child_product_id
               where r.parent_product_id = pk.product_id and r.active
             ) x
             where x.k is not null and x.ord <= 6
           ), '[]'::jsonb),
           -- A key only counts as "has a fact" when its value is non-null
           -- and not one of the empty placeholders a NOT NULL DEFAULT
           -- column can produce ('[]' / '{}' / '""') - see header note.
           'has_required_facts', coalesce((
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
           ), true),
           'select_has_required_facts', case when sp.prompt_version_id is null then null else coalesce((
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
           ), true) end,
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
  join fm on fm.item_id = pk.id
  left join write_prompt wp on wp.item_id = pk.id
  join write_facts  wf on wf.item_id = pk.id
  left join select_prompt sp on sp.item_id = pk.id
  left join select_facts  sf on sf.item_id = pk.id
  -- an item of a scope written field by field needs no Prompt Manager prompt; any other item still does
  where wp.item_id is not null or fm.on_fields;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

CREATE OR REPLACE FUNCTION public.wf2_flag_unprocessable(p_batch_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  v_n int;
  v_marketplace_code text;
begin
  select m.marketplace_code into v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  update batch_items bi
  set workflow2_status = 'FAILED',
      ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                     || jsonb_build_object('fail_reason', 'NO_MAPPING_FOR_CATEGORY'),
      updated_at = now()
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'PENDING'
    and bi.product_id is not null
    and resolve_prompt_version(v_marketplace_code, bi.internal_category, bi.internal_item_type) is null
    and not coalesce(item_uses_field_prompts(v_marketplace_code, bi.internal_category, bi.internal_item_type), false)
    and not exists (
      select 1 from effective_mapping_rules(bi.mapping_set_id) r
      where r.source_type = 'GENERATED' and r.prompt_version_id is not null
    );
  get diagnostics v_n = row_count;

  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'NO_MAPPING_FOR_CATEGORY', 'BLOCKING',
         format('No AI prompt is configured for %s.',
                coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category'))
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'FAILED'
    and bi.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
    and not exists (select 1 from batch_issues bx
                    where bx.batch_item_id = bi.id and bx.issue_type = 'NO_MAPPING_FOR_CATEGORY');

  return v_n;
end;
$function$;
