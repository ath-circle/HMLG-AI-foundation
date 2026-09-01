-- =============================================================
-- 46_prompt_active_scopes.sql · list what's ACTIVE, so sync-prompts can spot
-- an orphan
--
-- Renaming an Airtable row's Prompt Code doesn't rename the prompt in
-- Supabase - it detaches that row from its history and starts a new,
-- unrelated one under the new code. The old code stays exactly as it was
-- last published: still ACTIVE, still holding whatever scope it had, with
-- no Airtable row left to manage or even see it. It surfaces later only as
-- a confusing "already live for one of these scopes" error on some other
-- prompt, with no way to tell from Airtable what's actually blocking it.
--
-- This function is the other half sync-prompts needs to catch that: after
-- a run, compare every ACTIVE prompt_code in Supabase against every
-- Prompt Code cell it actually saw in the Airtable table. Anything ACTIVE
-- but unseen is reported back as an orphan, by name, instead of staying
-- invisible until it blocks a publish.
-- =============================================================
create or replace function prompt_active_scopes(p_marketplace_code text default null)
returns table(prompt_code text, marketplace_code text, version int, scope text)
language sql
stable
as $$
  select pv.prompt_code, m.marketplace_code, pv.version, prompt_scope_label(pv.id)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  where pv.status = 'ACTIVE'
    and (p_marketplace_code is null or m.marketplace_code = p_marketplace_code)
  order by m.marketplace_code, pv.prompt_code;
$$;

revoke all on function prompt_active_scopes(text) from public, anon, authenticated;
grant execute on function prompt_active_scopes(text) to service_role;
