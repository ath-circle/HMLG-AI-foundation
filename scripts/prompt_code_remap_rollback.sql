-- =============================================================
-- Undo scripts/prompt_code_remap.sql : every "<new>-select/-write" goes back to "<old>-select/-write",
-- in prompt_versions and batch_items, using the table prompt_code_remap the forward script left behind.
--
-- Anything published or generated under a NEW code since the remap moves back too (it is the same family).
-- One transaction; any failed check rolls it all back. The mapping table is emptied at the end (kept, not dropped).
-- =============================================================

begin;

do $$
declare
  n_pv_before int; n_bi_before int; n_pv_after int; n_bi_after int; n_active_before int; n_active_after int;
  pat_new constant text := '^(7|2|1|5|3|6)-(select|write)$';
  pat_old constant text := '^(10|11|12|13|22|35)-(select|write)$';
begin
  if (select count(*) from prompt_code_remap) <> 6 then
    raise exception 'prompt_code_remap does not hold the 6 mappings - nothing to undo (or already undone)';
  end if;
  if exists (select 1 from batch_items where updated_at > now() - interval '10 minutes') then
    raise exception 'an item was touched in the last 10 minutes - something may be generating; try again when it is quiet';
  end if;
  if exists (select 1 from prompt_versions where prompt_code ~ pat_old) or exists (select 1 from batch_items where prompt_code ~ pat_old or selection_prompt_code ~ pat_old) then
    raise exception 'an old "<old>-select/-write" code is in use again - the old codes are not free, undo by hand';
  end if;
  select count(*) into n_active_before from prompt_versions where status = 'ACTIVE';
  select count(*) into n_pv_before from prompt_versions where prompt_code ~ pat_new;
  select count(*) into n_bi_before from batch_items where prompt_code ~ pat_new or selection_prompt_code ~ pat_new;

  alter table prompt_versions disable trigger trg_pv_guard;
  update prompt_versions pv
     set prompt_code = m.old_code || substr(pv.prompt_code, length(m.new_code) + 1)
    from prompt_code_remap m
   where pv.prompt_code in (m.new_code || '-select', m.new_code || '-write');
  alter table prompt_versions enable trigger trg_pv_guard;

  update batch_items bi
     set prompt_code = coalesce((select m.old_code || substr(bi.prompt_code, length(m.new_code) + 1)
                                   from prompt_code_remap m
                                  where bi.prompt_code in (m.new_code || '-select', m.new_code || '-write')), bi.prompt_code),
         selection_prompt_code = coalesce((select m.old_code || substr(bi.selection_prompt_code, length(m.new_code) + 1)
                                             from prompt_code_remap m
                                            where bi.selection_prompt_code in (m.new_code || '-select', m.new_code || '-write')), bi.selection_prompt_code)
   where bi.prompt_code ~ pat_new or bi.selection_prompt_code ~ pat_new;

  select count(*) into n_pv_after from prompt_versions where prompt_code ~ pat_old;
  select count(*) into n_bi_after from batch_items where prompt_code ~ pat_old or selection_prompt_code ~ pat_old;
  select count(*) into n_active_after from prompt_versions where status = 'ACTIVE';
  if exists (select 1 from prompt_versions where prompt_code ~ pat_new) then raise exception 'some prompt_versions still have a new code'; end if;
  if exists (select 1 from batch_items where prompt_code ~ pat_new or selection_prompt_code ~ pat_new) then raise exception 'some batch_items still have a new code'; end if;
  if n_pv_after <> n_pv_before or n_bi_after <> n_bi_before then raise exception 'row counts do not match (prompt_versions % / %, batch_items % / %)', n_pv_after, n_pv_before, n_bi_after, n_bi_before; end if;
  if n_active_after <> n_active_before then raise exception 'the number of ACTIVE versions changed: % -> %', n_active_before, n_active_after; end if;
  if (select tgenabled from pg_trigger where tgrelid = 'public.prompt_versions'::regclass and tgname = 'trg_pv_guard') <> 'O' then
    raise exception 'trg_pv_guard is not enabled again';
  end if;

  delete from prompt_code_remap;
  raise notice 'undone: % prompt_versions rows, % batch_items rows moved back', n_pv_after, n_bi_after;
end $$;

select prompt_code, marketplace_code, version from prompt_active_scopes(null) order by prompt_code;

commit;
