-- =============================================================
-- 58_store_model_config.sql · Record which model/config actually made each call
--
-- wf2_write_result() already stores exactly what was sent as system/user
-- messages (sent_system_prompt, sent_user_message, and their selection_*
-- counterparts) so a past call's real inputs never need reconstructing from
-- the (possibly since-edited) live prompt_versions row. The model config
-- (model name, max_completion_tokens, etc.) had no equivalent - the Payload
-- Viewer and Airtable's Live Info could only ever show the *current*
-- prompt_versions.model_config, which drifts from what a specific past item
-- actually used the moment someone republishes with a different Model
-- (exactly the kind of switch this project has been making a lot of lately).
--
-- Adds p_model_config / p_selection_model_config, stored the same
-- coalesce-safe way as every other field here.
-- =============================================================

drop function if exists wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text, jsonb);

create or replace function wf2_write_result(
  p_batch_item_id uuid,
  p_raw_text text,
  p_parsed jsonb,
  p_sent_system text default null,
  p_sent_user text default null,
  p_prompt_version_id uuid default null,
  p_selection_prompt_version_id uuid default null,
  p_selection_raw text default null,
  p_selection_parsed jsonb default null,
  p_selection_sent_system text default null,
  p_selection_sent_user text default null,
  p_validation jsonb default null,
  p_model_config jsonb default null,
  p_selection_model_config jsonb default null
) returns integer
language plpgsql
as $$
declare
  v_written        int := 0;
  v_item           record;
  v_rule           record;
  v_value          jsonb;
  v_text           text;
  v_path           text;
  v_key            text;
  v_idx            int;
  v_prompt_code    text;
  v_prompt_ver     int;
  v_sel_code       text;
  v_sel_ver        int;
begin
  select bi.*, bi.mapping_set_id as ms_id, bi.template_version_id as tv_id
    into v_item
  from batch_items bi where bi.id = p_batch_item_id;
  if not found then
    raise exception 'batch_item not found: %', p_batch_item_id;
  end if;

  if p_prompt_version_id is not null then
    select prompt_code, version into v_prompt_code, v_prompt_ver
    from prompt_versions where id = p_prompt_version_id;
  end if;

  if p_selection_prompt_version_id is not null then
    select prompt_code, version into v_sel_code, v_sel_ver
    from prompt_versions where id = p_selection_prompt_version_id;
  end if;

  update batch_items set
    ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'last_raw',                    p_raw_text,
      'last_parsed',                 p_parsed,
      'last_called_at',              now(),
      'sent_system_prompt',          p_sent_system,
      'sent_user_message',           p_sent_user,
      'last_model_config',           p_model_config,
      'last_selection_raw',          p_selection_raw,
      'last_selection_parsed',       p_selection_parsed,
      'last_selection_sent_system',  p_selection_sent_system,
      'last_selection_sent_user',    p_selection_sent_user,
      'last_selection_model_config', p_selection_model_config,
      'last_validation',             p_validation
    )),
    prompt_version_id = coalesce(p_prompt_version_id, batch_items.prompt_version_id),
    prompt_code       = coalesce(v_prompt_code,        batch_items.prompt_code),
    prompt_version    = coalesce(v_prompt_ver,          batch_items.prompt_version),
    selection_prompt_version_id = coalesce(p_selection_prompt_version_id, batch_items.selection_prompt_version_id),
    selection_prompt_code       = coalesce(v_sel_code,                     batch_items.selection_prompt_code),
    selection_prompt_version    = coalesce(v_sel_ver,                      batch_items.selection_prompt_version),
    workflow2_status = case when p_parsed is null then 'FAILED' else 'GENERATED' end,
    updated_at = now()
  where id = p_batch_item_id;

  if p_parsed is null then
    return 0;
  end if;

  for v_rule in
    select r.rule_id, r.output_path, r.target_sheet,
           r.target_field_key, r.target_field_instance,
           r.prompt_version_id,
           mf.id as marketplace_field_id
    from effective_mapping_rules(v_item.ms_id) r
    left join marketplace_fields mf
           on mf.template_version_id = v_item.tv_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  loop
    if v_rule.marketplace_field_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'MAPPING_TARGET_NOT_IN_TEMPLATE', 'WARNING',
              format('Mapping target %s[%s] does not exist in this template.',
                     v_rule.target_field_key, v_rule.target_field_instance));
      continue;
    end if;

    v_path := v_rule.output_path;
    if v_path is null then continue; end if;
    v_path := regexp_replace(v_path, '^\$\.', '');

    if v_path ~ '\[\d+\]$' then
      v_key := regexp_replace(v_path, '\[\d+\]$', '');
      v_idx := (regexp_match(v_path, '\[(\d+)\]$'))[1]::int;
      v_value := p_parsed -> v_key -> v_idx;
    else
      v_key := v_path;
      v_value := p_parsed -> v_key;
    end if;

    if v_value is null or v_value = 'null'::jsonb then
      continue;
    end if;

    v_text := case jsonb_typeof(v_value)
                when 'string' then v_value #>> '{}'
                when 'array'  then (
                  select string_agg(
                           case when jsonb_typeof(e) = 'string' then e #>> '{}' else e::text end,
                           E'\n\n'
                         )
                  from jsonb_array_elements(v_value) e
                )
                when 'null'   then null
                else v_value #>> '{}'
              end;

    if v_text is null or btrim(v_text) = '' then
      continue;
    end if;

    insert into batch_field_values (
      batch_item_id, marketplace_field_id, mapping_rule_id,
      sheet_key, row_index, field_instance, value_type,
      prompt_version_id, system_value, final_value, export_text, qa_status
    ) values (
      p_batch_item_id, v_rule.marketplace_field_id, v_rule.rule_id,
      coalesce(v_rule.target_sheet, 'PRIMARY'), 1, v_rule.target_field_instance, 'TEXT',
      v_rule.prompt_version_id, v_value, to_jsonb(v_text), v_text, 'PASS'
    )
    on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id)
    do update set
      system_value      = excluded.system_value,
      final_value        = case when batch_field_values.override_value is not null
                               then batch_field_values.final_value
                               else excluded.final_value end,
      export_text        = case when batch_field_values.override_value is not null
                               then batch_field_values.export_text
                               else excluded.export_text end,
      mapping_rule_id    = excluded.mapping_rule_id,
      prompt_version_id  = excluded.prompt_version_id,
      updated_at         = now();

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;

grant execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text, jsonb, jsonb, jsonb) to service_role;

-- -------------------------------------------------------------
-- wf2_item_detail(): surface the stored model configs alongside the
-- existing sent_system_prompt/sent_user_message trace. Same signature as
-- sql/53 - no drop needed.
-- -------------------------------------------------------------
create or replace function wf2_item_detail(p_batch_id uuid, p_model_number text)
returns jsonb
language sql
stable
as $function$
  select jsonb_build_object(
    'batch_item_id',     bi.id,
    'batch_code',        b.batch_code,
    'model_number',      bi.model_number,
    'status',            bi.workflow2_status,
    'selection_result',  bi.selection_result,
    'category',          bi.internal_category,
    'item_type',         bi.internal_item_type,
    'prompt_code',       bi.prompt_code,
    'prompt_version',    bi.prompt_version,
    'sent_system_prompt', bi.ai_responses->>'sent_system_prompt',
    'sent_user_message',  bi.ai_responses->>'sent_user_message',
    'model_config',        bi.ai_responses->'last_model_config',
    'raw_response',        bi.ai_responses->>'last_raw',
    'parsed_response',     bi.ai_responses->'last_parsed',
    'called_at',            bi.ai_responses->>'last_called_at',
    'selection_prompt_code',        bi.selection_prompt_code,
    'selection_prompt_version',     bi.selection_prompt_version,
    'selection_sent_system_prompt', bi.ai_responses->>'last_selection_sent_system',
    'selection_sent_user_message',  bi.ai_responses->>'last_selection_sent_user',
    'selection_model_config',       bi.ai_responses->'last_selection_model_config',
    'selection_raw_response',       bi.ai_responses->>'last_selection_raw',
    'selection_parsed_response',    bi.ai_responses->'last_selection_parsed',
    'field_values', coalesce((
      select jsonb_agg(jsonb_build_object(
        'field_key',    mf.field_key,
        'instance',     v.field_instance,
        'system_value', v.system_value,
        'final_value',  v.export_text,
        'overridden',   v.override_value is not null
      ) order by mf.field_key, v.field_instance)
      from batch_field_values v
      join marketplace_fields mf on mf.id = v.marketplace_field_id
      where v.batch_item_id = bi.id
    ), '[]'::jsonb)
  )
  from batch_items bi
  join batches b on b.id = bi.batch_id
  where bi.batch_id = p_batch_id and bi.model_number = p_model_number
  limit 1;
$function$;

grant execute on function wf2_item_detail(uuid, text) to service_role;
