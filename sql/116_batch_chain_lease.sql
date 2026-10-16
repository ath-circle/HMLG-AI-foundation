-- sql/116: one live "chain" per batch, and a place to record why a chain stopped.
--
-- Generation runs as a chain of rounds (listing-api "process" calls itself). wf2_next_items
-- only reads, it does not claim, so two chains on one batch would write the same models
-- twice. Before this, nothing could safely restart a chain that died, so a batch whose
-- chain broke (one failed database call was enough) sat PENDING until somebody pressed
-- Generate again.
--
-- A lease on batches.summary keeps it to one chain:
--   * a chain holds the lease under its own token and passes the token to the next round;
--   * the lease runs out after p_seconds, so a dead chain frees the batch by itself;
--   * a restart ("resume") uses a fresh token, so it only gets in once the old lease is gone.
-- batches.summary was unused, so nothing else reads these keys.
--
-- listing-api treats a missing function here as "no lease" and runs as before, so this file
-- can be applied before or after the function is deployed.

create or replace function wf2_acquire_lease(p_batch_id uuid, p_token text, p_seconds int default 180)
returns boolean
language plpgsql as $$
declare v_n int;
begin
  update batches
     set summary = coalesce(summary, '{}'::jsonb)
                   || jsonb_build_object('lease_token', p_token,
                                         'lease_until', now() + make_interval(secs => p_seconds))
   where id = p_batch_id
     and ( summary ->> 'lease_token' is null
        or summary ->> 'lease_token' = p_token
        or coalesce((summary ->> 'lease_until')::timestamptz, '-infinity') < now() );
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

create or replace function wf2_release_lease(p_batch_id uuid, p_token text)
returns void
language sql as $$
  update batches set summary = summary - 'lease_token' - 'lease_until'
   where id = p_batch_id and summary ->> 'lease_token' = p_token;
$$;

-- Why the chain last stopped or stumbled (shown in the Payload Viewer / for support).
create or replace function wf2_note_chain_error(p_batch_id uuid, p_message text, p_streak int, p_gave_up boolean)
returns void
language sql as $$
  update batches
     set summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object(
           'last_error',    left(coalesce(p_message, ''), 500),
           'last_error_at', now(),
           'error_streak',  p_streak,
           'chain_stopped', p_gave_up)
   where id = p_batch_id;
$$;

-- A round that finished without an error clears the streak.
create or replace function wf2_clear_chain_error(p_batch_id uuid)
returns void
language sql as $$
  update batches set summary = summary - 'error_streak' - 'chain_stopped'
   where id = p_batch_id and (summary ? 'error_streak' or summary ? 'chain_stopped');
$$;

revoke all on function wf2_acquire_lease(uuid, text, int), wf2_release_lease(uuid, text),
  wf2_note_chain_error(uuid, text, int, boolean), wf2_clear_chain_error(uuid)
  from public, anon, authenticated;
grant execute on function wf2_acquire_lease(uuid, text, int), wf2_release_lease(uuid, text),
  wf2_note_chain_error(uuid, text, int, boolean), wf2_clear_chain_error(uuid)
  to service_role;
