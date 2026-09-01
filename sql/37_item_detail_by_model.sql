-- =============================================================
-- 37_item_detail_by_model.sql · Look the item up by what the UI already has
--
-- wf2_batch_status() (which the admin viewer calls to list a batch's items)
-- reports model_number, not batch_item_id - that id was never meant to leave
-- the server before. Rather than growing that response just to hand back an
-- id, wf2_item_detail takes batch_id + model_number instead, which is what
-- every caller actually has in hand.
-- =============================================================

create or replace function wf2_item_detail(p_batch_id uuid, p_model_number text)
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
  where bi.batch_id = p_batch_id and bi.model_number = p_model_number
  limit 1;
$$;

drop function if exists wf2_item_detail(uuid);

revoke all on function wf2_item_detail(uuid, text) from public, anon, authenticated;
grant execute on function wf2_item_detail(uuid, text) to service_role;
