-- =============================================================
-- 133_batch_results.sql · "Download results": one row per model of a batch, straight from Supabase
--
-- Read-only and independent of Airtable (which is only a mirror of what is already here). The Listing and
-- Wholesale generators call it through listing-api (action batch_results) and turn the rows into a CSV.
--
--   status        Generated | Failed | Waiting  (the batch item's own status)
--   notes         why a model failed (no photo, not in the catalog, no facts, ...) or what it is (color variant of X)
--   product_name / item_highlight / product_description / feature_bullets   Call 2's copy
--   call1_status, review_flags, attributes   Wholesale's Call 1 plan (blank for the other marketplaces)
--   collection_name / collection_copy         Wholesale's Call 0 group (blank for the other marketplaces)
--
-- It reads what the AI wrote. Text a person edited afterwards in Airtable is not here (it reaches Supabase
-- through "Save reviewed" into reviewed_listings, sql/60).
-- =============================================================

create or replace function wf2_batch_results(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(row_json order by pos), '[]'::jsonb)
  from (
    select coalesce(bi.input_position, 2147483647) as pos,
           jsonb_build_object(
             'model_number', bi.model_number,
             'marketplace',  m.marketplace_name,
             'status',       case bi.workflow2_status when 'GENERATED' then 'Generated'
                                                       when 'FAILED' then 'Failed' else 'Waiting' end,
             'notes',        case
                               when bi.workflow2_status = 'GENERATED' and bi.ai_responses -> 'adapted_from' is not null
                                 then 'Color variant of ' || (bi.ai_responses -> 'adapted_from' ->> 'model_number') || ' (copy adapted)'
                               when bi.workflow2_status = 'FAILED' then
                                 case
                                   when bi.product_info_status = 'MISSING' then 'Not in the product catalog'
                                   when bi.ai_responses ->> 'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
                                     then 'No prompt for ' || coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category')
                                   when bi.ai_responses ->> 'last_raw' like 'SKIPPED:%'
                                     then btrim(substring(bi.ai_responses ->> 'last_raw' from 'SKIPPED:\s*(.*)$'))
                                   else 'Generation failed'
                                 end
                               when bi.workflow2_status = 'PENDING' then 'Waiting'
                               else null end,
             'category',     bi.internal_category,
             'item_type',    bi.internal_item_type,
             'product_name', bi.ai_responses -> 'last_parsed' ->> 'product_name',
             'item_highlight', bi.ai_responses -> 'last_parsed' ->> 'item_highlight',
             'product_description', coalesce(bi.ai_responses -> 'last_parsed' ->> 'product_description',
                                             bi.ai_responses -> 'last_parsed' ->> 'romance_copy'),
             'feature_bullets', coalesce(bi.ai_responses -> 'last_parsed' -> 'feature_bullets', '[]'::jsonb),
             'prompt_used',  case when bi.prompt_code is null then null
                                  else bi.prompt_code || ' v' || coalesce(bi.prompt_version::text, '?') end,
             'call1_status', bi.ai_responses -> 'last_selection_parsed' ->> 'status',
             'review_flags', bi.ai_responses -> 'last_selection_parsed' -> 'review_flags',
             'attributes',   bi.ai_responses -> 'last_selection_parsed' -> 'attributes',
             'collection_name', (select coalesce(nullif(c.catalog_name, ''), c.generated_name)
                                 from batch_collections c
                                 where c.batch_id = bi.batch_id and bi.model_number = any (c.members) limit 1),
             'collection_copy', (select c.collection_copy
                                 from batch_collections c
                                 where c.batch_id = bi.batch_id and bi.model_number = any (c.members) limit 1)
           ) as row_json
    from batch_items bi
    join batches b on b.id = bi.batch_id
    join marketplaces m on m.id = b.marketplace_id
    where bi.batch_id = p_batch_id
  ) x
$$;

revoke all on function wf2_batch_results(uuid) from public, anon, authenticated;
grant execute on function wf2_batch_results(uuid) to service_role;
