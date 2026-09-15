-- =============================================================
-- 63_fix_prepare_batch_template_fanout.sql · wf2_prepare_batch crashes on
-- every marketplace that has more than one category-specific template
--
-- Root cause: the `tv` join only filtered on (marketplace_id, status =
-- 'ACTIVE'), not on the item's own category. Every marketplace now has one
-- ACTIVE template_version per marketplace_category (confirmed live: WFAIR
-- has 6, OVSTK has 15, HD has 6, AMZLEX has 9, WMDV has 7 — none with a
-- null, marketplace-wide category). So for any item the join fanned out
-- once per ACTIVE template on that marketplace, producing N copies of the
-- same (batch_id, source_record_id) row and blowing up on insert with
-- "duplicate key value violates unique constraint uk_bi" before the batch
-- item could even be created — the web form's Generate button always
-- failed for marketplaces with >1 active template.
--
-- sql/62_wf2_executor.sql already learned this the hard way downstream
-- (a sofa silently inheriting the Accent Chair template) and re-resolves
-- template_version_id by marketplace_category_id before generating. This
-- migration applies the same join key at insert time, so the batch can be
-- created at all and starts with the right template instead of a random
-- one of N.
-- =============================================================

create or replace function wf2_prepare_batch(
  p_batch_code       text,
  p_marketplace_code text,
  p_model_numbers    text[]
) returns uuid
language plpgsql
as $$
declare
  v_marketplace_id uuid;
  v_batch_id       uuid;
  v_source_file_id uuid;
begin
  select id into v_marketplace_id
  from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'Unknown marketplace: %', p_marketplace_code;
  end if;

  -- Record the paste itself as a source file so every batch item can still
  -- be traced back to an input event.
  insert into source_files (source_type, file_name, file_hash, status, metadata)
  values ('MANUAL_INPUT', p_batch_code, p_batch_code, 'PARSED',
          jsonb_build_object('origin', 'AIRTABLE', 'batch_code', p_batch_code))
  on conflict (file_hash) do update set updated_at = now()
  returning id into v_source_file_id;

  insert into batches (batch_code, batch_type, marketplace_id, status, current_stage, config_snapshot)
  values (p_batch_code, 'NEW_LISTING', v_marketplace_id, 'IN_PROGRESS', 'WF2_GENERATE',
          jsonb_build_object('source', 'AIRTABLE'))
  on conflict (batch_code) do update set
    current_stage = 'WF2_GENERATE', status = 'IN_PROGRESS', updated_at = now()
  returning id into v_batch_id;

  with new_models as (
    select distinct mn.model_number
    from unnest(p_model_numbers) as mn(model_number)
    where mn.model_number is not null and btrim(mn.model_number) <> ''
      and not exists (
        select 1 from batch_items bi
        where bi.batch_id = v_batch_id and bi.model_number = mn.model_number)
  ),
  ins_records as (
    insert into source_records (source_file_id, model_number, record_type, raw_payload)
    select v_source_file_id, nm.model_number, 'MANUAL_MODEL_INPUT',
           jsonb_build_object('model_number', nm.model_number, 'entered_via', 'AIRTABLE')
    from new_models nm
    returning id, model_number
  )
  insert into batch_items (
    batch_id, source_record_id, model_number, product_id, product_data_version,
    item_role, internal_category, internal_item_type, internal_category_code,
    marketplace_category_id, template_version_id, mapping_set_id,
    product_info_status, attribute_status, workflow1_status, workflow2_status
  )
  select
    v_batch_id, ir.id, ir.model_number, p.id, p.data_version,
    p.mbs_type, p.internal_category, p.internal_item_type, p.internal_category_code,
    mc.id, tv.id,
    -- Specific category first, then the marketplace-wide set.
    coalesce(ms_cat.id, ms_all.id),
    case when p.id is not null then 'FOUND' else 'MISSING' end,
    case when exists (select 1 from product_attributes a where a.product_id = p.id)
         then 'FOUND' else 'MISSING' end,
    'VALIDATED',
    case when p.id is null then 'FAILED' else 'PENDING' end
  from ins_records ir
  left join product_info_master p on p.model_number = ir.model_number
  left join marketplace_categories mc
         on mc.marketplace_id = v_marketplace_id
        and mc.internal_category_code = p.internal_category_code
        and mc.active
  -- Scoped to the matched category, not just the marketplace: templates are
  -- one-per-category now, so matching on marketplace_id alone fans out one
  -- row per ACTIVE template and duplicates (batch_id, source_record_id).
  left join template_versions tv
         on tv.marketplace_category_id = mc.id
        and tv.status = 'ACTIVE'
  left join mapping_sets ms_cat
         on ms_cat.marketplace_id = v_marketplace_id
        and ms_cat.marketplace_category_id = mc.id
        and ms_cat.status = 'ACTIVE'
  left join mapping_sets ms_all
         on ms_all.marketplace_id = v_marketplace_id
        and ms_all.marketplace_category_id is null
        and ms_all.status = 'ACTIVE';

  update batches set
    item_count  = (select count(*) from batch_items where batch_id = v_batch_id),
    error_count = (select count(*) from batch_items
                   where batch_id = v_batch_id and workflow2_status = 'FAILED'),
    updated_at  = now()
  where id = v_batch_id;

  return v_batch_id;
end;
$$;

grant execute on function wf2_prepare_batch(text, text, text[]) to service_role;
