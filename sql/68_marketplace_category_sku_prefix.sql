-- =============================================================
-- 68_marketplace_category_sku_prefix.sql · Move the Dropbox export tool's
-- Supplier-SKU-prefix guess list out of hardcoded TS and into the database
--
-- dropbox-export/index.ts previously hardcoded PREFIX_GUESSES: a plain
-- array of every Supplier SKU prefix seen scanning real Overstock/Walmart
-- Dropbox folder names. That list only changes by editing code and
-- redeploying. marketplace_categories already exists for exactly this
-- kind of "marketplace's own category-level detail" data (it's what
-- template_versions scopes off of), so this adds a column here instead —
-- future prefixes get added with an UPDATE/INSERT, not a deploy.
--
-- Confirmed prefixes are attached to the real category row they belong to
-- (verified by stripping the prefix off a real Dropbox SKU and finding the
-- remainder as an actual product_info_master.model_number in that
-- category — see sql/65-67's own header comments for the fuller story).
-- Prefixes found scanning Dropbox folder names but not traceable to one of
-- the ~19 Overstock / 7 Walmart category templates on hand get their own
-- placeholder row (category_name starting "Unmapped prefix:") so the tool
-- still tries them, flagged for a human to fill in the real category once
-- known — that's the "future updates" this migration is for.
-- =============================================================

alter table marketplace_categories add column if not exists sku_prefix text;

-- ---------- Overstock (OVSTK) — confirmed against real product_info_master rows ----------
update marketplace_categories set sku_prefix = '194S'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name in ('Accent Chair', 'Sofas', 'Loveseats', 'Living Room Sets', 'Recliners', 'Sectionals');

update marketplace_categories set sku_prefix = '193D'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name in ('Dining Chair', 'Counter Height Chair', 'Counter Height Table', 'Dining Bench', 'Dining Sets', 'Dining Table');

update marketplace_categories set sku_prefix = '192Y'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name = 'Kids Chair';

update marketplace_categories set sku_prefix = '192YB'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name in ('Bunk bed', 'Nightstand', 'Toy Box');

update marketplace_categories set sku_prefix = '191B'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name in ('Adj Bed Frame', 'Adj Bed Frame_2');

update marketplace_categories set sku_prefix = '197MMT-'
where marketplace_id = (select id from marketplaces where marketplace_code = 'OVSTK')
  and category_name = 'Pillows';

-- Seen in a live Dropbox folder-name scan (each with enough occurrences to
-- be a real category, not a one-off typo) but not traceable to any of the
-- Overstock category templates on hand — placeholder rows so the tool
-- still tries them.
insert into marketplace_categories (marketplace_id, category_name, external_category_code, sku_prefix, metadata)
select m.id, v.category_name, 'unmapped', v.prefix, jsonb_build_object('source', 'dropbox_folder_scan_2026-09-17', 'note', 'prefix confirmed present in real Dropbox folder names; real Overstock category not yet identified')
from marketplaces m
cross join (values
  ('Unmapped prefix: 195T', '195T'),
  ('Unmapped prefix: 196HH', '196HH'),
  ('Unmapped prefix: 196H', '196H'),
  ('Unmapped prefix: 199LH', '199LH')
) as v(category_name, prefix)
where m.marketplace_code = 'OVSTK'
on conflict (marketplace_id, external_category_code, category_name) do update set sku_prefix = excluded.sku_prefix;

-- ---------- Walmart (WMDV) ----------
-- All 7 Walmart category templates on hand (Chair, Dining Chair, Dining
-- Set, Recliner, Sofa, Stool, Table) show Supplier SKU prefix "210S" in
-- their own sample rows.
update marketplace_categories set sku_prefix = '210S'
where marketplace_id = (select id from marketplaces where marketplace_code = 'WMDV');

-- Seen in a live Dropbox folder-name scan but no matching category
-- template on hand at all (e.g. "210A" traces to real Ottoman product
-- names in Dropbox, but Ottomans has no marketplace_categories row yet).
insert into marketplace_categories (marketplace_id, category_name, external_category_code, sku_prefix, metadata)
select m.id, v.category_name, 'unmapped', v.prefix, jsonb_build_object('source', 'dropbox_folder_scan_2026-09-17', 'note', 'prefix confirmed present in real Dropbox folder names; real Walmart category not yet identified')
from marketplaces m
cross join (values
  ('Unmapped prefix: 210D', '210D'),
  ('Unmapped prefix: 210T', '210T'),
  ('Unmapped prefix: 210B', '210B'),
  ('Unmapped prefix: 210LH', '210LH'),
  ('Unmapped prefix: 210A', '210A'),
  ('Unmapped prefix: 210H', '210H'),
  ('Unmapped prefix: 210MMT-', '210MMT-'),
  ('Unmapped prefix: 210MBF-', '210MBF-'),
  ('Unmapped prefix: 210BB', '210BB')
) as v(category_name, prefix)
where m.marketplace_code = 'WMDV'
on conflict (marketplace_id, external_category_code, category_name) do update set sku_prefix = excluded.sku_prefix;

-- ---------- Lookup used by dropbox-export/index.ts ----------
-- Every known prefix for a marketplace, in a stable order (most-used
-- category names first isn't tracked, so alphabetical) — replaces the
-- PREFIX_GUESSES hardcoded array. Amazon has no rows with sku_prefix set,
-- so this naturally returns empty for it (confirmed Amazon needs none).
create or replace function wf_marketplace_sku_prefixes(
  p_marketplace_code text
) returns text[]
language sql
stable
as $$
  select coalesce(array_agg(distinct sku_prefix order by sku_prefix), array[]::text[])
  from marketplace_categories mc
  join marketplaces m on m.id = mc.marketplace_id
  where m.marketplace_code = p_marketplace_code
    and mc.sku_prefix is not null
    and mc.active
$$;
