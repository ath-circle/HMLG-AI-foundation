-- =============================================================
-- 147_review_photo.sql · the review table shows each model's R2 photo
--
-- review_rows (sql/146) now also returns photo_key: the model's own photo in R2 (r2_photo_key, sql/119), or null when it has
-- none. listing-api turns the key into a small thumbnail URL and a larger one for the page.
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
