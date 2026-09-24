-- =============================================================
-- 85_per_call_model.sql · Let Call 1, Call 2 and a single-call prompt each
-- use their own model
--
-- prompt_publish_pair() took one p_model_config and stamped it on both
-- halves. Runtime already reads model_config per prompt_versions row
-- (listing-api uses select_prompt.model_config for Call 1 and
-- write_prompt.model_config for Call 2), so only the publish step needs to
-- learn about a second config.
--
-- p_model_config      -> Call 1 (SELECT), or the whole prompt when it is a
--                        single call (Call 2 System Prompt blank)
-- p_call2_model_config -> Call 2 (WRITE) in a two-call pair. NULL = same as
--                        p_model_config, i.e. today's behavior, so a caller
--                        that never passes it publishes exactly as before.
--
-- The old 16-arg signature is dropped first: leaving it next to the new
-- 17-arg one makes a 16-arg call ambiguous.
-- =============================================================

drop function if exists prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb);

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
  p_call2_validation_config jsonb default '{}'::jsonb,
  p_call2_model_config jsonb default null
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

  update prompt_versions
     set status = 'RETIRED', retired_at = now()
   where marketplace_id = v_marketplace_id
     and prompt_code = p_prompt_code
     and status = 'ACTIVE';
  get diagnostics v_legacy_retired = row_count;

  if v_single_call then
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
    p_scopes, p_call2_output_schema, coalesce(p_call2_model_config, p_model_config),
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

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb,jsonb) to service_role;
