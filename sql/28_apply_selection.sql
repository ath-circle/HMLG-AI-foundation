-- =============================================================
-- 28_apply_selection.sql · Actually apply the selection rules
--
-- The rules were remapped and match 98.5% of products, but nothing in the
-- web-form path ever read them: every batch created from the form had a
-- blank Selection Result. The only rows that ever carried one came from a
-- standalone script run months ago.
--
-- The verdict is recorded at batch creation, and generation still runs even
-- for DO_NOT_ADD. Someone pasting a model number is an explicit request,
-- and a default rule should inform that person rather than silently refuse
-- them - the reviewer sees the verdict either way.
--
-- QUALIFIED_ONLY conditions ("3A or C: 250LBS and Above") are stored as raw
-- text and are not evaluated here. Those items are marked NEEDS_REVIEW for
-- a person to judge. That is a stated boundary, not an oversight.
-- =============================================================

create or replace function wf2_apply_selection(p_batch_id uuid)
returns int
language plpgsql
as $$
declare v_n int;
begin
  update batch_items bi
  set selection_rule_id = sr.id,
      selection_result = case sr.selection_mode
        when 'ADD_ALL'        then 'SELECTED'
        when 'DO_NOT_ADD'     then 'NOT_SELECTED'
        when 'QUALIFIED_ONLY' then 'NEEDS_REVIEW'
      end,
      updated_at = now()
  from product_info_master p
  join selection_rules sr
    on sr.internal_category  = p.internal_category
   and sr.internal_item_type = p.internal_item_type
   and sr.status = 'ACTIVE'
  where bi.batch_id = p_batch_id
    and bi.product_id = p.id
    and bi.selection_result is null;
  get diagnostics v_n = row_count;

  -- No rule for this product type is a real answer too, and one worth
  -- seeing: it means the Selection Guide has not covered this category yet.
  update batch_items bi
  set selection_result = 'NEEDS_REVIEW', updated_at = now()
  where bi.batch_id = p_batch_id
    and bi.product_id is not null
    and bi.selection_result is null;

  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF1', 'SELECTION_RULE_NOT_FOUND', 'WARNING',
         format('No selection rule for %s. Someone needs to decide whether this product type should be listed.',
                coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this product'))
  from batch_items bi
  where bi.batch_id = p_batch_id
    and bi.selection_rule_id is null
    and bi.product_id is not null
    and not exists (select 1 from batch_issues bx
                    where bx.batch_item_id = bi.id and bx.issue_type = 'SELECTION_RULE_NOT_FOUND');

  return v_n;
end;
$$;

revoke all on function wf2_apply_selection(uuid) from public, anon, authenticated;
grant execute on function wf2_apply_selection(uuid) to service_role;


-- -------------------------------------------------------------
-- Report the selection verdict alongside progress, and describe a product by
-- what it is rather than by the retired category code.
-- -------------------------------------------------------------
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
            then 'No rules yet for ' || coalesce(i.internal_category || ' | ' || i.internal_item_type, 'this category')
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


-- -------------------------------------------------------------
-- Same correction in the message that reaches Airtable's Notes column.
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
        then format('No listing rules are set up yet for %s, so %s was skipped. Only Accent Chairs are configured so far.',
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


-- Same for the blocking-issue message.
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
      select 1 from effective_mapping_rules(bi.mapping_set_id) r
      where r.source_type = 'GENERATED');
  get diagnostics v_n = row_count;

  insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
  select p_batch_id, bi.id, 'WF2', 'NO_MAPPING_FOR_CATEGORY', 'BLOCKING',
         format('No AI generation rules are configured for %s.',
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
