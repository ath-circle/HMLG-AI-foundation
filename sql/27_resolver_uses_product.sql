-- =============================================================
-- 27_resolver_uses_product.sql · Read the taxonomy off the product
--
-- The category and item type now live on product_info_master, derived by
-- splitting the website value. wf2_next_items no longer has to join the
-- crosswalk to work out what a product is - it just reads two columns. The
-- crosswalk is consulted once at import time by derive_product_taxonomy(),
-- not on every generation.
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
           bi.template_version_id,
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


-- -------------------------------------------------------------
-- Batch items carry the taxonomy too, so a batch stays readable after the
-- fact even if a product is later re-classified.
-- -------------------------------------------------------------
alter table batch_items
  add column if not exists internal_category text;

create or replace function wf2_prepare_batch(
  p_batch_code       text,
  p_marketplace_code text,
  p_model_numbers    text[]
) returns uuid
language plpgsql
as $$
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

  with new_models as (
    select distinct mn.model_number
    from unnest(p_model_numbers) as mn(model_number)
    where mn.model_number is not null and btrim(mn.model_number) <> ''
      and not exists (
        select 1 from batch_items bi
        where bi.batch_id = v_batch_id and bi.model_number = mn.model_number)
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
    product_info_status, attribute_status, workflow1_status, workflow2_status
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
    case when p.id is null then 'FAILED' else 'PENDING' end
  from ins_records ir
  left join product_info_master p on p.model_number = ir.model_number
  left join marketplace_categories mc
         on mc.marketplace_id = v_marketplace_id
        and mc.internal_category_code = p.internal_category_code
        and mc.active
  left join template_versions tv
         on tv.marketplace_id = v_marketplace_id and tv.status = 'ACTIVE'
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
$$;

grant execute on function wf2_prepare_batch(text, text, text[]) to service_role;
