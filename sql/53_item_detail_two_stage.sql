-- =============================================================
-- 53_item_detail_two_stage.sql · wf2_item_detail() surfaces the SELECT
-- stage too, and stops relying on batch_field_values for prompt
-- attribution
--
-- Two fixes in one, since both touch the same function:
--
-- 1. prompt_code/prompt_version were read via a join through
--    batch_field_values.prompt_version_id - which only has a row when
--    mapping_rules exist for that marketplace/category (true for very
--    little of the catalog, see sql/51's comment). Most items already
--    showed "prompt ? v?" in the Payload Viewer despite batch_items
--    having the real prompt_code/version sitting right there since
--    sql/51. Switched to read batch_items directly.
--
-- 2. Adds the SELECT-stage fields (sql/52) so the web form's Payload
--    Viewer can show the Content Plan alongside the final copy:
--    selection_prompt_code/version, selection_sent_system_prompt/
--    selection_sent_user_message, selection_raw_response/
--    selection_parsed_response. All null for a legacy single-stage item.
-- =============================================================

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
    'raw_response',        bi.ai_responses->>'last_raw',
    'parsed_response',     bi.ai_responses->'last_parsed',
    'called_at',            bi.ai_responses->>'last_called_at',
    'selection_prompt_code',        bi.selection_prompt_code,
    'selection_prompt_version',     bi.selection_prompt_version,
    'selection_sent_system_prompt', bi.ai_responses->>'last_selection_sent_system',
    'selection_sent_user_message',  bi.ai_responses->>'last_selection_sent_user',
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
