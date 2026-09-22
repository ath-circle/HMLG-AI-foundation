-- =============================================================
-- 77_marketplace_collection_names.sql · Marketplace Collection Name generator
--
-- New sub-feature on the Listing Generator web form: paste model numbers,
-- resolve their internal collection_name (product_info_master, from a
-- Website Export catalog upload), send it to the AI to get each ticked
-- marketplace's own version of that collection's name, let the user
-- confirm/edit, then save to Supabase and push to a new Airtable table.
--
-- Two tables:
--   collection_marketplace_names - the actual results, one row per
--     (collection_name, marketplace). Unique on that pair so the same
--     collection coming up again (a different model in the same family)
--     reuses the existing row instead of calling the AI again.
--   collection_name_prompt - a single shared prompt used for every
--     marketplace (confirmed with the user: one prompt, marketplace is
--     just a template variable, not a per-marketplace Prompt Manager
--     row like Generation Items has). One row, edited in place — no
--     version history, this isn't the multi-version Prompt Manager
--     machinery, just a single editable config.
--
-- No new SQL functions: listing-api talks to both tables directly over
-- PostgREST with the service role key (same pattern requireExportRole()
-- already uses for app_users), and to marketplaces via the existing
-- wf0_ensure_marketplace() RPC. There's nothing here that needs an atomic
-- multi-table transaction or business logic beyond "look row up, insert or
-- reuse it" - adding new plpgsql for that would just be another layer to
-- keep in sync with the TypeScript for no real benefit.
-- =============================================================

create table collection_marketplace_names (
  id                  uuid primary key default gen_random_uuid(),

  collection_name     text not null,   -- product_info_master.collection_name, verbatim
  marketplace_id      uuid not null references marketplaces(id) on delete restrict,

  generated_name      text,            -- raw AI suggestion, before any human edit
  final_name          text,            -- confirmed/edited value; null until status = CONFIRMED
  status              text not null default 'PENDING'
                        constraint ck_cmn_status check (status in ('PENDING', 'CONFIRMED')),

  raw_response        text,            -- exact AI response, for the same reason Generation Items keeps one
  sent_system_prompt  text,
  sent_user_message   text,
  model_config        jsonb not null default '{}'::jsonb,

  created_by          text,
  confirmed_by        text,
  confirmed_at        timestamptz,

  airtable_record_id  text,            -- set once pushed, so a later edit updates in place instead of duplicating

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint uk_cmn_collection_marketplace unique (collection_name, marketplace_id)
);

create index ix_cmn_marketplace on collection_marketplace_names(marketplace_id);

create trigger trg_cmn_updated
  before update on collection_marketplace_names
  for each row execute function set_updated_at();

alter table collection_marketplace_names enable row level security;
revoke all on collection_marketplace_names from public, anon, authenticated;
grant all on collection_marketplace_names to service_role;


create table collection_name_prompt (
  id             int primary key default 1,

  system_prompt  text not null default 'You write marketplace-appropriate collection names for furniture listings. Given an internal collection name and a target marketplace, return the name this collection should be marketed under on that marketplace — keep it short, on-brand, and free of internal codes or SKU fragments.',
  user_template  text not null default 'Internal collection name: {collection_name}
Marketplace: {marketplace}',
  output_schema  jsonb not null default '{"type":"object","properties":{"collection_name":{"type":"string"}},"required":["collection_name"],"additionalProperties":false}'::jsonb,
  model_config   jsonb not null default '{"provider":"openai","model":"gpt-5.6-luna","response_format":"json_schema","schema_name":"collection_name","max_completion_tokens":300}'::jsonb,

  updated_by     text,
  updated_at     timestamptz not null default now(),

  constraint ck_cnp_single_row check (id = 1)
);

insert into collection_name_prompt (id) values (1);

create trigger trg_cnp_updated
  before update on collection_name_prompt
  for each row execute function set_updated_at();

alter table collection_name_prompt enable row level security;
revoke all on collection_name_prompt from public, anon, authenticated;
grant all on collection_name_prompt to service_role;
