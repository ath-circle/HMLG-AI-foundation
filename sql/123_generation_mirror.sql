-- sql/123: Supabase copies of Airtable's Generation Items and Batches rows.
--
-- listing-api still writes both Airtable tables (people review the copy there). Every such write is now also made
-- here, so that when Airtable is dropped these two tables already hold what it held, from the day this ran:
--
--   generation_items    one row per Generation Items row (what the AI wrote, the status and the notes). Keyed by the
--                       Supabase item, so a repeated write (a retry, a flush after a failed Airtable call) overwrites
--                       the same row.
--   generation_batches  one row per Airtable Batches row (the status and the progress log people read there).
--
-- What is NOT copied: anything a person edits in Airtable afterwards (the reviewed text, a "Reviewed" status). Reviewed
-- rows still reach Supabase through "Save reviewed" (reviewed_listings, sql/60). Airtable's formula columns (Feature
-- Bullet 1..6, the HTML ones) are Airtable's own and are not copied either.
--
-- Writes here never block the batch: a failed mirror is logged and generation goes on.

create table if not exists generation_items (
  batch_item_id        uuid primary key references batch_items(id) on delete cascade,
  model_number         text not null default '',
  marketplace          text,
  created_by           text,
  status               text,        -- Airtable's Status: Needs Review, Error, Missing Info, Product Not Found, Exported...
  notes                text,
  product_name         text,
  item_highlight       text,
  product_description  text,
  feature_bullets      text,
  image_url            text,
  call1_raw_outcome    text,
  raw_ai_output        text,
  prompt_used          text,
  selection_result     text,
  airtable_record_id   text,        -- the Airtable row, when Airtable was written
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists ix_gi_model on generation_items (model_number);

create table if not exists generation_batches (
  batch_id             uuid primary key references batches(id) on delete cascade,
  batch_code           text,
  marketplace          text,
  model_numbers_input  text,
  status               text,        -- Airtable's Status: Processing, Completed
  item_count           int,
  progress_log         text,
  airtable_record_id   text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

drop trigger if exists trg_gi_updated on generation_items;
create trigger trg_gi_updated before update on generation_items for each row execute function set_updated_at();
drop trigger if exists trg_gb_updated on generation_batches;
create trigger trg_gb_updated before update on generation_batches for each row execute function set_updated_at();

alter table generation_items   enable row level security;
alter table generation_batches enable row level security;
revoke all on generation_items, generation_batches from public, anon, authenticated;
grant all on generation_items, generation_batches to service_role;
