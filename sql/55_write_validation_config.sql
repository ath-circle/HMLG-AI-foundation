-- =============================================================
-- 55_write_validation_config.sql · deterministic content validation for
-- Call 2 (WRITE), plus field-level targeted retry
--
-- Where this sits relative to output_schema:
--   output_schema  = structural validation (is it valid JSON shaped the
--                     way we asked? right keys, right types, array has
--                     an item count OpenAI's strict mode can enforce)
--   validation_config = content validation (does the JSON we got back
--                     actually satisfy marketplace-specific word-count
--                     rules? strict json_schema mode cannot express
--                     "13-25 words", only "is a string")
-- These were being asked of the model entirely through prose in System
-- Prompt ("REQUIRED LENGTH: 13-25 words... revise until satisfied") with
-- no code-side check that it actually happened - the model's own claim
-- to have counted was the only enforcement. This adds a real one.
--
-- WRITE-only by design (same reasoning as validation_config having no
-- fact/attribute whitelist of its own, sql/54): SELECT's output is a
-- Content Plan, not marketplace copy, so it has nothing to validate
-- against a word-count contract.
--
-- Shape, per field (all keys optional - a field with no rule for it is
-- never checked):
--   scalar field:  { "min_words": 13, "max_words": 25,
--                     "target_min_words": 18, "target_max_words": 22 }
--   array field:   { "exact_items": 5,
--                     "item_min_words": 15, "item_max_words": 25,
--                     "total_min_words": 88, "total_max_words": 113,
--                     "target_item_min_words": 18, "target_item_max_words": 22 }
-- min/max are hard PASS/FAIL. target_* are generation guidance only -
-- validate_listing_output() (listing-api, not SQL - see that file) never
-- fails on them, it only uses them to phrase a retry request tighter than
-- the bare legal range.
--
-- Generic, not Wayfair-specific: the validator this drives (listing-api's
-- validateListingOutput()) reads whatever field names validation_config
-- names, so the same code works for any marketplace's WRITE output shape
-- without a code change - only the Airtable "Validation Rules" JSON
-- differs per marketplace/prompt version.
-- =============================================================

alter table prompt_versions
  add column if not exists validation_config jsonb not null default '{}'::jsonb;

comment on column prompt_versions.validation_config is
  'WRITE-stage only. Deterministic content rules checked against the parsed output after a WRITE call - word-count ranges per field, or per-item + exact-count + total for an array field. output_schema enforces structure (is it valid JSON shaped right); this enforces content (does it satisfy marketplace length rules). Empty object = no validation, always PASS. See listing-api''s validateListingOutput()/targetedRetry().';

-- -------------------------------------------------------------
-- prompt_publish(): one more trailing param, same pattern as p_stage
-- (sql/52). The old 14-arg signature is dropped explicitly so a call with
-- exactly 14 positional args can't become ambiguous between "the old
-- function" and "the new one with validation_config defaulted".
-- -------------------------------------------------------------
drop function if exists prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text);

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
  p_validation_config jsonb default '{}'::jsonb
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
    validation_config
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), v_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s published from Airtable', v_new_version)),
    v_stage,
    coalesce(p_validation_config, '{}'::jsonb)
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

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text,jsonb) from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,jsonb,text,text,jsonb) to service_role;

-- -------------------------------------------------------------
-- prompt_publish_pair(): one more trailing param, Call 2 (WRITE) only -
-- Call 1 (SELECT) always publishes with validation_config = '{}' (no
-- content to validate). Old 15-arg signature dropped for the same
-- ambiguity reason as above.
-- -------------------------------------------------------------
drop function if exists prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text);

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
  p_notes text default null,
  -- Call 2 / WRITE only — deterministic content rules (word-count ranges
  -- etc.) checked against the parsed WRITE output. See
  -- prompt_versions.validation_config above.
  p_call2_validation_config jsonb default '{}'::jsonb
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
    'call2', v_call2
  );
end;
$$;

revoke all on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) from public, anon, authenticated;
grant execute on function prompt_publish_pair(text,text,jsonb,text,text,text,text[],text[],text[],jsonb,text,text,jsonb,jsonb,text,jsonb) to service_role;

-- -------------------------------------------------------------
-- wf2_next_items(): surface validation_config on write_prompt so
-- listing-api can validate the WRITE response against it. Signature
-- (uuid, int) unchanged, plain CREATE OR REPLACE.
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
           pv.validation_config,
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
             'validation_config', coalesce(wp.validation_config, '{}'::jsonb),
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
-- wf2_write_result(): record the validation outcome (pass/fail, errors,
-- whether a targeted retry ran) alongside the existing WRITE/SELECT
-- trace, so "which prompt violates which rule most often" is answerable
-- from ai_responses without re-running anything. One more trailing param;
-- old 11-arg signature dropped for the same ambiguity reason as above.
-- -------------------------------------------------------------
drop function if exists wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text);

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
  p_selection_sent_user text default null,
  p_validation jsonb default null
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
      'last_selection_sent_user',    p_selection_sent_user,
      'last_validation',             p_validation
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

grant execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid, uuid, text, jsonb, text, text, jsonb) to service_role;

-- -------------------------------------------------------------
-- prompt_current(): surface validation_config, and preview it in
-- assembled_preview for a WRITE-stage row, so Airtable's Live Info shows
-- what's being enforced without a separate lookup.
-- -------------------------------------------------------------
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
    'scope',                    prompt_scope_label(pv.id),
    'scopes', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'category',  s.internal_category,
               'item_type', s.internal_item_type)), '[]'::jsonb)
      from prompt_version_scopes s where s.prompt_version_id = pv.id
    ),
    'system_prompt',            pv.system_prompt,
    'optimization_preferences', pv.optimization_preferences,
    'user_template',            pv.user_template,
    'input_schema',             pv.input_schema,
    'output_schema',            pv.output_schema,
    'model_config',             pv.model_config,
    'validation_config',        pv.validation_config,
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
      jsonb_pretty(coalesce(pv.output_schema, '{}'::jsonb)),
      case when pv.stage = 'WRITE' then concat(E'\n\n',
        '========== VALIDATION RULES (content, checked after parsing) ==========', E'\n',
        case when coalesce(pv.validation_config, '{}'::jsonb) = '{}'::jsonb
          then '(none configured - nothing is checked beyond output_schema''s structure)'
          else jsonb_pretty(pv.validation_config)
        end
      ) else '' end
    )
  )), '[]'::jsonb)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  left join marketplace_categories mc on mc.id = pv.marketplace_category_id
  where pv.status = 'ACTIVE'
    and (p_prompt_code is null or pv.prompt_code = p_prompt_code);
$$;

grant execute on function prompt_current(text) to service_role;
