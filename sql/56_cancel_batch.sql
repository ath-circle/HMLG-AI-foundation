-- =============================================================
-- 56_cancel_batch.sql · Stop a running batch from the web form
--
-- wf2_next_items() (sql/20_item_image.sql) only ever picks up items whose
-- workflow2_status is still PENDING, and handleProcess() in listing-api
-- only re-chains itself (spawnRound) while wf2_batch_status() reports
-- pending > 0. So flipping every PENDING item straight to FAILED is
-- enough to make the in-flight chain stop on its own next round-trip -
-- no separate "stop" signal needs to be threaded through the chain.
-- Items already GENERATED are left untouched.
-- =============================================================

create or replace function wf2_cancel_batch(
  p_batch_id uuid
) returns jsonb
language plpgsql
as $$
declare
  v_cancelled int;
  v_generated int;
  v_total     int;
begin
  update batch_items
     set workflow2_status = 'FAILED'
   where batch_id = p_batch_id
     and workflow2_status = 'PENDING';
  get diagnostics v_cancelled = row_count;

  select count(*) filter (where workflow2_status = 'GENERATED'),
         count(*)
    into v_generated, v_total
    from batch_items
   where batch_id = p_batch_id;

  update batches
     set status = 'CANCELLED',
         completed_at = now()
   where id = p_batch_id
     and status <> 'CANCELLED';

  return jsonb_build_object(
    'cancelled', v_cancelled,
    'generated', v_generated,
    'total',     v_total
  );
end;
$$;

revoke all on function wf2_cancel_batch(uuid) from public, anon, authenticated;
grant execute on function wf2_cancel_batch(uuid) to service_role;
