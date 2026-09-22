-- =============================================================
-- 76_single_call_prompts.sql · Let a prompt call the AI once instead of twice
--
-- Every prompt so far has been two-stage: Call 1 (SELECT) picks facts/
-- attributes from the whitelist and produces a Content Plan, Call 2 (WRITE)
-- turns that plan into finished copy without ever seeing raw product data
-- again (prompt_publish_pair always publishes Call 2 with empty fact/
-- attribute whitelists — deliberate, so WRITE can't second-guess SELECT's
-- merchandising call).
--
-- listing-api already has a single-call code path for a scope with no
-- SELECT prompt published (see the "Legacy single-stage path" comment in
-- supabase/functions/listing-api/index.ts) — it was never removed when
-- two-stage generation shipped. But nothing could actually reach it:
-- prompt_publish_pair unconditionally published *both* calls, and
-- prompt_publish() raises "System Prompt cannot be empty." the moment
-- Call 1's or Call 2's System Prompt field is blank, so leaving either one
-- empty just failed the whole Publish.
--
-- Which field should carry a single call's config? Call 1 already has the
-- Fact for AI / Attributes for AI pickers in Airtable — Call 2 has none
-- (by design, per above). So: leave Call 2 System Prompt blank -> this
-- prompt is single-call, and Call 1's fields (system prompt, template,
-- whitelists, output schema, photo setting) ARE the entire prompt. They
-- publish under the WRITE stage (not SELECT), so resolve_prompt_version()
-- picks them up as item.write_prompt with no item.select_prompt, and
-- listing-api's existing legacy path calls the AI once per item using
-- Call 1's own whitelist. Call 2's Validation Rules field still applies
-- (deterministic content validation belongs to whatever produces the final
-- text, single-call or not) — everything else about Call 2 is unused.
--
-- A previously two-stage prompt code that gets its Call 2 System Prompt
-- cleared and republished has its live "-select" row retired (best-effort:
-- prompt_retire() raises if there was none, which is fine and ignored) so
-- it doesn't keep silently running two-stage with a stale Call 1.
-- =============================================================

create or replace function prompt_publish_pair(
  p_prompt_code text,
  p_marketplace_code text,
  p_scopes jsonb,
  p_call1_system_prompt text,
  p_call1_optimization_preferences text,
  p_call1_user_template text,
  p_call1_fact_whitelist text[],
  p_call1_attribute_whitelist text[],
  p_call1_required_any_of text[],
  p_call1_output_schema jsonb,
  p_call2_system_prompt text,
  p_call2_user_template text,
  p_call2_output_schema jsonb,
  p_model_config jsonb,
  p_notes text default null,
  p_call2_validation_config jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
as $$
declare
  v_call1_code text := p_prompt_code || '-select';
  v_call2_code text := p_prompt_code || '-write';
  v_call1 jsonb;
  v_call2 jsonb;
  v_marketplace_id uuid;
  v_legacy_retired int := 0;
  v_single_call boolean;
  v_select_retired jsonb;
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  v_single_call := coalesce(nullif(btrim(coalesce(p_call2_system_prompt, '')), ''), '') = '';

  -- Supersede a pre-two-stage publish of this same code, if one is still
  -- live. Matches on the bare code only (not "-select"/"-write"), so this
  -- never fires for a code that has always been published as a pair.
  update prompt_versions
     set status = 'RETIRED', retired_at = now()
   where marketplace_id = v_marketplace_id
     and prompt_code = p_prompt_code
     and status = 'ACTIVE';
  get diagnostics v_legacy_retired = row_count;

  if v_single_call then
    -- Single-call: Call 1's fields published under the WRITE stage. No
    -- SELECT publish at all — a previously live one for this code is
    -- retired instead (a first-ever single-call publish has nothing to
    -- retire, which is a normal no-op, not an error).
    begin
      v_select_retired := prompt_retire(v_call1_code);
    exception when others then
      v_select_retired := null;
    end;

    v_call2 := prompt_publish(
      v_call2_code, p_marketplace_code, null,
      p_call1_system_prompt, p_call1_optimization_preferences, p_call1_user_template,
      p_call1_fact_whitelist, p_call1_attribute_whitelist, p_call1_required_any_of,
      p_scopes, p_call1_output_schema, p_model_config,
      coalesce(p_notes, format('Single-call prompt (Call 1 fields, published as WRITE) from Airtable row %s', p_prompt_code)),
      'WRITE',
      coalesce(p_call2_validation_config, '{}'::jsonb)
    );

    return jsonb_build_object(
      'prompt_code', p_prompt_code,
      'single_call', true,
      'call1', null,
      'call2', v_call2,
      'select_retired', v_select_retired,
      'legacy_bare_code_retired', v_legacy_retired > 0
    );
  end if;

  v_call1 := prompt_publish(
    v_call1_code, p_marketplace_code, null,
    p_call1_system_prompt, p_call1_optimization_preferences, p_call1_user_template,
    p_call1_fact_whitelist, p_call1_attribute_whitelist, p_call1_required_any_of,
    p_scopes, p_call1_output_schema, p_model_config,
    coalesce(p_notes, format('Call 1 (SELECT) published from Airtable row %s', p_prompt_code)),
    'SELECT',
    '{}'::jsonb
  );

  v_call2 := prompt_publish(
    v_call2_code, p_marketplace_code, null,
    p_call2_system_prompt, null, p_call2_user_template,
    '{}'::text[], '{}'::text[], '{}'::text[],
    p_scopes, p_call2_output_schema, p_model_config,
    coalesce(p_notes, format('Call 2 (WRITE) published from Airtable row %s', p_prompt_code)),
    'WRITE',
    coalesce(p_call2_validation_config, '{}'::jsonb)
  );

  return jsonb_build_object(
    'prompt_code', p_prompt_code,
    'single_call', false,
    'call1', v_call1,
    'call2', v_call2,
    'legacy_bare_code_retired', v_legacy_retired > 0
  );
end;
$$;

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) to service_role;
