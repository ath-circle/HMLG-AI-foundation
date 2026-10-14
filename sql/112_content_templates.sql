-- =============================================================
-- 112_content_templates.sql · keep the New Template files on the server
--
-- Exporting AI-picked attributes (or anything else) into a New Template needs the template
-- file itself: its header rows, merged cells, dropdowns and Values sheet are what the filled file
-- keeps. Until now the person had to upload it every time. Now the file is stored when a New
-- Template is staged in Content Import, and the Export tab offers the stored ones.
--
--   content_templates   one row per distinct file (by sha256): name, release month, who, where.
--   storage bucket      content-templates (private): the file at templates/<sha256>.xlsx. Only the
--                       import-content function (service role) reads or writes it; the browser gets
--                       the bytes through the function, after its editor / admin check.
--
-- Additive only. Nothing existing is touched.
-- =============================================================

create table if not exists content_templates (
  id             uuid primary key default gen_random_uuid(),
  sha256         text not null unique,
  file_name      text not null,
  release_month  text not null constraint ck_ct_month check (release_month ~ '^[0-9]{4}-[0-9]{2}$'),
  size_bytes     int  not null,
  storage_path   text not null,
  uploaded_by    text,
  created_at     timestamptz not null default now()
);

create index if not exists ix_ct_latest on content_templates (release_month desc, created_at desc);

alter table content_templates enable row level security;
revoke all on content_templates from public, anon, authenticated;
grant all on content_templates to service_role;

-- private bucket for the files themselves (no storage policy is added: only the service role can touch it)
insert into storage.buckets (id, name, public, file_size_limit)
values ('content-templates', 'content-templates', false, 5242880)
on conflict (id) do nothing;
