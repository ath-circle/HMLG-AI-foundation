-- =============================================================
-- 57_pair_publish_retires_legacy_code.sql · Publishing a pair auto-retires
-- its pre-split ancestor
--
-- Before sql/52 (two-stage SELECT+WRITE), every Prompt Manager row
-- published straight under its bare Prompt Code (e.g. "12", stage WRITE).
-- sql/54 introduced prompt_publish_pair(), which instead publishes under
-- derived codes "<code>-select" / "<code>-write" so the two stages can be
-- versioned and scoped independently.
--
-- prompt_publish()'s own supersede step (sql/55, ~line 208) only retires
-- ACTIVE rows sharing the *exact* code it is about to insert — so
-- publishing "12-write" retires a previous "12-write", but never touches
-- a still-ACTIVE, never-migrated "12" left over from before the split.
-- Since that leftover keeps the same marketplace+stage+scope as the new
-- "12-write", the scope-clash check (sql/55, ~line 117) correctly refuses
-- to publish "12-write" while "12" is still live for the same ground —
-- discovered when Amazon (code 12), Home Depot (code 11) and Overstock
-- (code 13) — none manually migrated the way Wayfair (code 10) already
-- was — all failed to publish with "already live ... Retire it first".
--
-- Fix: prompt_publish_pair() now retires any ACTIVE row still sitting on
-- the bare p_prompt_code for this marketplace *before* publishing the new
-- pair. A first-ever publish of a code finds nothing to retire (no-op);
-- republishing a still-legacy code supersedes it automatically, exactly
-- like the manual cleanup already done for Wayfair — so this is a one-time
-- migration each existing legacy code passes through invisibly on its next
-- publish, and it can never recur for new codes (nothing bare to retire).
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
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  -- Supersede a pre-two-stage publish of this same code, if one is still
  -- live. Matches on the bare code only (not "-select"/"-write"), so this
  -- never fires for a code that has always been published as a pair.
  update prompt_versions
     set status = 'RETIRED', retired_at = now()
   where marketplace_id = v_marketplace_id
     and prompt_code = p_prompt_code
     and status = 'ACTIVE';
  get diagnostics v_legacy_retired = row_count;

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
    'call1', v_call1,
    'call2', v_call2,
    'legacy_bare_code_retired', v_legacy_retired > 0
  );
end;
$$;

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) to service_role;
