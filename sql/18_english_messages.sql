-- =============================================================
-- 18_english_messages.sql
-- Every string that a user can end up reading -- in Airtable, in an error
-- toast, in batch_issues -- is switched to English. Code comments stay as
-- working notes; only user-facing text changes.
-- =============================================================

-- -------------------------------------------------------------
-- prompt_publish: validation errors surface directly in Airtable's Live Info
-- -------------------------------------------------------------
create or replace function prompt_publish(
  p_prompt_code             text,
  p_marketplace_code        text,
  p_category_code           text,
  p_system_prompt           text,
  p_optimization_preferences text,
  p_user_template           text,
  p_fact_whitelist          text[],
  p_attribute_whitelist     text[],
  p_required_any_of         text[],
  p_output_schema           jsonb,
  p_model_config            jsonb,
  p_notes                   text default null
) returns jsonb
language plpgsql
as $$
declare
  v_marketplace_id uuid;
  v_category_id    uuid;
  v_new_version    int;
  v_new_id         uuid;
  v_input_schema   jsonb;
  v_repointed      int := 0;
  v_slots          text[];
  v_missing        text[];
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  if p_system_prompt is null or btrim(p_system_prompt) = '' then
    raise exception 'System Prompt cannot be empty.';
  end if;

  if p_category_code is not null then
    select id into v_category_id
    from marketplace_categories
    where marketplace_id = v_marketplace_id and internal_category_code = p_category_code and active;
  end if;

  v_input_schema := jsonb_build_object(
    'fact_whitelist',      to_jsonb(coalesce(p_fact_whitelist, '{}')),
    'attribute_whitelist', to_jsonb(coalesce(p_attribute_whitelist, '{}')),
    'required_any_of',     to_jsonb(coalesce(p_required_any_of, '{}'))
  );

  -- Every slot in the template must be whitelisted, otherwise it renders as
  -- a permanent "(not provided)" line that quietly wastes tokens.
  select array_agg(distinct m[1]) into v_slots
  from regexp_matches(coalesce(p_user_template, ''), '\{(\w+)\}', 'g') m;

  if v_slots is not null then
    select array_agg(s) into v_missing
    from unnest(v_slots) s
    where s <> 'attributes'
      and not (s = any(coalesce(p_fact_whitelist, '{}')));

    if v_missing is not null and array_length(v_missing, 1) > 0 then
      raise exception
        'These slots appear in User Template but are missing from Fact Whitelist: %. Add them to the whitelist, or remove them from the template.',
        array_to_string(v_missing, ', ');
    end if;
  end if;

  select coalesce(max(version), 0) + 1 into v_new_version
  from prompt_versions where prompt_code = p_prompt_code;

  insert into prompt_versions (
    prompt_code, version, marketplace_id, marketplace_category_id,
    system_prompt, optimization_preferences, user_template,
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), p_user_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version))
  ) returning id into v_new_id;

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_new_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_new_id;

  -- Scoped to this prompt_code on purpose. Repointing every GENERATED rule
  -- would trample other prompts once more than one exists.
  update mapping_rules mr set prompt_version_id = v_new_id, updated_at = now()
  where mr.active
    and mr.prompt_version_id in (
      select id from prompt_versions where prompt_code = p_prompt_code
    );
  get diagnostics v_repointed = row_count;

  return jsonb_build_object(
    'prompt_version_id', v_new_id,
    'version',           v_new_version,
    'rules_repointed',   v_repointed,
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb),
    'unused_whitelist',  coalesce((
      select to_jsonb(array_agg(w))
      from unnest(coalesce(p_fact_whitelist, '{}')) w
      where not (w = any(coalesce(v_slots, '{}')))
    ), '[]'::jsonb)
  );
end;
$$;


-- -------------------------------------------------------------
-- prompt_current: the assembled_preview headings are read in Airtable
-- -------------------------------------------------------------
create or replace function prompt_current(p_prompt_code text default null)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_version_id',        pv.id,
    'prompt_code',              pv.prompt_code,
    'version',                  pv.version,
    'marketplace_code',         m.marketplace_code,
    'category_code',            mc.internal_category_code,
    'system_prompt',            pv.system_prompt,
    'optimization_preferences', pv.optimization_preferences,
    'user_template',            pv.user_template,
    'input_schema',             pv.input_schema,
    'output_schema',            pv.output_schema,
    'model_config',             pv.model_config,
    'status',                   pv.status,
    'activated_at',             pv.activated_at,
    'available_versions', (
      select jsonb_agg(v.version order by v.version)
      from prompt_versions v where v.prompt_code = pv.prompt_code
    ),
    'rules_using', (
      select count(*) from mapping_rules mr
      where mr.active and mr.prompt_version_id = pv.id
    ),
    -- Exactly what gets sent to the AI. Slots stay unfilled because the
    -- values differ per model number; the slot names are the stable part.
    'assembled_preview', concat(
      '========== SYSTEM MESSAGE ==========', E'\n',
      assemble_system_message(pv.system_prompt, pv.optimization_preferences), E'\n\n',
      '========== USER MESSAGE ==========', E'\n',
      '(each {slot} below is replaced with this product''s real data at generation time)', E'\n\n',
      coalesce(pv.user_template, '(empty)'), E'\n\n',
      '========== RESPONSE FORMAT ==========', E'\n',
      'OpenAI ', coalesce(pv.model_config->>'response_format', '?'),
      ' -- the response is validated against this schema:', E'\n',
      jsonb_pretty(coalesce(pv.output_schema, '{}'::jsonb))
    )
  )), '[]'::jsonb)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  left join marketplace_categories mc on mc.id = pv.marketplace_category_id
  where pv.status = 'ACTIVE'
    and (p_prompt_code is null or pv.prompt_code = p_prompt_code);
$$;


-- -------------------------------------------------------------
-- wf2_claim_failed_items: these messages land in the Notes column
-- -------------------------------------------------------------
create or replace function wf2_claim_failed_items(p_batch_id uuid)
returns jsonb
language plpgsql
as $$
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
    returning bi.id, bi.model_number, bi.product_info_status
  )
  select jsonb_agg(jsonb_build_object(
    'batch_item_id', c.id,
    'model_number',  c.model_number,
    'reason', case
      when c.product_info_status = 'MISSING' then 'MODEL_NOT_IN_CATALOG'
      else 'GENERATION_FAILED'
    end,
    'message', case
      when c.product_info_status = 'MISSING'
        then format('Model %s is not in the product catalog, so nothing was sent to the AI. Check the spelling, or import this product first.', c.model_number)
      else format('Generation failed for model %s.', c.model_number)
    end
  )) into v_result
  from claimed c;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;


-- -------------------------------------------------------------
-- wf2_log_missing_models / wf2_write_result issue messages
-- -------------------------------------------------------------
create or replace function wf2_log_missing_models(p_batch_id uuid)
returns int
language plpgsql
as $$
declare v_n int;
begin
  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'MODEL_NOT_IN_CATALOG', 'BLOCKING',
         format('Model %s is not in the product catalog.', bi.model_number)
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.product_info_status = 'MISSING'
    and not exists (
      select 1 from batch_issues bx
      where bx.batch_item_id = bi.id and bx.issue_type = 'MODEL_NOT_IN_CATALOG'
    );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;


-- -------------------------------------------------------------
-- wf2_prepare_batch: only the exception text changes
-- -------------------------------------------------------------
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
    current_stage = 'WF2_GENERATE',
    status        = 'IN_PROGRESS',
    updated_at    = now()
  returning id into v_batch_id;

  with new_models as (
    select distinct mn.model_number
    from unnest(p_model_numbers) as mn(model_number)
    where mn.model_number is not null and btrim(mn.model_number) <> ''
      and not exists (
        select 1 from batch_items bi
        where bi.batch_id = v_batch_id and bi.model_number = mn.model_number
      )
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
    item_role, internal_category_code, marketplace_category_id,
    template_version_id, mapping_set_id,
    product_info_status, attribute_status,
    workflow1_status, workflow2_status
  )
  select
    v_batch_id, ir.id, ir.model_number, p.id, p.data_version,
    p.mbs_type, p.internal_category_code, mc.id, tv.id,
    -- Specific category first, fall back to the marketplace-wide set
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
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text) to service_role;
grant execute on function prompt_current(text) to service_role;
grant execute on function wf2_claim_failed_items(uuid) to service_role;
grant execute on function wf2_log_missing_models(uuid) to service_role;
