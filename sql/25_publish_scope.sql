-- =============================================================
-- 25_publish_scope.sql · Carry the prompt's scope through publishing
--
-- Adds internal_category / internal_item_type to prompt_publish so a prompt
-- edited in Airtable keeps the scope it was tagged with. Without this the
-- Scope fields would look like they worked and silently reset on publish.
-- =============================================================

drop function if exists prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text);

create or replace function prompt_publish(
  p_prompt_code             text,
  p_marketplace_code        text,
  p_category_code           text,
  p_system_prompt           text,
  p_optimization_preferences text,
  p_user_template           text,
  p_fact_whitelist          text[],
  p_attribute_whitelist     text[],
  p_required_any_of         text[],
  p_internal_category       text,
  p_internal_item_type      text,
  p_output_schema           jsonb,
  p_model_config            jsonb,
  p_notes                   text default null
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
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  if p_system_prompt is null or btrim(p_system_prompt) = '' then
    raise exception 'System Prompt cannot be empty.';
  end if;

  -- Two ACTIVE prompts at the same scope would make resolution arbitrary.
  select pv.prompt_code into v_clash
  from prompt_versions pv
  where pv.marketplace_id = v_marketplace_id
    and pv.status = 'ACTIVE'
    and pv.prompt_code <> p_prompt_code
    and pv.internal_item_type is not distinct from p_internal_item_type
    and pv.internal_category  is not distinct from p_internal_category
  limit 1;
  if v_clash is not null then
    raise exception
      'Prompt "%" is already live for this exact scope (category %, item type %). Retire it first, or narrow one of them.',
      v_clash, coalesce(p_internal_category, 'any'), coalesce(p_internal_item_type, 'any');
  end if;

  if p_category_code is not null then
    select id into v_category_id
    from marketplace_categories
    where marketplace_id = v_marketplace_id and internal_category_code = p_category_code and active;
  end if;

  v_input_schema := jsonb_build_object(
    'fact_whitelist',      to_jsonb(coalesce(p_fact_whitelist, '{}')),
    'attribute_whitelist', to_jsonb(coalesce(p_attribute_whitelist, '{}')),
    'required_any_of',     to_jsonb(coalesce(p_required_any_of, '{}'))
  );

  -- Every slot in the template must be whitelisted, otherwise it renders as
  -- a permanent "(not provided)" line that quietly wastes tokens.
  select array_agg(distinct m[1]) into v_slots
  from regexp_matches(coalesce(p_user_template, ''), '\{(\w+)\}', 'g') m;

  if v_slots is not null then
    select array_agg(s) into v_missing
    from unnest(v_slots) s
    where s <> 'attributes'
      and not (s = any(coalesce(p_fact_whitelist, '{}')));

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
    internal_category, internal_item_type,
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), p_user_template,
    nullif(btrim(coalesce(p_internal_category,'')), ''),
    nullif(btrim(coalesce(p_internal_item_type,'')), ''),
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version))
  ) returning id into v_new_id;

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
    'scope', case
               when p_internal_item_type is not null then 'item type: ' || p_internal_item_type
               when p_internal_category  is not null then 'category: '  || p_internal_category
               else 'all categories'
             end,
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb),
    'unused_whitelist',  coalesce((
      select to_jsonb(array_agg(w))
      from unnest(coalesce(p_fact_whitelist, '{}')) w
      where not (w = any(coalesce(v_slots, '{}')))
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],text,text,jsonb,jsonb,text)
  from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],text,text,jsonb,jsonb,text)
  to service_role;


-- prompt_current: report the scope so Live Info can show it
create or replace function prompt_current(p_prompt_code text default null)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_version_id',        pv.id,
    'prompt_code',              pv.prompt_code,
    'version',                  pv.version,
    'marketplace_code',         m.marketplace_code,
    'category_code',            mc.internal_category_code,
    'internal_category',        pv.internal_category,
    'internal_item_type',       pv.internal_item_type,
    'scope', case
               when pv.internal_item_type is not null then 'item type: ' || pv.internal_item_type
               when pv.internal_category  is not null then 'category: '  || pv.internal_category
               else 'all categories'
             end,
    'system_prompt',            pv.system_prompt,
    'optimization_preferences', pv.optimization_preferences,
    'user_template',            pv.user_template,
    'input_schema',             pv.input_schema,
    'output_schema',            pv.output_schema,
    'model_config',             pv.model_config,
    'status',                   pv.status,
    'activated_at',             pv.activated_at,
    'available_versions', (
      select jsonb_agg(v.version order by v.version)
      from prompt_versions v where v.prompt_code = pv.prompt_code
    ),
    'rules_using', (
      select count(*) from mapping_rules mr
      where mr.active and mr.prompt_version_id = pv.id
    ),
    'assembled_preview', concat(
      '========== SYSTEM MESSAGE ==========', E'\n',
      assemble_system_message(pv.system_prompt, pv.optimization_preferences), E'\n\n',
      '========== USER MESSAGE ==========', E'\n',
      '(each {slot} below is replaced with this product''s real data at generation time)', E'\n\n',
      coalesce(pv.user_template, '(empty)'), E'\n\n',
      '========== RESPONSE FORMAT ==========', E'\n',
      'OpenAI ', coalesce(pv.model_config->>'response_format', '?'),
      ' -- the response is validated against this schema:', E'\n',
      jsonb_pretty(coalesce(pv.output_schema, '{}'::jsonb))
    )
  )), '[]'::jsonb)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  left join marketplace_categories mc on mc.id = pv.marketplace_category_id
  where pv.status = 'ACTIVE'
    and (p_prompt_code is null or pv.prompt_code = p_prompt_code);
$$;

revoke all on function prompt_current(text) from public, anon, authenticated;
grant execute on function prompt_current(text) to service_role;
