-- =============================================================
-- 187_agent_written_listings.sql · A stand-alone table for other agents to write listing copy into
--
-- No link to any other table (no foreign keys, nothing reads it): batch and model_number are plain text, so an agent can
-- write whatever it likes. Written through the Supabase MCP (it runs as the project's database role) or the service key.
-- The browser (anon / signed-in users) has no access.
--
--   insert into agent_written_listings (batch, model_number, written_by, product_title, product_description, feature_bullets)
--   values ('TRY-1', '1198BP-1', 'agent-a', 'Title', 'Description', array['Bullet 1', 'Bullet 2']);
-- =============================================================

create table if not exists agent_written_listings (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  batch               text,
  model_number        text,
  written_by          text,        -- who wrote it: an agent's name, or a person
  product_title       text,
  product_description text,
  feature_bullets     text[],
  photo_url           text,        -- the product photo link the copy was written from (v_product_for_ai.photo_url)
  notes               text
);

-- added after the first version of this file
alter table agent_written_listings add column if not exists photo_url text;

create index if not exists agent_written_listings_batch on agent_written_listings (batch, model_number);

alter table agent_written_listings enable row level security;
revoke all on table agent_written_listings from public, anon, authenticated;
grant all on table agent_written_listings to service_role;

comment on table agent_written_listings is 'Stand-alone scratch table for other agents to write listing copy into. Not linked to anything.';
