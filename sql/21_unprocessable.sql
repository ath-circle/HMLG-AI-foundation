-- =============================================================
-- 21_unprocessable.sql · Never let a batch hang on work that cannot happen
--
-- Only the Accent Chair category has AI generation rules today. Every other
-- product falls back to the WF_COMMON mapping set, which has none, so
-- wf2_next_items returns nothing for it — while the item stays PENDING.
--
-- That combination is the worst kind of failure: the progress bar simply
-- stops, the self-invocation chain spins through its whole budget doing
-- nothing, and no one is told why. With 198 of 4,965 products in the only
-- configured category, this was going to be the common case, not the edge.
--
-- Fix: recognise upfront that an item can never be generated and fail it
-- with a reason, exactly like a model that is not in the catalog.
-- =============================================================

create or replace function wf2_flag_unprocessable(p_batch_id uuid)
returns int
language plpgsql
as $$
declare v_n int;
begin
  update batch_items bi
  set workflow2_status = 'FAILED',
      ai_responses = coalesce(bi.ai_responses, '{}'::jsonb)
                     || jsonb_build_object('fail_reason', 'NO_MAPPING_FOR_CATEGORY'),
      updated_at = now()
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'PENDING'
    and bi.product_id is not null
    and not exists (
      select 1
      from effective_mapping_rules(bi.mapping_set_id) r
      where r.source_type = 'GENERATED'
    );
  get diagnostics v_n = row_count;

  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'NO_MAPPING_FOR_CATEGORY', 'BLOCKING',
         format('No AI generation rules are configured for category %s.',
                coalesce(bi.internal_category_code, '(uncategorised)'))
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.workflow2_status = 'FAILED'
    and bi.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
    and not exists (
      select 1 from batch_issues bx
      where bx.batch_item_id = bi.id and bx.issue_type = 'NO_MAPPING_FOR_CATEGORY'
    );

  return v_n;
end;
$$;

revoke all on function wf2_flag_unprocessable(uuid) from public, anon, authenticated;
grant execute on function wf2_flag_unprocessable(uuid) to service_role;


-- -------------------------------------------------------------
-- wf2_claim_failed_items: report the specific reason, so the person reading
-- the row knows whether to fix a typo or to ask for the category to be set up.
-- -------------------------------------------------------------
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
              bi.internal_category_code,
              bi.ai_responses->>'fail_reason' as fail_reason
  )
  select jsonb_agg(jsonb_build_object(
    'batch_item_id', c.id,
    'model_number',  c.model_number,
    'reason', case
      when c.product_info_status = 'MISSING'             then 'MODEL_NOT_IN_CATALOG'
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY'     then 'NO_MAPPING_FOR_CATEGORY'
      else 'GENERATION_FAILED'
    end,
    'message', case
      when c.product_info_status = 'MISSING'
        then format('Model %s is not in the product catalog, so nothing was sent to the AI. Check the spelling, or import this product first.', c.model_number)
      when c.fail_reason = 'NO_MAPPING_FOR_CATEGORY'
        then format('No listing rules are set up yet for category %s, so %s was skipped. Only Accent Chairs are configured so far.',
                    coalesce(c.internal_category_code, '(uncategorised)'), c.model_number)
      else format('Generation failed for model %s.', c.model_number)
    end
  )) into v_result
  from claimed c;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function wf2_claim_failed_items(uuid) from public, anon, authenticated;
grant execute on function wf2_claim_failed_items(uuid) to service_role;
