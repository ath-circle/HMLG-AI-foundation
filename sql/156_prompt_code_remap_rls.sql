-- =============================================================
-- 156_prompt_code_remap_rls.sql · The last public table without row level security
--
-- prompt_code_remap (6 rows, a one-off mapping from the prompt-code renumbering) had RLS off, which Supabase's
-- advisor reports as "Table publicly accessible". Nothing in the database, the Edge Functions or the pages reads
-- it, so it is closed the same way as the other service-role-only tables.
-- =============================================================

alter table prompt_code_remap enable row level security;
revoke all on prompt_code_remap from public, anon, authenticated;
grant all on prompt_code_remap to service_role;
