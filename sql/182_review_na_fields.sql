-- =============================================================
-- 182_review_na_fields.sql · the review table greys out cells the published rules do not write
--
-- review_na_fields(marketplace, category, item type) = the fields the published field rules switch off for that
-- product (enabled = false, or no rule for it at all). Only for a scope written field by field; other scopes get null
-- (the page then shows only the fields that exist in the data).
-- review_rows returns it as `na`.
-- =============================================================

create or replace function review_na_fields(p_marketplace_code text, p_category text, p_item_type text)
returns jsonb
language sql
stable
as $$
  with c as (select field_rules_resolve(p_marketplace_code, p_category, p_item_type) -> 'fields' as f)
  select case
    when coalesce((c.f #>> '{*,use_field_prompts}')::boolean, false) then
      coalesce((select jsonb_agg(x.n order by x.n)
                from (select n from unnest(array['product_name', 'item_highlight', 'product_description', 'feature_bullets']) n
                      where c.f -> n is null or coalesce((c.f -> n ->> 'enabled')::boolean, true) = false) x), '[]'::jsonb)
    else null end
  from c
$$;
revoke all on function review_na_fields(text, text, text) from public, anon, authenticated;
grant execute on function review_na_fields(text, text, text) to service_role;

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
             'fail',          case when bi.workflow2_status = 'FAILED' then review_fail_reason(bi) end,
             'note',          case
                                when bi.workflow2_status = 'FAILED' then review_fail_reason(bi) ->> 'note'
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
             'na',            review_na_fields(m.marketplace_code, bi.internal_category, bi.internal_item_type),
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

revoke all on function review_fail_reason(batch_items), review_rows(uuid) from public, anon, authenticated;
grant execute on function review_fail_reason(batch_items), review_rows(uuid) to service_role;
