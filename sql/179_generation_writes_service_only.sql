-- =============================================================
-- 179_generation_writes_service_only.sql · Generation results can only be written by the Edge Functions
--
-- Before: any active account, even a reviewer, could UPDATE batch_items / batches directly through REST (policies from
-- the early, Airtable-era design) and could call wf2_write_result and four related RPCs as itself. That overwrites the
-- AI's original output without going through Copy Table's versioning (review_cell_versions).
-- Nothing uses those paths any more: no page in web/ touches these tables or RPCs, no SQL function calls the RPCs, and
-- listing-api (service_role, which bypasses RLS) does every write.
--
-- Now:
--   * wf2_write_result, wf2_generate_field_values, claim_batch_item, release_batch_item, submit_field_override can be
--     executed by service_role only;
--   * batches, batch_items, batch_field_values and batch_issues keep their SELECT policy for signed-in accounts and lose
--     the INSERT / UPDATE policies (RLS on, no write policy = no write for anon / authenticated).
--
-- Rollback (restores exactly the old behaviour):
--   grant execute on function <each of the five> to anon, authenticated;
--   create policy batches_ins on batches for insert to authenticated
--     with check (current_role_is(array['reviewer','editor','admin']));
--   create policy batches_upd on batches for update to authenticated
--     using (current_role_is(array['admin']) or assigned_to = auth.uid() or assigned_to is null);
--   create policy batch_items_ins on batch_items for insert to authenticated
--     with check (current_role_is(array['reviewer','editor','admin']));
--   create policy batch_items_upd on batch_items for update to authenticated
--     using (current_role_is(array['admin']) or locked_by is null or locked_by = auth.uid()
--            or locked_at < now() - interval '15 minutes');
--   create policy bfv_ins on batch_field_values for insert to authenticated
--     with check (current_role_is(array['reviewer','editor','admin']));
--   create policy bfv_upd on batch_field_values for update to authenticated using (current_user_active());
--   create policy bissue_ins on batch_issues for insert to authenticated with check (current_user_active());
--   create policy bissue_upd on batch_issues for update to authenticated using (current_user_active());
-- =============================================================

revoke execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function wf2_generate_field_values(uuid) from public, anon, authenticated;
revoke execute on function claim_batch_item(uuid) from public, anon, authenticated;
revoke execute on function release_batch_item(uuid) from public, anon, authenticated;
revoke execute on function submit_field_override(uuid, timestamp with time zone, jsonb, text, text) from public, anon, authenticated;

grant execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text, jsonb, jsonb, jsonb) to service_role;
grant execute on function wf2_generate_field_values(uuid) to service_role;
grant execute on function claim_batch_item(uuid) to service_role;
grant execute on function release_batch_item(uuid) to service_role;
grant execute on function submit_field_override(uuid, timestamp with time zone, jsonb, text, text) to service_role;

drop policy if exists batches_ins on batches;
drop policy if exists batches_upd on batches;
drop policy if exists batch_items_ins on batch_items;
drop policy if exists batch_items_upd on batch_items;
drop policy if exists bfv_ins on batch_field_values;
drop policy if exists bfv_upd on batch_field_values;
drop policy if exists bissue_ins on batch_issues;
drop policy if exists bissue_upd on batch_issues;
