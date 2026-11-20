-- =============================================================
-- 149_review_row_note.sql · review_rows says why a model failed
--
-- A batch started from the Review Table fills in while you watch; a model that cannot be generated (not in the catalog, no prompt for
-- its category, skipped for missing facts) needs a reason next to it. review_rows now returns `note` with the same wording as
-- "Download results" (wf2_batch_results): the reason for a failed model, or "Color variant of X" for an adapted one.
-- =============================================================

create or replace function review_rows(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(row_json order by pos), '[]'::jsonb)
  from (
    select coalesce(bi.input_position, 2147483647) as pos,
           jsonb_build_object(
             'batch_item_id', bi.id,
             'model_number',  bi.model_number,
             'marketplace',   m.marketplace_name,
             'marketplace_code', m.marketplace_code,
             'status',        case bi.workflow2_status when 'GENERATED' then 'Generated'
                                                        when 'FAILED' then 'Failed' else 'Waiting' end,
             'note',          case
                                when bi.workflow2_status = 'FAILED' then
                                  case
                                    when bi.product_info_status = 'MISSING' then 'Not in the product catalog'
                                    when bi.ai_responses ->> 'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
                                      then 'No prompt for ' || coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category')
                                    when bi.ai_responses ->> 'last_raw' like 'SKIPPED:%'
                                      then btrim(substring(bi.ai_responses ->> 'last_raw' from 'SKIPPED:\s*(.*)$'))
                                    else 'Generation failed'
                                  end
                                when bi.workflow2_status = 'GENERATED' and bi.ai_responses -> 'adapted_from' is not null
                                  then 'Color variant of ' || (bi.ai_responses -> 'adapted_from' ->> 'model_number')
                                else null end,
             'review_status', coalesce(rs.status, 'pending'),
             'review_reason', rs.reason,
             'review_by',     rs.created_by,
             'photo_key',     r2_photo_key(bi.model_number),
             'category',      bi.internal_category,
             'item_type',     bi.internal_item_type,
             'ai',            coalesce(bi.ai_responses -> 'last_parsed', '{}'::jsonb),
             'cells', coalesce((
                select jsonb_object_agg(v.field, jsonb_build_object(
                         'value', v.value, 'version_id', v.id, 'source', v.source, 'by', v.created_by, 'at', v.created_at))
                from (select distinct on (field) * from review_cell_versions
                      where batch_item_id = bi.id order by field, id desc) v), '{}'::jsonb),
             'notes', coalesce((
                select jsonb_agg(jsonb_build_object(
                         'id', n.id, 'field', n.field, 'kind', n.kind, 'body', n.body, 'resolved', n.resolved,
                         'resolved_by', n.resolved_by, 'by', n.created_by, 'at', n.created_at) order by n.id)
                from review_cell_notes n where n.batch_item_id = bi.id), '[]'::jsonb)
           ) as row_json
    from batch_items bi
    join batches b on b.id = bi.batch_id
    join marketplaces m on m.id = b.marketplace_id
    left join review_item_status rs on rs.batch_item_id = bi.id
    where bi.batch_id = p_batch_id
  ) x
$$;

revoke all on function review_rows(uuid) from public, anon, authenticated;
grant execute on function review_rows(uuid) to service_role;
