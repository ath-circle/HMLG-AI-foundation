-- =============================================================
-- 31_prompt_marketplace_notnull.sql · Close the last nullable marketplace_id
--
-- template_versions, mapping_sets, selection_rules and batches all declare
-- marketplace_id NOT NULL. prompt_versions was the one exception, left over
-- from 07_rules.sql where the column was written without the constraint even
-- though the file's own header says rules are strictly isolated per platform.
--
-- A null there does not leak a prompt across platforms - resolve_prompt_version
-- inner-joins marketplaces, so the row simply disappears from every lookup.
-- That failure mode is safe but baffling: you publish a prompt, the grid says
-- it is live, and nothing ever picks it up. Better to reject the row.
--
-- prompt_publish() already raises on an unknown marketplace_code, so this
-- constrains only direct inserts. Nothing in the current data violates it.
-- =============================================================

do $$
declare v_bad int;
begin
  select count(*) into v_bad from prompt_versions where marketplace_id is null;
  if v_bad > 0 then
    raise exception
      '% prompt_versions row(s) have no marketplace_id. Assign one before adding the constraint.', v_bad;
  end if;
end $$;

alter table prompt_versions
  alter column marketplace_id set not null;

comment on column prompt_versions.marketplace_id is
  'Which marketplace this prompt belongs to. A hard filter in resolve_prompt_version, applied before the item type > category > all ranking - prompts never cross platforms, and one platform never falls back to another''s catch-all.';
