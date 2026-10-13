-- =============================================================
-- 103 · Required Any Of is optional
--
-- Until now an empty "Required Any Of" was silently turned into "the whole Fact + Attribute whitelist" at publish
-- (sql/46, sql/48), because an empty list used to mean "no item can ever pass" (bool_or over no rows is NULL, which the
-- generator reads as "missing information"). That left no way to say "no requirement".
--
-- Now:
--   * Required Any Of empty   -> no requirement: every item is sent to the AI
--   * Required Any Of filled  -> at least one of the listed Facts must have a value, else the item is skipped (Missing Info)
--
--   prompt_publish        a blank Required Any Of is stored as {} (no longer filled with the whitelist)
--   wf2_next_items        has_required_facts / select_has_required_facts are TRUE when the stored list is empty
--
-- Versions published before this keep the list they were stored with (it was the whole whitelist for a blank one) until
-- they are published again. Safe to run twice.
-- =============================================================

begin;

do $$
declare
  d text;
  n int;
begin
  -- ---- publish: a blank list stays blank ----
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'prompt_publish';
  if d is null then raise exception 'prompt_publish not found'; end if;
  if position('then coalesce(p_fact_whitelist, ''{}'') || coalesce(p_attribute_whitelist, ''{}'')' in d) > 0 then
    d := replace(d, 'then coalesce(p_fact_whitelist, ''{}'') || coalesce(p_attribute_whitelist, ''{}'')', 'then ''{}''::text[]');
    execute d;
  elsif position('then ''{}''::text[]' in d) = 0 then
    raise exception 'prompt_publish: the default for a blank Required Any Of was not found (is it already changed some other way?)';
  end if;

  -- ---- the gate: no listed requirement = passes ----
  select pg_get_functiondef(p.oid) into d from pg_proc p where p.proname = 'wf2_next_items';
  if d is null then raise exception 'wf2_next_items not found'; end if;
  if position('''has_required_facts'', coalesce((' in d) = 0 then
    n := (select count(*) from regexp_matches(d, '''has_required_facts'', \(', 'g'));
    if n <> 1 then raise exception 'wf2_next_items: expected one has_required_facts, found %', n; end if;
    d := replace(d, '''has_required_facts'', (', '''has_required_facts'', coalesce((');
    d := regexp_replace(d, '(\) req\n\s*)\),(\n\s*''select_has_required_facts'')', E'\\1), true),\\2');
    d := replace(d, '''select_has_required_facts'', case when sp.prompt_version_id is null then null else (',
                    '''select_has_required_facts'', case when sp.prompt_version_id is null then null else coalesce((');
    d := regexp_replace(d, '(\) req\n\s*)\) end,', E'\\1), true) end,');
    if position('), true),' in d) = 0 or position('), true) end,' in d) = 0 then
      raise exception 'wf2_next_items: the two gates were not both patched';
    end if;
    execute d;
  end if;
end $$;

commit;
