-- =============================================================
-- 19_batch_status.sql · Progress endpoint for the web form
--
-- The browser posts a batch and then polls this for progress. Everything the
-- UI needs comes from one call so the page never has to stitch several
-- requests together.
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
        -- Show the generated name as soon as it lands so the user sees real
        -- output arriving rather than just a counter moving.
        'product_name', (
          select v.export_text
          from batch_field_values v
          join marketplace_fields f on f.id = v.marketplace_field_id
          where v.batch_item_id = i.id and f.field_key = 'core::productName'
          limit 1
        ),
        'note', case
          when i.product_info_status = 'MISSING' then 'Not in product catalog'
          when i.workflow2_status = 'FAILED'     then 'Generation failed'
          when i.workflow2_status = 'PENDING'    then 'Waiting'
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
