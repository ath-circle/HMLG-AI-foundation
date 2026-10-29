-- sql/121: Prompt Manager rows in Supabase (phase 1 of moving the prompt editing surface off Airtable).
--
-- Until now a prompt row lived only in Airtable's Prompt Manager table, and sync-prompts copied it into
-- prompt_versions when Publish was ticked. This adds the same row as a table here, plus the three reference
-- lists the row points to, so a prompt can be published without Airtable:
--
--   prompt_rows              one row per Prompt Manager row (same fields; linked records held as names)
--   prompt_ref_taxonomy      the Scope choices   (Airtable "Taxonomy Fields")
--   prompt_ref_fact_fields   names a row may list in Call 1 Fact for AI / Required Any Of  (Airtable "Fact Fields")
--   prompt_ref_attribute_fields   names for Call 1 Attributes for AI (Airtable "Attribute Fields")
--
-- Phase 1 only adds the tables and lets sync-prompts publish from them ({"source": "supabase"}). Airtable stays
-- the place prompts are edited and the default source; scripts/import_prompt_rows.py copies Airtable into these
-- tables (safe to repeat). Nothing here is read by generation: listing-api still reads prompt_versions.

create table if not exists prompt_ref_taxonomy (
  scope      text primary key,              -- the name shown in Airtable: "Seating", "Seating | Living Room Set", "ALL"...
  level      text,                          -- All | Category | Item Type (blank for the retire marker)
  category   text,
  item_type  text
);
create table if not exists prompt_ref_fact_fields      (name text primary key);
create table if not exists prompt_ref_attribute_fields (name text primary key);

create table if not exists prompt_rows (
  prompt_code                       text primary key,
  name                              text not null default '',
  marketplace                       text not null default 'Wayfair',
  scopes                            text[] not null default '{}',
  call1_system_prompt               text not null default '',
  call1_optimization_preferences    text not null default '',
  call1_user_template               text not null default '',
  call1_fact_for_ai                 text[] not null default '{}',
  call1_attributes_for_ai           text[] not null default '{}',
  call1_required_any_of             text[] not null default '{}',
  call1_output_schema               text not null default '',
  call1_photo                       text not null default '',
  call1_model                       text not null default '',
  call2_system_prompt               text not null default '',
  call2_user_template               text not null default '',
  call2_output_schema               text not null default '',
  call2_validation_rules            text not null default '',
  call2_model                       text not null default '',
  publish                           boolean not null default false,   -- tick: the next sync publishes this row
  airtable_id                       text,                             -- the Airtable record this row was copied from
  updated_at                        timestamptz not null default now(),
  updated_by                        text,
  last_published_at                 timestamptz,
  last_publish_result               text
);

drop trigger if exists trg_prompt_rows_updated on prompt_rows;
create trigger trg_prompt_rows_updated before update on prompt_rows
  for each row execute function set_updated_at();

alter table prompt_rows              enable row level security;
alter table prompt_ref_taxonomy      enable row level security;
alter table prompt_ref_fact_fields   enable row level security;
alter table prompt_ref_attribute_fields enable row level security;
revoke all on prompt_rows, prompt_ref_taxonomy, prompt_ref_fact_fields, prompt_ref_attribute_fields from public, anon, authenticated;
grant all on prompt_rows, prompt_ref_taxonomy, prompt_ref_fact_fields, prompt_ref_attribute_fields to service_role;
