-- =============================================================
-- 91_prompt_publish_created_by.sql · Record who actually published a
-- prompt version, in Supabase itself - not just in Airtable's Live Info
-- text. prompt_versions.created_by existed once (sql/07) and was dropped
-- by sql/14 as dead weight (never written to - no app_users context in
-- that pipeline); re-added below now that there is one.
--
-- One more trailing default param on both functions, same pattern as
-- every prior addition to this pair (p_stage, p_validation_config,
-- p_call2_model_config, ...). Old signatures dropped explicitly so a call
-- with exactly the old arg count can't become ambiguous - same reasoning
-- sql/55's own header gives.
--
-- p_created_by is a real app_users.user_id (resolved server-side from the
-- caller's own auth token in listing-api, never client-supplied text) -
-- sync-prompts (the only caller today) is told who to attribute a publish
-- to by listing-api's "sync_prompts" action, which now also writes the
-- publisher's display_name into the Airtable Live Info line.
-- =============================================================

-- prompt_versions.created_by existed once (sql/07) and was dropped by
-- sql/14 for being dead weight - "never written to (this pipeline had no
-- app_users context)". That's no longer true: listing-api's sync_prompts
-- action now resolves the calling admin's own app_users row, so there is a
-- real identity to attach. Re-adding it under its original name/type/FK.
alter table prompt_versions
  add column if not exists created_by uuid references app_users(user_id) on delete set null;

drop function if exists prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text,jsonb);

create or replace function prompt_publish(
  p_prompt_code text,
  p_marketplace_code text,
  p_category_code text,
  p_system_prompt text,
  p_optimization_preferences text,
  p_user_template text,
  p_fact_whitelist text[],
  p_attribute_whitelist text[],
  p_required_any_of text[],
  p_scopes jsonb,
  p_output_schema jsonb,
  p_model_config jsonb,
  p_notes text default null,
  p_stage text default 'WRITE',
  p_validation_config jsonb default '{}'::jsonb,
  p_created_by uuid default null
) returns jsonb
language plpgsql
as $$
declare
  v_marketplace_id uuid;
  v_category_id    uuid;
  v_new_version    int;
  v_new_id         uuid;
  v_input_schema   jsonb;
  v_repointed      int := 0;
  v_slots          text[];
  v_missing        text[];
  v_clash          text;
  v_scopes         jsonb;
  v_template       text;
  v_required       text[];
  v_stage          text;
begin
  v_stage := upper(coalesce(nullif(btrim(p_stage), ''), 'WRITE'));
  if v_stage not in ('SELECT', 'WRITE') then
    raise exception 'Unknown stage: %. Must be Select or Write.', p_stage;
  end if;

  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  if p_system_prompt is null or btrim(p_system_prompt) = '' then
    raise exception 'System Prompt cannot be empty.';
  end if;

  select coalesce(jsonb_agg(distinct jsonb_build_object(
           'category',  nullif(btrim(coalesce(e->>'category',  '')), ''),
           'item_type', nullif(btrim(coalesce(e->>'item_type', '')), '')
         )), '[]'::jsonb)
  into v_scopes
  from jsonb_array_elements(coalesce(p_scopes, '[]'::jsonb)) e;

  if jsonb_array_length(v_scopes) = 0 then
    raise exception
      'Scope is empty. Link at least one Taxonomy row, or link the ALL row if this prompt really should apply to every category.';
  end if;

  select pv.prompt_code || ' (' || prompt_scope_label(pv.id) || ')'
  into v_clash
  from prompt_versions pv
  join prompt_version_scopes s on s.prompt_version_id = pv.id
  where pv.marketplace_id = v_marketplace_id
    and pv.stage = v_stage
    and pv.status = 'ACTIVE'
    and pv.prompt_code <> p_prompt_code
    and exists (
      select 1 from jsonb_array_elements(v_scopes) e
      where s.internal_category  is not distinct from (e->>'category')
        and s.internal_item_type is not distinct from (e->>'item_type')
    )
  limit 1;
  if v_clash is not null then
    raise exception
      'Prompt % is already live for one of these scopes (stage: %). Retire it first, or narrow the overlap.', v_clash, v_stage;
  end if;

  if p_category_code is not null then
    select id into v_category_id
    from marketplace_categories
    where marketplace_id = v_marketplace_id and internal_category_code = p_category_code and active;
  end if;

  v_required := case
    when p_required_any_of is null or array_length(p_required_any_of, 1) is null
      then coalesce(p_fact_whitelist, '{}') || coalesce(p_attribute_whitelist, '{}')
    else p_required_any_of
  end;

  v_template := case
    when p_user_template is null or btrim(p_user_template) = ''
      then (
        select string_agg(format('Existing %s:' || chr(10) || '{%s}', f, f), chr(10) || chr(10) order by ord)
        from unnest(coalesce(p_fact_whitelist, '{}')) with ordinality as t(f, ord)
      )
    else p_user_template
  end;

  v_input_schema := jsonb_build_object(
    'fact_whitelist',      to_jsonb(coalesce(p_fact_whitelist, '{}')),
    'attribute_whitelist', to_jsonb(coalesce(p_attribute_whitelist, '{}')),
    'required_any_of',     to_jsonb(coalesce(v_required, '{}'))
  );

  select array_agg(distinct m[1]) into v_slots
  from regexp_matches(coalesce(v_template, ''), '\{(\w+)\}', 'g') m;

  if v_slots is not null then
    select array_agg(s) into v_missing
    from unnest(v_slots) s
    where s <> 'attributes'
      and s <> 'additional_verified_facts'
      and s <> 'content_plan'
      and not (
        case s
          when 'existing_features'         then 'features'
          when 'existing_long_description' then 'long_description'
          else s
        end = any(coalesce(p_fact_whitelist, '{}'))
      );

    if v_missing is not null and array_length(v_missing, 1) > 0 then
      raise exception
        'These slots appear in User Template but are missing from Fact Whitelist: %. Add them to the whitelist, or remove them from the template.',
        array_to_string(v_missing, ', ');
    end if;
  end if;

  select coalesce(max(version), 0) + 1 into v_new_version
  from prompt_versions where prompt_code = p_prompt_code;

  insert into prompt_versions (
    prompt_code, version, marketplace_id, marketplace_category_id,
    system_prompt, optimization_preferences, user_template,
    input_schema, output_schema, model_config, status, notes, stage,
    validation_config, created_by
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), v_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version)),
    v_stage,
    coalesce(p_validation_config, '{}'::jsonb),
    p_created_by
  ) returning id into v_new_id;

  insert into prompt_version_scopes (prompt_version_id, internal_category, internal_item_type)
  select v_new_id, e->>'category', e->>'item_type'
  from jsonb_array_elements(v_scopes) e;

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_new_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_new_id;

  update mapping_rules mr set prompt_version_id = v_new_id, updated_at = now()
  where mr.active
    and mr.prompt_version_id in (
      select id from prompt_versions where prompt_code = p_prompt_code
    );
  get diagnostics v_repointed = row_count;

  return jsonb_build_object(
    'prompt_version_id', v_new_id,
    'version',           v_new_version,
    'stage',             v_stage,
    'rules_repointed',   v_repointed,
    'scope',             prompt_scope_label(v_new_id),
    'scope_count',       jsonb_array_length(v_scopes),
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb),
    'validation_config', coalesce(p_validation_config, '{}'::jsonb),
    'unused_whitelist',  coalesce((
      select to_jsonb(array_agg(w))
      from unnest(coalesce(p_fact_whitelist, '{}')) w
      where not (
        w = any(coalesce(v_slots, '{}'))
        or (w = 'features' and 'existing_features' = any(coalesce(v_slots, '{}')))
        or (w = 'long_description' and 'existing_long_description' = any(coalesce(v_slots, '{}')))
        or (w <> 'features' and w <> 'long_description'
            and 'additional_verified_facts' = any(coalesce(v_slots, '{}')))
      )
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text,jsonb,uuid) from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text,jsonb,uuid) to service_role;


-- -------------------------------------------------------------
-- prompt_publish_pair(): thread p_created_by through to every
-- prompt_publish() call (single-call, Call 1, Call 2 alike) - same
-- person published all of them in one Sync Prompts click.
-- -------------------------------------------------------------
drop function if exists prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb,jsonb);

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
  p_call2_model_config jsonb default null,
  p_created_by uuid default null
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
      coalesce(p_call2_validation_config, '{}'::jsonb),
      p_created_by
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
    '{}'::jsonb,
    p_created_by
  );

  v_call2 := prompt_publish(
    v_call2_code, p_marketplace_code, null,
    p_call2_system_prompt, null, p_call2_user_template,
    '{}'::text[], '{}'::text[], '{}'::text[],
    p_scopes, p_call2_output_schema, coalesce(p_call2_model_config, p_model_config),
    coalesce(p_notes, format('Call 2 (WRITE) published from Airtable row %s', p_prompt_code)),
    'WRITE',
    coalesce(p_call2_validation_config, '{}'::jsonb),
    p_created_by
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

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb,jsonb,uuid) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb,jsonb,uuid) to service_role;
