-- sql/113: one row per model for the Payload Viewer's "Export batch CSV".
--
-- Read-only. Everything the Payload Viewer shows for an item, for the whole batch: Call 1's
-- content plan, config, system prompt, user message and raw response; the same four for Call 2;
-- Call 2's parsed copy; the fields written; and the model's collection group (Call 0).

create or replace function wf2_batch_payload_rows(p_batch_id uuid)
returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'model_number',   bi.model_number,
           'status',         bi.workflow2_status,
           'selection_result', bi.selection_result,
           'category',       bi.internal_category,
           'item_type',      bi.internal_item_type,
           'select_prompt',  case when bi.selection_prompt_code is null then null
                                  else bi.selection_prompt_code || ' v' || coalesce(bi.selection_prompt_version::text, '?') end,
           'write_prompt',   case when bi.prompt_code is null then null
                                  else bi.prompt_code || ' v' || coalesce(bi.prompt_version::text, '?') end,
           'called_at',      bi.ai_responses ->> 'last_called_at',
           'plan',           bi.ai_responses -> 'last_selection_parsed',
           'copy',           bi.ai_responses -> 'last_parsed',
           'select_config',  bi.ai_responses -> 'last_selection_model_config',
           'select_system',  bi.ai_responses ->> 'last_selection_sent_system',
           'select_user',    bi.ai_responses ->> 'last_selection_sent_user',
           'select_raw',     bi.ai_responses ->> 'last_selection_raw',
           'write_config',   bi.ai_responses -> 'last_model_config',
           'write_system',   bi.ai_responses ->> 'sent_system_prompt',
           'write_user',     bi.ai_responses ->> 'sent_user_message',
           'write_raw',      bi.ai_responses ->> 'last_raw',
           'fields',         coalesce((select jsonb_agg(jsonb_build_object(
                                 'field_key', mf.field_key, 'instance', v.field_instance,
                                 'value', v.export_text, 'edited', v.override_value is not null)
                                 order by mf.field_key, v.field_instance)
                             from batch_field_values v
                             join marketplace_fields mf on mf.id = v.marketplace_field_id
                             where v.batch_item_id = bi.id), '[]'::jsonb),
           'collection',     (select jsonb_build_object('name', coalesce(nullif(c.catalog_name, ''), c.generated_name),
                                                        'catalog_name', c.catalog_name,
                                                        'generated_name', c.generated_name,
                                                        'copy', c.collection_copy,
                                                        'status', c.status)
                              from batch_collections c
                              where c.batch_id = bi.batch_id and bi.model_number = any (c.members)
                              limit 1)
         ) order by bi.input_position nulls last, bi.model_number), '[]'::jsonb)
  from batch_items bi
  where bi.batch_id = p_batch_id;
$$;

revoke all on function wf2_batch_payload_rows(uuid) from public, anon, authenticated;
grant execute on function wf2_batch_payload_rows(uuid) to service_role;
