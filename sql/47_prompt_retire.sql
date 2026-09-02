-- =============================================================
-- 47_prompt_retire.sql · A self-service way to take a prompt down
--
-- Until now the only way to free up a scope a prompt was occupying was to
-- either republish under the exact same prompt_code (reclaiming it) or
-- have someone with direct database access retire it by hand. Neither is
-- something a person editing Airtable can do on their own when a prompt
-- code gets orphaned (renamed away, or a row deleted) - see sql/45's
-- orphan-detection comment for how that happens.
--
-- prompt_retire() just retires whatever is currently ACTIVE for a
-- prompt_code - no new version, nothing to fill in, the opposite of
-- prompt_publish(). Triggered from Airtable by linking the Taxonomy row
-- "REMOVE — retire this prompt (no new version)" as Scope and ticking
-- Publish (sync-prompts recognizes that row and calls this instead of
-- prompt_publish - see its RETIRE_MARKER check).
-- =============================================================

create or replace function prompt_retire(p_prompt_code text)
returns jsonb
language plpgsql
as $$
declare
  v_id      uuid;
  v_version int;
  v_scope   text;
begin
  select id, version into v_id, v_version
  from prompt_versions
  where prompt_code = p_prompt_code and status = 'ACTIVE';

  if v_id is null then
    raise exception 'No live version of % to retire - nothing to do.', p_prompt_code;
  end if;

  v_scope := prompt_scope_label(v_id);

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where id = v_id;

  return jsonb_build_object(
    'prompt_code', p_prompt_code,
    'version',     v_version,
    'retired_id',  v_id,
    'scope',       v_scope
  );
end;
$$;

revoke all on function prompt_retire(text) from public, anon, authenticated;
grant execute on function prompt_retire(text) to service_role;
