-- =============================================================
-- 35_drop_scope_columns.sql · Remove the single-scope columns
--
-- prompt_version_scopes is now the only place scope lives. Leaving the old
-- columns behind would guarantee they drift: something would keep writing
-- them, someone would keep reading them, and the two answers would disagree
-- with no error to say which is right.
--
-- Run only after 32/33/34 are in place - those are what stop reading them.
-- =============================================================

do $chk$
declare v_missing int;
begin
  select count(*) into v_missing
  from prompt_versions pv
  where not exists (select 1 from prompt_version_scopes s where s.prompt_version_id = pv.id);
  if v_missing > 0 then
    raise exception
      '% prompt_versions row(s) have no scope row yet. Run 32_prompt_scopes.sql first.', v_missing;
  end if;
end $chk$;

drop index if exists ix_pv_scope;

alter table prompt_versions
  drop column if exists internal_category,
  drop column if exists internal_item_type;
