-- =============================================================
-- 52_two_stage_generation.sql · SELECT (content planning) + WRITE
-- (copywriting) as two independently-versioned prompt stages
--
-- Today one prompt goes straight from raw facts/attributes/photo to final
-- product_name/romance_copy/feature_bullets. This splits that into two
-- LLM calls, chained automatically within one Generate click:
--   SELECT — decide what the listing should say (ranked selling points,
--            which facts ground which output field) -> a structured
--            Content Plan, no ecommerce copy.
--   WRITE  — turn an approved Content Plan into final marketplace copy.
--            Does not redo merchandising selection.
--
-- A SELECT prompt is a normal prompt_versions row, not a parallel system:
-- its own prompt_code, version history, whitelist, User Template, Output
-- Schema, model_config, publish/retire lifecycle, Live Info preview -
-- every existing mechanism keeps working unmodified, distinguished only
-- by the new `stage` column.
--
-- Deliberately NOT unioning SELECT's and WRITE's fact/attribute
-- whitelists: SELECT's own whitelist is the sole gate on what raw Product
-- Truth the Content Planner sees (`select_facts`/`select_attributes`,
-- computed separately from the legacy `facts`/`attributes`). In the
-- two-stage path WRITE is driven by the Content Plan, not raw facts - see
-- listing-api's diff for how `{content_plan}` and the empty-facts render
-- call enforce that.
--
-- Rollout is gradual and safe: every existing prompt becomes `stage =
-- 'WRITE'` via the column default, so `select_prompt_version_id` resolves
-- to nothing until a SELECT prompt is actually published for a given
-- scope, and the legacy single-stage path (unchanged) keeps running until
-- then.
-- =============================================================

alter table prompt_versions
  add column if not exists stage text not null default 'WRITE'
  check (stage in ('SELECT', 'WRITE'));

alter table batch_items
  add column if not exists selection_prompt_version_id uuid references prompt_versions(id),
  add column if not exists selection_prompt_code text,
  add column if not exists selection_prompt_version integer;

comment on column prompt_versions.stage is
  'SELECT (content planning: rank selling points, select facts, allocate to output fields -> Content Plan JSON, no copy) or WRITE (turn a Content Plan, or in the legacy single-stage path raw facts, into final marketplace copy). Existing rows default to WRITE, which is what they already do.';
comment on column batch_items.selection_prompt_version_id is
  'FK to the SELECT-stage prompt_versions row that produced this item''s last Content Plan, when a two-stage generation ran. Null for legacy single-stage items. Parallel to prompt_version_id/prompt_code/prompt_version, which continue to describe the WRITE stage.';
comment on column batch_items.selection_prompt_code is
  'Denormalized snapshot of the SELECT-stage prompt_code at generation time.';
comment on column batch_items.selection_prompt_version is
  'Denormalized snapshot of the SELECT-stage version at generation time.';

-- -------------------------------------------------------------
-- resolve_prompt_version(): filter by stage. Signature grows by one
-- parameter, so the old 3-arg version is dropped explicitly rather than
-- left as a second overload nobody calls.
-- -------------------------------------------------------------
drop function if exists resolve_prompt_version(text, text, text);

create or replace function resolve_prompt_version(
  p_marketplace_code text,
  p_internal_category text,
  p_internal_item_type text,
  p_stage text default 'WRITE'
) returns uuid
language sql
stable
as $$
  select pv.id
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  join prompt_version_scopes s on s.prompt_version_id = pv.id
  where pv.status = 'ACTIVE'
    and pv.stage = p_stage
    and m.marketplace_code = p_marketplace_code
    and (
      -- item type: the narrowest scope
      (s.internal_item_type is not null
        and s.internal_item_type = p_internal_item_type
        and (s.internal_category is null or s.internal_category = p_internal_category))
      -- category: everything of this kind
      or (s.internal_item_type is null
        and s.internal_category is not null
        and s.internal_category = p_internal_category)
      -- ALL: the catch-all
      or (s.internal_item_type is null and s.internal_category is null)
    )
  order by
    case
      when s.internal_item_type is not null then 1
      when s.internal_category  is not null then 2
      else 3
    end,
    pv.version desc
  limit 1;
$$;

grant execute on function resolve_prompt_version(text, text, text, text) to service_role;

-- -------------------------------------------------------------
-- prompt_publish(): stage param, clash-check scoped by
-- (marketplace_id, stage) so a SELECT and a WRITE prompt can cover the
-- same scope simultaneously - they're two different generation steps for
-- the same product, not two competing prompts for the same step.
-- -------------------------------------------------------------
drop function if exists prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text);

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
  p_stage text default 'WRITE'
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
    input_schema, output_schema, model_config, status, notes, stage
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), v_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version)),
    v_stage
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

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text) from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text) to service_role;

-- -------------------------------------------------------------
-- wf2_next_items(): resolve SELECT and WRITE separately. Signature
-- (uuid, int) is unchanged, so this stays a plain CREATE OR REPLACE.
--
-- write_prompt / write_facts / write_attributes keep today's exact
-- behavior (returned as `facts`/`attributes`, per-item `prompt` renamed
-- to `write_prompt` for clarity now that a second prompt exists).
-- select_prompt / select_facts / select_attributes are a SEPARATE,
-- NOT-unioned computation scoped to the SELECT prompt's own whitelist -
-- all null/empty when no SELECT prompt resolves for this item's scope.
-- -------------------------------------------------------------
create or replace function wf2_next_items(
  p_batch_id uuid,
  p_limit    int default 5
) returns jsonb
language plpgsql
stable
as $$
declare
  v_result jsonb;
  v_marketplace_code text;
begin
  select m.marketplace_code into v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id,
           bi.template_version_id, bi.selection_result,
           p.internal_category, p.internal_item_type
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ),
  rules as (
    select pk.id as item_id,
           r.rule_id, r.target_sheet, r.target_field_key, r.target_field_instance,
           r.output_path, r.prompt_version_id,
           mf.id as marketplace_field_id, mf.display_name
    from picked pk
    cross join lateral effective_mapping_rules(pk.mapping_set_id) r
    left join marketplace_fields mf
           on mf.template_version_id = pk.template_version_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  ),
  chosen as (
    select pk.id as item_id,
           coalesce(
             resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'WRITE'),
             (select rr.prompt_version_id from rules rr where rr.item_id = pk.id and rr.prompt_version_id is not null limit 1)
           ) as write_prompt_version_id,
           resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'SELECT')
             as select_prompt_version_id
    from picked pk
  ),
  write_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.write_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  select_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.select_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  write_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join write_prompt wp on wp.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  ),
  -- Deliberately separate from write_facts, not a union: the SELECT
  -- prompt's own whitelist is the sole gate on what raw Product Truth the
  -- Content Planner sees.
  select_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join select_prompt sp on sp.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'write_prompt', jsonb_build_object(
             'prompt_version_id', wp.prompt_version_id,
             'prompt_code',       wp.prompt_code,
             'version',           wp.version,
             'system_prompt',     wp.system_prompt,
             'user_template',     wp.user_template,
             'input_schema',      wp.input_schema,
             'output_schema',     wp.output_schema,
             'model_config',      wp.model_config,
             'applies_to',        wp.scope_label
           ),
           'select_prompt', case when sp.prompt_version_id is null then null else jsonb_build_object(
             'prompt_version_id', sp.prompt_version_id,
             'prompt_code',       sp.prompt_code,
             'version',           sp.version,
             'system_prompt',     sp.system_prompt,
             'user_template',     sp.user_template,
             'input_schema',      sp.input_schema,
             'output_schema',     sp.output_schema,
             'model_config',      sp.model_config,
             'applies_to',        sp.scope_label
           ) end,
           'facts',      wf.fact_payload,
           'attributes', wf.attribute_payload,
           'select_facts',      coalesce(sf.fact_payload, '{}'::jsonb),
           'select_attributes', coalesce(sf.attribute_payload, '{}'::jsonb),
           'image_url', (
             select a.source_url
             from product_assets a
             where a.product_id = pk.product_id
               and a.status = 'ACTIVE'
               and a.source_url is not null
             order by
               case
                 when lower(split_part(a.source_url, '/', -1))
                      = lower(pk.model_number) || '.jpg'            then 1
                 when lower(a.source_url) like '%\_nobg\_front%'    then 2
                 when lower(a.source_url) like '%\_front%'          then 3
                 when lower(a.source_url) like '%swatch%'           then 90
                 when split_part(a.source_url, '/', -1) ~ '^[0-9a-f]{20,}\.'  then 95
                 else 50
               end,
               a.sequence_no
             limit 1
           ),
           'has_required_facts', (
             select bool_or(wf.fact_payload ? req or wf.attribute_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(wp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
           'select_has_required_facts', case when sp.prompt_version_id is null then null else (
             select bool_or(coalesce(sf.fact_payload, '{}'::jsonb) ? req or coalesce(sf.attribute_payload, '{}'::jsonb) ? req)
             from jsonb_array_elements_text(
                    coalesce(sp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ) end,
           'rules', (
             select jsonb_agg(jsonb_build_object(
                      'rule_id',              rr.rule_id,
                      'output_path',          rr.output_path,
                      'target_sheet',         rr.target_sheet,
                      'target_field_key',     rr.target_field_key,
                      'target_field_instance',rr.target_field_instance,
                      'marketplace_field_id', rr.marketplace_field_id,
                      'display_name',         rr.display_name
                    ) order by rr.target_field_instance)
             from rules rr where rr.item_id = pk.id
           )
         ))
  into v_result
  from picked pk
  join write_prompt wp on wp.item_id = pk.id
  join write_facts  wf on wf.item_id = pk.id
  left join select_prompt sp on sp.item_id = pk.id
  left join select_facts  sf on sf.item_id = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function wf2_next_items(uuid, int) to service_role;

-- -------------------------------------------------------------
-- wf2_write_result(): record the SELECT stage alongside WRITE. Signature
-- grows from 6 to 11 params, so the old 6-arg version is dropped
-- explicitly (same reasoning as sql/51).
-- -------------------------------------------------------------
drop function if exists wf2_write_result(uuid, text, jsonb, text, text, uuid);

create or replace function wf2_write_result(
  p_batch_item_id uuid,
  p_raw_text text,
  p_parsed jsonb,
  p_sent_system text default null,
  p_sent_user text default null,
  p_prompt_version_id uuid default null,
  p_selection_prompt_version_id uuid default null,
  p_selection_raw text default null,
  p_selection_parsed jsonb default null,
  p_selection_sent_system text default null,
  p_selection_sent_user text default null
) returns integer
language plpgsql
as $$
declare
  v_written        int := 0;
  v_item           record;
  v_rule           record;
  v_value          jsonb;
  v_text           text;
  v_path           text;
  v_key            text;
  v_idx            int;
  v_prompt_code    text;
  v_prompt_ver     int;
  v_sel_code       text;
  v_sel_ver        int;
begin
  select bi.*, bi.mapping_set_id as ms_id, bi.template_version_id as tv_id
    into v_item
  from batch_items bi where bi.id = p_batch_item_id;
  if not found then
    raise exception 'batch_item not found: %', p_batch_item_id;
  end if;

  if p_prompt_version_id is not null then
    select prompt_code, version into v_prompt_code, v_prompt_ver
    from prompt_versions where id = p_prompt_version_id;
  end if;

  if p_selection_prompt_version_id is not null then
    select prompt_code, version into v_sel_code, v_sel_ver
    from prompt_versions where id = p_selection_prompt_version_id;
  end if;

  update batch_items set
    ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'last_raw',                    p_raw_text,
      'last_parsed',                 p_parsed,
      'last_called_at',              now(),
      'sent_system_prompt',          p_sent_system,
      'sent_user_message',           p_sent_user,
      'last_selection_raw',          p_selection_raw,
      'last_selection_parsed',       p_selection_parsed,
      'last_selection_sent_system',  p_selection_sent_system,
      'last_selection_sent_user',    p_selection_sent_user
    )),
    prompt_version_id = coalesce(p_prompt_version_id, batch_items.prompt_version_id),
    prompt_code       = coalesce(v_prompt_code,        batch_items.prompt_code),
    prompt_version    = coalesce(v_prompt_ver,          batch_items.prompt_version),
    selection_prompt_version_id = coalesce(p_selection_prompt_version_id, batch_items.selection_prompt_version_id),
    selection_prompt_code       = coalesce(v_sel_code,                     batch_items.selection_prompt_code),
    selection_prompt_version    = coalesce(v_sel_ver,                      batch_items.selection_prompt_version),
    workflow2_status = case when p_parsed is null then 'FAILED' else 'GENERATED' end,
    updated_at = now()
  where id = p_batch_item_id;

  if p_parsed is null then
    return 0;
  end if;

  for v_rule in
    select r.rule_id, r.output_path, r.target_sheet,
           r.target_field_key, r.target_field_instance,
           r.prompt_version_id,
           mf.id as marketplace_field_id
    from effective_mapping_rules(v_item.ms_id) r
    left join marketplace_fields mf
           on mf.template_version_id = v_item.tv_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  loop
    if v_rule.marketplace_field_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'MAPPING_TARGET_NOT_IN_TEMPLATE', 'WARNING',
              format('Mapping target %s[%s] does not exist in this template.',
                     v_rule.target_field_key, v_rule.target_field_instance));
      continue;
    end if;

    v_path := v_rule.output_path;
    if v_path is null then continue; end if;
    v_path := regexp_replace(v_path, '^\$\.', '');

    if v_path ~ '\[\d+\]$' then
      v_key := regexp_replace(v_path, '\[\d+\]$', '');
      v_idx := (regexp_match(v_path, '\[(\d+)\]$'))[1]::int;
      v_value := p_parsed -> v_key -> v_idx;
    else
      v_key := v_path;
      v_value := p_parsed -> v_key;
    end if;

    if v_value is null or v_value = 'null'::jsonb then
      continue;
    end if;

    v_text := case jsonb_typeof(v_value)
                when 'string' then v_value #>> '{}'
                when 'array'  then (
                  select string_agg(
                           case when jsonb_typeof(e) = 'string' then e #>> '{}' else e::text end,
                           E'\n\n'
                         )
                  from jsonb_array_elements(v_value) e
                )
                when 'null'   then null
                else v_value #>> '{}'
              end;

    if v_text is null or btrim(v_text) = '' then
      continue;
    end if;

    insert into batch_field_values (
      batch_item_id, marketplace_field_id, mapping_rule_id,
      sheet_key, row_index, field_instance, value_type,
      prompt_version_id, system_value, final_value, export_text, qa_status
    ) values (
      p_batch_item_id, v_rule.marketplace_field_id, v_rule.rule_id,
      coalesce(v_rule.target_sheet, 'PRIMARY'), 1, v_rule.target_field_instance, 'TEXT',
      v_rule.prompt_version_id, v_value, to_jsonb(v_text), v_text, 'PASS'
    )
    on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id)
    do update set
      system_value      = excluded.system_value,
      final_value        = case when batch_field_values.override_value is not null
                               then batch_field_values.final_value
                               else excluded.final_value end,
      export_text        = case when batch_field_values.override_value is not null
                               then batch_field_values.export_text
                               else excluded.export_text end,
      mapping_rule_id    = excluded.mapping_rule_id,
      prompt_version_id  = excluded.prompt_version_id,
      updated_at         = now();

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;

grant execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text) to service_role;
