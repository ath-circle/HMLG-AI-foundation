-- =============================================================
-- 45_decouple_generation_from_mapping.sql · Generation no longer needs a
-- mapping_rule to run — only a resolvable ACTIVE prompt
--
-- wf2_next_items (sql/34) built its candidate list by cross-joining each
-- item against effective_mapping_rules(mapping_set_id) filtered to
-- source_type = 'GENERATED', then deriving everything else (chosen prompt,
-- fact payload, the final row) from that join. An item whose category has
-- no mapping_rule produced zero rows there and vanished from every later
-- CTE — the LLM was never called, nothing ever reached Airtable, even
-- though a prompt existed and could have answered.
--
-- mapping_rules describe where a value lands in a marketplace's export
-- template. That's a real question, but a separate one from "can the AI
-- write this product's copy" — and today only one (marketplace, category)
-- pair has a template built at all, while product data spans many. Gating
-- generation on template wiring meant nothing could be generated ahead of
-- the template existing, even for review-only use (Airtable, no export).
--
-- Fix: `chosen` now resolves a prompt for every picked item directly
-- (falling back to a mapping rule's own prompt_version_id only if the
-- scope resolver comes back empty and a rule happens to name one — the
-- same fallback sql/34 had, just no longer required to fire). `rules`
-- stays a lookup used to fill batch_field_values / the template preview
-- when it exists, but an item with none still generates; it simply won't
-- have template rows until a mapping_rule is added later.
--
-- wf2_flag_unprocessable's job stays the same — catch anything that can
-- never be generated so it doesn't sit PENDING forever — but "never" now
-- means "no prompt resolves", not "no mapping rule". The batch_issues
-- `issue_type` and `ai_responses.fail_reason` keep the same string,
-- NO_MAPPING_FOR_CATEGORY, so the Airtable status label
-- ("Category Not Set Up") and every existing dashboard/status query that
-- branches on it keep working unchanged; only the trigger condition and
-- message wording change to describe what's actually missing now.
-- =============================================================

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
  -- Optional now: an item with no mapping_set, or a mapping_set with no
  -- GENERATED rules, simply produces no rows here and gets an empty
  -- 'rules' array below — it still generates, it just has nothing to slot
  -- into a template field yet.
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
  -- Driven off `picked`, not off `rules`: every picked item gets a chance
  -- to resolve a prompt, whether or not it has any mapping rules.
  chosen as (
    select pk.id as item_id,
           coalesce(
             resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type),
             (select rr.prompt_version_id from rules rr where rr.item_id = pk.id and rr.prompt_version_id is not null limit 1)
           ) as prompt_version_id
    from picked pk
  ),
  prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join prompt pr on pr.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'prompt', jsonb_build_object(
             'prompt_version_id', pr.prompt_version_id,
             'prompt_code',       pr.prompt_code,
             'version',           pr.version,
             'system_prompt',     pr.system_prompt,
             'user_template',     pr.user_template,
             'output_schema',     pr.output_schema,
             'model_config',      pr.model_config,
             'applies_to',        pr.scope_label
           ),
           'facts',      f.fact_payload,
           'attributes', f.attribute_payload,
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
             select bool_or(f.fact_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(pr.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
           -- Empty when this item has no mapping rules yet — expected, not
           -- an error; wf2_write_result already tolerates zero rules.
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
  join prompt pr on pr.item_id = pk.id
  join facts  f  on f.item_id  = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function wf2_next_items(uuid, int) to service_role;


create or replace function wf2_flag_unprocessable(p_batch_id uuid)
returns int
language plpgsql
as $$
declare
  v_n int;
  v_marketplace_code text;
begin
  select m.marketplace_code into v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  update batch_items bi
  set workflow2_status = 'FAILED',
      ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                     || jsonb_build_object('fail_reason', 'NO_MAPPING_FOR_CATEGORY'),
      updated_at = now()
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'PENDING'
    and bi.product_id is not null
    and resolve_prompt_version(v_marketplace_code, bi.internal_category, bi.internal_item_type) is null
    and not exists (
      select 1 from effective_mapping_rules(bi.mapping_set_id) r
      where r.source_type = 'GENERATED' and r.prompt_version_id is not null
    );
  get diagnostics v_n = row_count;

  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'NO_MAPPING_FOR_CATEGORY', 'BLOCKING',
         format('No AI prompt is configured for %s.',
                coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category'))
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'FAILED'
    and bi.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
    and not exists (select 1 from batch_issues bx
                    where bx.batch_item_id = bi.id and bx.issue_type = 'NO_MAPPING_FOR_CATEGORY');

  return v_n;
end;
$$;

revoke all on function wf2_flag_unprocessable(uuid) from public, anon, authenticated;
grant execute on function wf2_flag_unprocessable(uuid) to service_role;


create or replace function wf2_batch_status(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'batch_id',   b.id,
    'batch_code', b.batch_code,
    'status',     b.status,
    'stage',      b.current_stage,
    'total',      (select count(*) from batch_items i where i.batch_id = b.id),
    'generated',  (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'GENERATED'),
    'failed',     (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'FAILED'),
    'pending',    (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'PENDING'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'model_number', i.model_number,
        'status',       i.workflow2_status,
        'selection',    i.selection_result,
        'product_name', (
          select v.export_text
          from batch_field_values v
          join marketplace_fields f on f.id = v.marketplace_field_id
          where v.batch_item_id = i.id and f.field_key = 'core::productName'
          limit 1
        ),
        'note', case
          when i.product_info_status = 'MISSING'
            then 'Not in the product catalog'
          when i.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
            then 'No prompt yet for ' || coalesce(i.internal_category || ' | ' || i.internal_item_type, 'this category')
          when i.workflow2_status = 'FAILED'  then 'Generation failed'
          when i.workflow2_status = 'PENDING' then 'Waiting'
          else null
        end
      ) order by i.created_at)
      from batch_items i where i.batch_id = b.id
    ), '[]'::jsonb)
  )
  from batches b
  where b.id = p_batch_id;
$$;

revoke all on function wf2_batch_status(uuid) from public, anon, authenticated;
grant execute on function wf2_batch_status(uuid) to service_role;


create or replace function wf2_claim_failed_items(p_batch_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_result jsonb;
begin
  with claimed as (
    update batch_items bi
    set ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                       || jsonb_build_object('surfaced_at', now()),
        updated_at   = now()
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'FAILED'
      and not (coalesce(bi.ai_responses, '{}'::jsonb) ? 'surfaced_at')
    returning bi.id, bi.model_number, bi.product_info_status,
              bi.internal_category, bi.internal_item_type,
              bi.selection_result,
              bi.ai_responses->>'fail_reason' as fail_reason
  )
  select jsonb_agg(jsonb_build_object(
    'batch_item_id',    c.id,
    'model_number',     c.model_number,
    'selection_result', c.selection_result,
    'reason', case
      when c.product_info_status = 'MISSING'         then 'MODEL_NOT_IN_CATALOG'
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY' then 'NO_MAPPING_FOR_CATEGORY'
      else 'GENERATION_FAILED'
    end,
    'message', case
      when c.product_info_status = 'MISSING'
        then format('Model %s is not in the product catalog, so nothing was sent to the AI. Check the spelling, or import this product first.', c.model_number)
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY'
        then format('No AI prompt is set up yet for %s, so %s was skipped.',
                    coalesce(c.internal_category || ' | ' || c.internal_item_type, 'this category'), c.model_number)
      else format('Generation failed for model %s.', c.model_number)
    end
  )) into v_result
  from claimed c;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function wf2_claim_failed_items(uuid) from public, anon, authenticated;
grant execute on function wf2_claim_failed_items(uuid) to service_role;


-- =============================================================
-- v_generated_results / v_generated_results_latest · a single place to
-- find what the AI wrote, for any marketplace and category, independent
-- of whether a mapping_rule or template exists for it yet.
--
-- Source is batch_items.ai_responses, which wf2_write_result fills in on
-- every call regardless of mapping_rules (see sql/36_store_sent_payload.sql)
-- - this view just flattens it and joins in the marketplace. Query the
-- "_latest" view by (marketplace_code, model_number) when filling in a
-- template later; it's already deduplicated to one row per pair, the most
-- recently generated one.
-- =============================================================

create or replace view v_generated_results as
select
  bi.id                                       as batch_item_id,
  b.id                                        as batch_id,
  b.batch_code,
  m.marketplace_code,
  bi.model_number,
  bi.internal_category,
  bi.internal_item_type,
  bi.workflow2_status,
  (bi.ai_responses->>'last_called_at')::timestamptz as generated_at,
  bi.ai_responses->'last_parsed'                    as generated,
  bi.ai_responses->'last_parsed'->>'product_name'    as product_name,
  bi.ai_responses->'last_parsed'->>'romance_copy'    as romance_copy,
  bi.ai_responses->'last_parsed'->'feature_bullets'  as feature_bullets
from batch_items bi
join batches b on b.id = bi.batch_id
join marketplaces m on m.id = b.marketplace_id
where bi.workflow2_status = 'GENERATED';

create or replace view v_generated_results_latest as
select distinct on (marketplace_code, model_number) *
from v_generated_results
order by marketplace_code, model_number, generated_at desc nulls last;

grant select on v_generated_results, v_generated_results_latest to service_role, authenticated;
