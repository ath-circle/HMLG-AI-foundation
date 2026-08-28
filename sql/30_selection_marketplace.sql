-- =============================================================
-- 30_selection_marketplace.sql · Scope the selection match to one marketplace
--
-- Every other table in the chain isolates by marketplace (template_versions,
-- mapping_sets, selection_rules and batches all carry a NOT NULL
-- marketplace_id), and resolve_prompt_version() filters on it before it ranks
-- anything. wf2_apply_selection was the one place that matched a rule purely
-- on category and item type.
--
-- Today that changes nothing: all 96 rules belong to WFAIR and no
-- category|item_type pair has two ACTIVE rules. The problem arrives with the
-- second marketplace. UPDATE ... FROM with two matching rows does not error -
-- it picks one arbitrarily - so a Wayfair batch would silently inherit
-- Amazon's verdict. Cheaper to close now than to debug later.
-- =============================================================

create or replace function wf2_apply_selection(p_batch_id uuid)
returns int
language plpgsql
as $$
declare
  v_n int;
  v_marketplace_id uuid;
begin
  select marketplace_id into v_marketplace_id from batches where id = p_batch_id;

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
   and sr.marketplace_id = v_marketplace_id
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
