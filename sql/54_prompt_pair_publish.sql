-- =============================================================
-- 54_prompt_pair_publish.sql · one Airtable row, one Publish, both
-- Call 1 (SELECT) and Call 2 (WRITE) go live together or not at all
--
-- Supersedes the two-Airtable-row-per-marketplace approach sql/52
-- shipped with: that made it possible to publish a SELECT prompt whose
-- paired WRITE prompt hadn't caught up yet (or vice versa), which very
-- nearly shipped a broken Wayfair generation mid-session. This closes
-- that gap structurally rather than relying on remembering to publish
-- both rows together.
--
-- The underlying prompt_versions rows are unchanged in shape (still one
-- row per stage, sql/52's `stage` column, independent version history,
-- Live Info preview, all of it) - what changes is *authoring*: Airtable
-- now edits one row per marketplace with two field groups ("Call 1" =
-- the pre-existing System Prompt/Optimization Preferences/User Template/
-- Fact for AI/Attributes for AI/Required Any Of/Output Schema fields,
-- now understood as SELECT's config; "Call 2" = three new fields for
-- WRITE's System Prompt/User Template/Output Schema), and one Publish
-- tick calls prompt_publish_pair() instead of prompt_publish() directly.
--
-- The pair shares the Airtable-visible Prompt Code as a human label, but
-- the two prompt_versions rows underneath get derived codes
-- (`<code>-select` / `<code>-write`) so uk_pv_code_version's
-- UNIQUE(prompt_code, version) doesn't need to change, and Airtable never
-- has to show two different codes for what is, to whoever's editing it,
-- one thing. Because both are published in one plpgsql function, a
-- failure publishing either half raises out of the whole function and
-- Postgres rolls back everything it did - no partial pair is possible.
-- =============================================================

create or replace function prompt_publish_pair(
  p_prompt_code text,
  p_marketplace_code text,
  p_scopes jsonb,
  -- Call 1 / SELECT — content planning: raw facts in, a Content Plan out.
  p_call1_system_prompt text,
  p_call1_optimization_preferences text,
  p_call1_user_template text,
  p_call1_fact_whitelist text[],
  p_call1_attribute_whitelist text[],
  p_call1_required_any_of text[],
  p_call1_output_schema jsonb,
  -- Call 2 / WRITE — copywriting: the Content Plan in, final copy out.
  -- No fact/attribute whitelist of its own by design (sql/52) - it's
  -- driven by {content_plan}, not raw Product Truth.
  p_call2_system_prompt text,
  p_call2_user_template text,
  p_call2_output_schema jsonb,
  -- Shared
  p_model_config jsonb,
  p_notes text default null
) returns jsonb
language plpgsql
as $$
declare
  v_call1_code text := p_prompt_code || '-select';
  v_call2_code text := p_prompt_code || '-write';
  v_call1 jsonb;
  v_call2 jsonb;
begin
  v_call1 := prompt_publish(
    v_call1_code, p_marketplace_code, null,
    p_call1_system_prompt, p_call1_optimization_preferences, p_call1_user_template,
    p_call1_fact_whitelist, p_call1_attribute_whitelist, p_call1_required_any_of,
    p_scopes, p_call1_output_schema, p_model_config,
    coalesce(p_notes, format('Call 1 (SELECT) published from Airtable row %s', p_prompt_code)),
    'SELECT'
  );

  v_call2 := prompt_publish(
    v_call2_code, p_marketplace_code, null,
    p_call2_system_prompt, null, p_call2_user_template,
    '{}'::text[], '{}'::text[], '{}'::text[],
    p_scopes, p_call2_output_schema, p_model_config,
    coalesce(p_notes, format('Call 2 (WRITE) published from Airtable row %s', p_prompt_code)),
    'WRITE'
  );

  return jsonb_build_object(
    'prompt_code', p_prompt_code,
    'call1', v_call1,
    'call2', v_call2
  );
end;
$$;

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text) to service_role;

-- -------------------------------------------------------------
-- prompt_retire_pair(): the opposite - takes both derived codes down
-- together. Tolerates one side already being retired/absent (a pair
-- mid-migration, or one half never having published) rather than
-- raising, since "make sure nothing is live" should be idempotent.
-- -------------------------------------------------------------
create or replace function prompt_retire_pair(p_prompt_code text)
returns jsonb
language plpgsql
as $$
declare
  v_call1 jsonb;
  v_call2 jsonb;
begin
  begin
    v_call1 := prompt_retire(p_prompt_code || '-select');
  exception when others then
    v_call1 := jsonb_build_object('error', sqlerrm);
  end;
  begin
    v_call2 := prompt_retire(p_prompt_code || '-write');
  exception when others then
    v_call2 := jsonb_build_object('error', sqlerrm);
  end;
  return jsonb_build_object('prompt_code', p_prompt_code, 'call1', v_call1, 'call2', v_call2);
end;
$$;

revoke all on function prompt_retire_pair(text) from public, anon, authenticated;
grant execute on function prompt_retire_pair(text) to service_role;

-- -------------------------------------------------------------
-- prompt_current_pair(): Live Info preview for both halves of a pair,
-- built on the existing prompt_current() (so the preview can never drift
-- from what prompt_current() itself would show - same reasoning as
-- assemble_system_message() being the one shared assembly point).
-- -------------------------------------------------------------
create or replace function prompt_current_pair(p_prompt_code text)
returns jsonb
language sql
stable
as $$
  -- prompt_current() itself returns a jsonb array (0 or 1 elements for a
  -- specific prompt_code); take element 0 of each side's array here so
  -- the caller gets one object per call, not an array of arrays.
  select jsonb_build_object(
    'call1', prompt_current(p_prompt_code || '-select') -> 0,
    'call2', prompt_current(p_prompt_code || '-write') -> 0
  );
$$;

revoke all on function prompt_current_pair(text) from public, anon, authenticated;
grant execute on function prompt_current_pair(text) to service_role;
