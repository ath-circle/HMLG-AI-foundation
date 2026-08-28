-- =============================================================
-- 22_status_notes.sql · Say why an item failed, on the web page too
--
-- wf2_claim_failed_items already tells Airtable the real reason, but the
-- progress endpoint the browser polls still said "Generation failed" for a
-- product whose category simply has no rules yet. Two surfaces describing the
-- same row differently is how people lose trust in a status display.
-- =============================================================

create or replace function wf2_batch_status(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'batch_id',   b.id,
    'batch_code', b.batch_code,
    'status',     b.status,
    'stage',      b.current_stage,
    'total',      (select count(*) from batch_items i where i.batch_id = b.id),
    'generated',  (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'GENERATED'),
    'failed',     (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'FAILED'),
    'pending',    (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'PENDING'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'model_number', i.model_number,
        'status',       i.workflow2_status,
        -- Shown as soon as it lands, so the user sees real output arriving
        -- rather than only a counter moving.
        'product_name', (
          select v.export_text
          from batch_field_values v
          join marketplace_fields f on f.id = v.marketplace_field_id
          where v.batch_item_id = i.id and f.field_key = 'core::productName'
          limit 1
        ),
        'note', case
          when i.product_info_status = 'MISSING'
            then 'Not in the product catalog'
          when i.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
            then 'No rules yet for ' || coalesce(i.internal_category_code, 'this category')
          when i.workflow2_status = 'FAILED'  then 'Generation failed'
          when i.workflow2_status = 'PENDING' then 'Waiting'
          else null
        end
      ) order by i.created_at)
      from batch_items i where i.batch_id = b.id
    ), '[]'::jsonb)
  )
  from batches b
  where b.id = p_batch_id;
$$;

revoke all on function wf2_batch_status(uuid) from public, anon, authenticated;
grant execute on function wf2_batch_status(uuid) to service_role;
