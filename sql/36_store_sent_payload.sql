-- =============================================================
-- 36_store_sent_payload.sql · Keep what was actually sent, not just what came back
--
-- ai_responses already kept last_raw / last_parsed - the AI's side of the
-- call. The system prompt and the rendered user message (real product data
-- filled into the template) were built in the Edge Function and thrown away
-- right after the fetch. There was no way to answer "what exactly did we
-- send for this product" after the fact - only "what did it say back".
--
-- Body is copied verbatim from the live wf2_write_result (read back with
-- pg_get_functiondef rather than from an older draft in this repo, which had
-- drifted from what is actually deployed) with two additions: two new
-- optional parameters, and one more key written into ai_responses. Nothing
-- about the fan-out logic changes.
-- =============================================================

create or replace function wf2_write_result(
  p_batch_item_id uuid,
  p_raw_text      text,
  p_parsed        jsonb,
  p_sent_system   text default null,
  p_sent_user     text default null
) returns int
language plpgsql
as $$
declare
  v_written  int := 0;
  v_item     record;
  v_rule     record;
  v_value    jsonb;
  v_text     text;
  v_path     text;
  v_key      text;
  v_idx      int;
begin
  select bi.*, bi.mapping_set_id as ms_id, bi.template_version_id as tv_id
    into v_item
  from batch_items bi where bi.id = p_batch_item_id;
  if not found then
    raise exception 'batch_item not found: %', p_batch_item_id;
  end if;

  update batch_items set
    ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'last_raw',           p_raw_text,
      'last_parsed',        p_parsed,
      'last_called_at',     now(),
      'sent_system_prompt', p_sent_system,
      'sent_user_message',  p_sent_user
    )),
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

revoke all on function wf2_write_result(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function wf2_write_result(uuid, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function wf2_write_result(uuid, text, jsonb, text, text) to service_role;

-- The three-argument overload is unused now that the Edge Function always
-- passes five, but PostgreSQL keeps both signatures once defined. Drop the
-- old one so there is exactly one wf2_write_result to reason about.
drop function if exists wf2_write_result(uuid, text, jsonb);


-- -------------------------------------------------------------
-- wf2_item_detail · everything about one generated item, for the admin viewer
-- -------------------------------------------------------------
create or replace function wf2_item_detail(p_batch_item_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'batch_item_id',     bi.id,
    'batch_code',        b.batch_code,
    'model_number',      bi.model_number,
    'status',            bi.workflow2_status,
    'selection_result',  bi.selection_result,
    'category',          bi.internal_category,
    'item_type',         bi.internal_item_type,
    'prompt_code',       pv.prompt_code,
    'prompt_version',    pv.version,
    'sent_system_prompt', bi.ai_responses->>'sent_system_prompt',
    'sent_user_message',  bi.ai_responses->>'sent_user_message',
    'raw_response',        bi.ai_responses->>'last_raw',
    'parsed_response',     bi.ai_responses->'last_parsed',
    'called_at',            bi.ai_responses->>'last_called_at',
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
  left join prompt_versions pv on pv.id = (
    select v.prompt_version_id from batch_field_values v
    where v.batch_item_id = bi.id and v.prompt_version_id is not null limit 1
  )
  where bi.id = p_batch_item_id;
$$;

revoke all on function wf2_item_detail(uuid) from public, anon, authenticated;
grant execute on function wf2_item_detail(uuid) to service_role;


-- -------------------------------------------------------------
-- wf2_list_batches · recent batches, for the admin viewer's picker
-- -------------------------------------------------------------
create or replace function wf2_list_batches(p_limit int default 20)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'batch_id', b.id, 'batch_code', b.batch_code,
    'created_at', b.created_at, 'status', b.status,
    'item_count', (select count(*) from batch_items i where i.batch_id = b.id)
  ) order by b.created_at desc), '[]'::jsonb)
  from (select * from batches order by created_at desc limit p_limit) b;
$$;

revoke all on function wf2_list_batches(int) from public, anon, authenticated;
grant execute on function wf2_list_batches(int) to service_role;
