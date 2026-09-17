-- =============================================================
-- 70_complete_overstock_sku_prefixes.sql · Close the remaining gap in
-- Overstock's Supplier SKU prefix list
--
-- sql/68 only included prefixes with >=6 occurrences in the original
-- folder-name scan, treating rarer ones as likely typos — too loose a bar.
-- Re-checked every excluded folder's actual file contents (not just the
-- folder name, which can be mis-typed) against Dropbox directly:
--
-- Confirmed NOT new prefixes (folder name was a typo; the real files
-- inside already use a known prefix, so no gap existed):
--   194SR19868 -> file is "194S9868BRW..."   (real prefix: 194S)
--   194Y4950   -> file is "192Y4950..."      (real prefix: 192Y)
--   192YR14975 -> file is "192Y4975..."      (real prefix: 192Y)
--   1948459    -> file is "194S8459DBR-1PW..." (real prefix: 194S)
--
-- Confirmed genuinely new and distinct (real files use this exact
-- prefix, and it differs from every already-known one):
--   198A, 198AR, 197MMF- (distinct from confirmed 197MMT-), 193DR
--   (distinct from confirmed 193D), 191BB (distinct from confirmed 191B —
--   verified nested one level deeper, real files "191BB2010BK-1_..."),
--   197MBF- (distinct from 197MMT-/197MMF-; likely Adjustable Bed Frame
--   Accessories by the same "MBF-" pattern as WMDV's confirmed 210MBF-,
--   but not verified for Overstock specifically), 194SP.
-- None of their stripped candidates exist in product_info_master yet
-- (products not imported) and Overstock's own filenames are code-only —
-- no descriptive text to go on the way Walmart's photos have — so these
-- get "Unmapped prefix" placeholders rather than a guessed category name.
-- =============================================================

insert into marketplace_categories (marketplace_id, category_name, external_category_code, sku_prefix, metadata)
select m.id, v.category_name, 'unmapped', v.prefix, jsonb_build_object('source', 'dropbox_folder_scan_2026-09-17_completeness_pass', 'note', 'prefix confirmed present in real Dropbox filenames (not just folder name); real Overstock category not yet identified')
from marketplaces m
cross join (values
  ('Unmapped prefix: 198A', '198A'),
  ('Unmapped prefix: 198AR', '198AR'),
  ('Unmapped prefix: 197MMF-', '197MMF-'),
  ('Unmapped prefix: 193DR', '193DR'),
  ('Unmapped prefix: 191BB', '191BB'),
  ('Unmapped prefix: 197MBF-', '197MBF-'),
  ('Unmapped prefix: 194SP', '194SP')
) as v(category_name, prefix)
where m.marketplace_code = 'OVSTK'
on conflict (marketplace_id, external_category_code, category_name) do update set sku_prefix = excluded.sku_prefix;
