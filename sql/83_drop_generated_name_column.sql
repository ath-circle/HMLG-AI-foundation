-- =============================================================
-- 83_drop_generated_name_column.sql · Only final_name counts, so stop
-- persisting generated_name at all
--
-- Two related decisions from the person running this:
--   1. Uniqueness ("is this name already taken") should only look at
--      final_name — a name AI merely suggested but nobody confirmed yet
--      isn't really "taken", and blocking on it was making generation
--      needlessly conservative (two different collections could easily
--      get the same unconfirmed suggestion; that's fine, only a collision
--      between two *confirmed* names is a real problem).
--   2. generated_name itself doesn't need to live in Supabase at all — the
--      raw AI suggestion is still fully recoverable from raw_response
--      (the exact JSON the AI returned) for anyone who needs to see it;
--      the separate column was purely a convenience that's no longer
--      pulling its weight once nothing checks it for uniqueness.
--
-- listing-api still returns a generated_name in the generate_collection_names
-- response (computed in-memory for that one request, from the AI call) so
-- the web form can prefill the editable box - it just never gets written
-- to this table. Only final_name, set once a person actually confirms,
-- does.
-- =============================================================

alter table collection_marketplace_names drop column if exists generated_name;

-- Re-point at final_name only (was final_name ?? generated_name). Return
-- shape changed (dropped generated_name), so the old signature has to go
-- first — create or replace can't change a function's OUT columns.
drop function if exists collection_marketplace_names_all();

create or replace function collection_marketplace_names_all()
returns table(collection_name text, final_name text)
language sql
stable
as $$
  select collection_name, final_name
  from collection_marketplace_names
  where final_name is not null;
$$;

revoke all on function collection_marketplace_names_all() from public, anon, authenticated;
grant execute on function collection_marketplace_names_all() to service_role;
