-- =============================================================
-- Prompt Code remap  (one-off, NOT a numbered migration)
--
-- The Airtable base was rebuilt (appMOLYk1wSEpox1n) and its Prompt Code is an auto-number, so the rows got
-- new codes. Supabase keeps the live prompts under the OLD codes ("22-select" / "22-write" ...). Publishing from
-- the new base would open a second family under the new code instead of continuing the live one.
-- This moves Supabase to the new codes:
--
--     Wayfair-all   10 -> 7        THD-all        11 -> 2       Amazon-all   12 -> 1
--     Overstock-all 13 -> 5        Walmart-all    22 -> 3       Walmart-SET  35 -> 6
--     Wholesale-all  8 -> 8        (same, nothing to do)
--
-- What it changes (and nothing else):
--   prompt_versions.prompt_code      '<old>-select' / '<old>-write'  -> '<new>-select' / '<new>-write'
--   batch_items.prompt_code          same pattern  (so an old item still finds the prompt text it was made with)
--   batch_items.selection_prompt_code same pattern
-- What it leaves alone on purpose:
--   the bare, pre-split families ('10', '11', '12', '13' ...): retired history, and bare '1' '2' '3' are
--   already taken by other retired prompts, so remapping them would collide (unique prompt_code + version).
--   Text that merely mentions an old code (reviewed_listings.prompt_used, Airtable "Prompt Used"): history.
--
-- Run it when nothing is generating (the check below stops it if an item was touched in the last 10 minutes).
-- Everything is one transaction: any failed check rolls the whole thing back.
-- Undo:  scripts/prompt_code_remap_rollback.sql   (reads the table prompt_code_remap this creates)
-- =============================================================

begin;

create table if not exists prompt_code_remap (
  old_code   text primary key,
  new_code   text not null unique,
  applied_at timestamptz not null default now()
);

do $$
declare
  n_pv_before  int;  n_bi_before  int;  n_active_before int;
  n_pv_after   int;  n_bi_after   int;  n_active_after  int;
  pat_old constant text := '^(10|11|12|13|22|35)-(select|write)$';
  pat_new constant text := '^(7|2|1|5|3|6)-(select|write)$';
begin
  if exists (select 1 from prompt_code_remap) then
    raise exception 'already applied (prompt_code_remap has rows) - use the rollback script, do not run this twice';
  end if;

  -- ---- preconditions ----
  if exists (select 1 from batch_items where updated_at > now() - interval '10 minutes') then
    raise exception 'an item was touched in the last 10 minutes - something may be generating; try again when it is quiet';
  end if;
  if exists (select 1 from prompt_versions where prompt_code ~ pat_new) then
    raise exception 'a "<new>-select/-write" code already exists in prompt_versions - the new codes are not free';
  end if;
  if exists (select 1 from batch_items where prompt_code ~ pat_new or selection_prompt_code ~ pat_new) then
    raise exception 'a batch item already uses a "<new>-select/-write" code';
  end if;
  select count(*) into n_active_before from prompt_versions where status = 'ACTIVE';
  if (select count(*) from prompt_versions where status = 'ACTIVE' and prompt_code ~ pat_old) <> 12 then
    raise exception 'expected 12 ACTIVE versions under the six old codes (two calls each)';
  end if;
  select count(*) into n_pv_before from prompt_versions where prompt_code ~ pat_old;
  select count(*) into n_bi_before from batch_items where prompt_code ~ pat_old or selection_prompt_code ~ pat_old;

  insert into prompt_code_remap (old_code, new_code) values
    ('10', '7'), ('11', '2'), ('12', '1'), ('13', '5'), ('22', '3'), ('35', '6');

  -- ---- prompt_versions (an ACTIVE row may not be edited: the guard trigger is off for this one statement) ----
  alter table prompt_versions disable trigger trg_pv_guard;
  update prompt_versions pv
     set prompt_code = m.new_code || substr(pv.prompt_code, length(m.old_code) + 1)
    from prompt_code_remap m
   where pv.prompt_code in (m.old_code || '-select', m.old_code || '-write');
  alter table prompt_versions enable trigger trg_pv_guard;

  -- ---- the items made with them ----
  update batch_items bi
     set prompt_code = coalesce((select m.new_code || substr(bi.prompt_code, length(m.old_code) + 1)
                                   from prompt_code_remap m
                                  where bi.prompt_code in (m.old_code || '-select', m.old_code || '-write')), bi.prompt_code),
         selection_prompt_code = coalesce((select m.new_code || substr(bi.selection_prompt_code, length(m.old_code) + 1)
                                             from prompt_code_remap m
                                            where bi.selection_prompt_code in (m.old_code || '-select', m.old_code || '-write')), bi.selection_prompt_code)
   where bi.prompt_code ~ pat_old or bi.selection_prompt_code ~ pat_old;

  -- ---- postconditions ----
  select count(*) into n_pv_after from prompt_versions where prompt_code ~ pat_new;
  select count(*) into n_bi_after from batch_items where prompt_code ~ pat_new or selection_prompt_code ~ pat_new;
  select count(*) into n_active_after from prompt_versions where status = 'ACTIVE';
  if exists (select 1 from prompt_versions where prompt_code ~ pat_old) then raise exception 'some prompt_versions still have an old code'; end if;
  if exists (select 1 from batch_items where prompt_code ~ pat_old or selection_prompt_code ~ pat_old) then raise exception 'some batch_items still have an old code'; end if;
  if n_pv_after <> n_pv_before then raise exception 'prompt_versions: % rows moved, expected %', n_pv_after, n_pv_before; end if;
  if n_bi_after <> n_bi_before then raise exception 'batch_items: % rows moved, expected %', n_bi_after, n_bi_before; end if;
  if n_active_after <> n_active_before then raise exception 'the number of ACTIVE versions changed: % -> %', n_active_before, n_active_after; end if;
  if (select tgenabled from pg_trigger where tgrelid = 'public.prompt_versions'::regclass and tgname = 'trg_pv_guard') <> 'O' then
    raise exception 'trg_pv_guard is not enabled again';
  end if;

  raise notice 'remapped: % prompt_versions rows, % batch_items rows, % ACTIVE versions unchanged', n_pv_after, n_bi_after, n_active_after;
end $$;

-- what the live prompts are called now (read this in the output)
select prompt_code, marketplace_code, version from prompt_active_scopes(null) order by prompt_code;

commit;
