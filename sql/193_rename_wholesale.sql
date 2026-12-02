-- =============================================================
-- 193_rename_wholesale.sql · The marketplace "website-wholesale" is now called "wholesale"
--
-- Its code and its name were the same text (listing-api passes the name straight through as the code), so both change.
-- Everything that stores the code follows it:
--   marketplaces                          code + name
--   field_prompt_rules / _archive         live, draft (fp_draft) and the archive
--   marketplace_brand_voice / _selection_rules   live and draft
--   field_prompt_scope_versions           the scope, and the marketplace_code inside each saved document (a rollback re-applies it)
--   the functions that compare against the literal: fp_scopes, ci_export_generated, ci_export_generated_template,
--                                         ci_generated_batches, wf2_prepare_collections
-- Left as they were (history): the _bak_* tables, batch_items.ai_responses (the "version" map it recorded), the notes other
-- agents wrote into agent_written_listings. Batches point at the marketplace by id, so nothing there changes.
--
-- Apply AFTER listing-api that reads "wholesale" (and still accepts the old name from a cached page) is deployed.
-- =============================================================

update marketplaces
   set marketplace_code = 'wholesale', marketplace_name = 'wholesale', updated_at = now()
 where marketplace_code = 'website-wholesale';

update public.field_prompt_rules         set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update fp_draft.field_prompt_rules       set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update public.field_prompt_rules_archive set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update public.marketplace_brand_voice    set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update fp_draft.marketplace_brand_voice  set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update public.marketplace_selection_rules   set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';
update fp_draft.marketplace_selection_rules set marketplace_code = 'wholesale' where marketplace_code = 'website-wholesale';

update field_prompt_scope_versions
   set scope = 'wholesale', doc = replace(doc::text, '"website-wholesale"', '"wholesale"')::jsonb
 where scope = 'website-wholesale';

-- the functions that compare marketplace_code with the literal
do $$
declare r record;
begin
  for r in select p.oid
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and p.proname in ('fp_scopes', 'ci_export_generated', 'ci_export_generated_template', 'ci_generated_batches', 'wf2_prepare_collections')
              and p.prosrc like '%''website-wholesale''%'
  loop
    execute replace(pg_get_functiondef(r.oid), '''website-wholesale''', '''wholesale''');
  end loop;
end $$;
