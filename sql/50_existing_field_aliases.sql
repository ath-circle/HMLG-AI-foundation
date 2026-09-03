-- =============================================================
-- 50_existing_field_aliases.sql · {existing_features} / {existing_long_description}
-- as template aliases for the real fact_whitelist entries `features` /
-- `long_description`
--
-- Every prompt's own wording already calls these "Existing Features" /
-- "Existing Long Description" throughout the System Prompt, so the User
-- Template drafted directly in Airtable naturally reached for
-- {existing_features} / {existing_long_description} as slot names instead
-- of the real column names. Those aren't real fact_whitelist entries, so
-- the publish-time validator (sql/49) would reject them outright, and even
-- if it didn't, renderTemplate() has no `facts['existing_features']` to
-- read.
--
-- Fix: treat the two as aliases, resolved against the real name for the
-- purposes of the "does Fact Whitelist actually contain this" check, only
-- (not blindly accepted — the underlying `features`/`long_description`
-- still has to be genuinely whitelisted, preserving the whitelist boundary
-- described in the README). The matching alias->real lookup lives in
-- listing-api/index.ts's renderTemplate() (see that file's diff) so the
-- template placeholder actually resolves to a value at generation time.
-- =============================================================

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
  p_notes text default null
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
begin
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
      'Prompt % is already live for one of these scopes. Retire it first, or narrow the overlap.', v_clash;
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
      -- `existing_features` / `existing_long_description` are template
      -- aliases for `features` / `long_description` — the real name still
      -- has to be genuinely whitelisted, the alias just can't be checked
      -- for literally since it isn't itself a fact_whitelist entry.
      and not (
        case s
          when 'existing_features'        then 'features'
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
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), v_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version))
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
    'rules_repointed',   v_repointed,
    'scope',             prompt_scope_label(v_new_id),
    'scope_count',       jsonb_array_length(v_scopes),
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb),
    -- A fact counts as "used" if its own name is a literal slot, its
    -- {existing_*} alias is present (features/long_description only), or
    -- (for every other fact) it's swept up by the {additional_verified_facts}
    -- bundle — otherwise this always flagged every fact as unused the
    -- moment a template stopped giving each one its own named slot.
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

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text) to service_role;
