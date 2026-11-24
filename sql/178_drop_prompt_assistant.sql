-- =============================================================
-- 178_drop_prompt_assistant.sql · The Prompt Assistant and sync-prompts are gone
--
-- Prompts are no longer edited or published by hand: every marketplace writes field by field (Field Prompt Manager), and
-- wf2_next_items no longer needs a Prompt Manager prompt (sql/177). The Prompt Assistant (web page + Edge Function), the
-- sync-prompts Edge Function, listing-api's sync_prompts action and these tables / functions went with them:
--   prompt_assistant_docs (the tool's saved prompts, blocks, groups), prompt_rows (the prompts it edited; the last copy is
--   _bak_prompt_rows_20261124 / _bak_prompt_docs_20261124), prompt_settings (the switch between Airtable and prompt_rows),
--   assistant_save_docs, assistant_delete_doc.
-- Kept: prompt_versions and prompt_version_scopes (history of what each generated item used; resolve_prompt_version and the
-- publish / retire functions still read them), prompt_ref_* (the fact and attribute lists the Field Prompt Manager offers).
-- =============================================================

drop function if exists assistant_save_docs(jsonb, uuid);
drop function if exists assistant_delete_doc(text, text, integer);
drop table if exists prompt_assistant_docs;
drop table if exists prompt_rows;
drop table if exists prompt_settings;
