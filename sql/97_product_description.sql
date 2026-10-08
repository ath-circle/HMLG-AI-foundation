-- =============================================================
-- 97 · romance_copy -> product_description
--
-- The generated description was called "romance copy" in the output JSON, the
-- reviewed_listings column, the mapping rules and the Airtable field (Romance
-- Copy), and "product description" in some prompts. One name now: product_description.
--
--   reviewed_listings.romance_copy              -> product_description
--   v_generated_results(.latest).romance_copy   -> product_description
--   mapping_rules / mapping_rule_proposals      output_path '$.romance_copy' -> '$.product_description'
--   wf3_save_reviewed_listings                  reads product_description (still accepts romance_copy)
--   _mapping_eval_rule                          a rule that still says $.romance_copy reads product_description
--
-- Generations stored before the change (batch_items.ai_responses.last_parsed) keep the old key: the views
-- read product_description first and fall back to romance_copy.
-- Wayfair's own template field keys (featureDescription::romanceCopy) are NOT ours and stay.
-- Safe to run twice.
-- =============================================================

begin;

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'reviewed_listings' and column_name = 'romance_copy') then
    alter table reviewed_listings rename column romance_copy to product_description;
  end if;
end $$;

drop view if exists v_generated_results_latest;
drop view if exists v_generated_results;

create view v_generated_results as
 SELECT bi.id AS batch_item_id,
    b.id AS batch_id,
    b.batch_code,
    m.marketplace_code,
    bi.model_number,
    bi.internal_category,
    bi.internal_item_type,
    bi.workflow2_status,
    (bi.ai_responses ->> 'last_called_at')::timestamp with time zone AS generated_at,
    bi.ai_responses -> 'last_parsed' AS generated,
    (bi.ai_responses -> 'last_parsed') ->> 'product_name' AS product_name,
    coalesce((bi.ai_responses -> 'last_parsed') ->> 'product_description',
             (bi.ai_responses -> 'last_parsed') ->> 'romance_copy') AS product_description,
    (bi.ai_responses -> 'last_parsed') -> 'feature_bullets' AS feature_bullets
   FROM batch_items bi
     JOIN batches b ON b.id = bi.batch_id
     JOIN marketplaces m ON m.id = b.marketplace_id
  WHERE bi.workflow2_status = 'GENERATED';

create view v_generated_results_latest as
 SELECT DISTINCT ON (marketplace_code, model_number) batch_item_id,
    batch_id,
    batch_code,
    marketplace_code,
    model_number,
    internal_category,
    internal_item_type,
    workflow2_status,
    generated_at,
    generated,
    product_name,
    product_description,
    feature_bullets
   FROM v_generated_results
  ORDER BY marketplace_code, model_number, generated_at DESC NULLS LAST;

grant all on v_generated_results, v_generated_results_latest to anon, authenticated, service_role;

create or replace function wf3_save_reviewed_listings(p_rows jsonb)
returns jsonb
language plpgsql
as $function$
declare
  v_saved int := 0;
begin
  if coalesce(jsonb_array_length(p_rows), 0) = 0 then
    return jsonb_build_object('saved', 0);
  end if;

  with rows as (
    select
      r.elem->>'airtable_record_id' as airtable_record_id,
      nullif(r.elem->>'batch_item_id', '')::uuid as batch_item_id,
      r.elem->>'model_number'     as model_number,
      r.elem->>'marketplace'      as marketplace,
      r.elem->>'created_by'       as created_by,
      r.elem->>'product_name'     as product_name,
      r.elem->>'item_highlight'   as item_highlight,
      coalesce(r.elem->>'product_description', r.elem->>'romance_copy') as product_description,
      r.elem->>'feature_bullets'  as feature_bullets,
      r.elem->>'status'           as status,
      r.elem->>'selection_result' as selection_result,
      r.elem->>'image_url'        as image_url,
      r.elem->>'raw_ai_output'    as raw_ai_output,
      r.elem->>'notes'            as notes,
      r.elem->>'prompt_used'      as prompt_used
    from jsonb_array_elements(p_rows) as r(elem)
    where nullif(r.elem->>'airtable_record_id', '') is not null
  ),
  ins as (
    insert into reviewed_listings (
      airtable_record_id, batch_item_id, batch_code, model_number, marketplace,
      created_by, product_name, item_highlight, product_description, feature_bullets,
      status, selection_result, image_url, raw_ai_output, notes, prompt_used
    )
    select
      rows.airtable_record_id, rows.batch_item_id, b.batch_code,
      rows.model_number, rows.marketplace, rows.created_by,
      rows.product_name, rows.item_highlight, rows.product_description, rows.feature_bullets,
      rows.status, rows.selection_result, rows.image_url, rows.raw_ai_output,
      rows.notes, rows.prompt_used
    from rows
    left join batch_items bi on bi.id = rows.batch_item_id
    left join batches b on b.id = bi.batch_id
    on conflict (airtable_record_id) do update set
      batch_item_id       = excluded.batch_item_id,
      batch_code          = excluded.batch_code,
      model_number        = excluded.model_number,
      marketplace         = excluded.marketplace,
      created_by          = excluded.created_by,
      product_name        = excluded.product_name,
      item_highlight      = excluded.item_highlight,
      product_description = excluded.product_description,
      feature_bullets     = excluded.feature_bullets,
      status              = excluded.status,
      selection_result    = excluded.selection_result,
      image_url           = excluded.image_url,
      raw_ai_output       = excluded.raw_ai_output,
      notes               = excluded.notes,
      prompt_used         = excluded.prompt_used,
      reviewed_at         = now(),
      updated_at          = now()
    returning 1
  )
  select count(*) into v_saved from ins;

  return jsonb_build_object('saved', v_saved);
end;
$function$;

-- mapping rules that read the description
update mapping_rules set output_path = '$.product_description' where output_path = '$.romance_copy';
update mapping_rule_proposals set rule = jsonb_set(rule, '{output_path}', '"$.product_description"') where rule->>'output_path' = '$.romance_copy';

-- a rule that was written before this change (or by a page still open) and still says $.romance_copy
do $$
declare
  d text;
  marker constant text := 'v_path := ltrim(coalesce(p_rule->>''output_path'', ''''), ''$.'');';
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = '_mapping_eval_rule';
  if d is null then raise exception '_mapping_eval_rule not found'; end if;
  if position('romance_copy' in d) = 0 then
    if position(marker in d) = 0 then raise exception 'the line to patch was not found in _mapping_eval_rule'; end if;
    d := replace(d, marker, marker || E'\n    if v_path = ''romance_copy'' then v_path := ''product_description''; end if;');
    execute d;
  end if;
end $$;

commit;
