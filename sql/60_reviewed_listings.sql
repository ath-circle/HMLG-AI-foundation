-- =============================================================
-- 60_reviewed_listings.sql · Reviewed generation items, kept for later reuse
--
-- Airtable ("Generation Items") is where a human reviews/edits AI output.
-- Once a row's Status is set to Reviewed, the Export Template app's "Save
-- reviewed record" button pulls it into this table — same field shape as
-- the Airtable row (per design: don't invent a second schema for the same
-- data), so it's a flat mirror rather than going back through
-- batch_items/batch_field_values.
--
-- Upserted on airtable_record_id: clicking Save again for the same
-- marketplace is harmless (re-fetches whatever Airtable still reports as
-- Status = Reviewed; listing-api flips Status to Exported right after a
-- successful save, so an already-exported row won't be fetched again).
-- =============================================================

create table reviewed_listings (
  id                  uuid primary key default gen_random_uuid(),

  airtable_record_id  text        not null,   -- Generation Items row id
  batch_item_id       uuid references batch_items(id) on delete set null,
  batch_code          text,                   -- resolved from batch_item_id, not a second Airtable lookup

  model_number        text        not null,
  marketplace         text        not null,
  created_by          text,

  product_name        text,
  item_highlight      text,
  romance_copy        text,
  feature_bullets     text,
  status              text,                   -- Airtable Status at the time of this save (Reviewed)
  selection_result    text,
  image_url           text,
  raw_ai_output        text,
  notes               text,
  prompt_used         text,

  reviewed_at         timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint uk_reviewed_listings_airtable_record unique (airtable_record_id)
);

create index ix_reviewed_listings_marketplace on reviewed_listings(marketplace, model_number);

-- No policies yet: only listing-api (service_role) reads/writes this table
-- today, same posture as every other service_role-only wf*() function in
-- this schema ("service_role 只在 Edge Function 内部使用", sql/10_rls.sql).
alter table reviewed_listings enable row level security;

create trigger trg_reviewed_listings_updated
  before update on reviewed_listings
  for each row execute function set_updated_at();


-- -------------------------------------------------------------
-- wf3_save_reviewed_listings · bulk upsert from listing-api
--
-- p_rows: jsonb array, one object per Generation Items record, keys matching
-- the Airtable field names 1:1 (see listing-api's handleSaveReviewed). Same
-- jsonb_array_elements -> insert ... on conflict shape as wf0_import_* (sql/38,
-- sql/44), not a set of individual RPC calls per row.
-- -------------------------------------------------------------
create or replace function wf3_save_reviewed_listings(
  p_rows jsonb
) returns jsonb
language plpgsql
as $$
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
      r.elem->>'romance_copy'     as romance_copy,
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
      created_by, product_name, item_highlight, romance_copy, feature_bullets,
      status, selection_result, image_url, raw_ai_output, notes, prompt_used
    )
    select
      rows.airtable_record_id, rows.batch_item_id, b.batch_code,
      rows.model_number, rows.marketplace, rows.created_by,
      rows.product_name, rows.item_highlight, rows.romance_copy, rows.feature_bullets,
      rows.status, rows.selection_result, rows.image_url, rows.raw_ai_output,
      rows.notes, rows.prompt_used
    from rows
    left join batch_items bi on bi.id = rows.batch_item_id
    left join batches b on b.id = bi.batch_id
    on conflict (airtable_record_id) do update set
      batch_item_id    = excluded.batch_item_id,
      batch_code       = excluded.batch_code,
      model_number     = excluded.model_number,
      marketplace      = excluded.marketplace,
      created_by       = excluded.created_by,
      product_name     = excluded.product_name,
      item_highlight   = excluded.item_highlight,
      romance_copy     = excluded.romance_copy,
      feature_bullets  = excluded.feature_bullets,
      status           = excluded.status,
      selection_result = excluded.selection_result,
      image_url        = excluded.image_url,
      raw_ai_output    = excluded.raw_ai_output,
      notes            = excluded.notes,
      prompt_used      = excluded.prompt_used,
      reviewed_at      = now(),
      updated_at       = now()
    returning 1
  )
  select count(*) into v_saved from ins;

  return jsonb_build_object('saved', v_saved);
end;
$$;

revoke all on function wf3_save_reviewed_listings(jsonb) from public, anon, authenticated;
grant execute on function wf3_save_reviewed_listings(jsonb) to service_role;
