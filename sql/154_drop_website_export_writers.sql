-- =============================================================
-- 154_drop_website_export_writers.sql · The website export is no longer an input
--
-- wf0_import_website_export and wf0_import_bundle were folded into erp_write_products / erp_write_relations
-- (sql/153; the two were compared on 150 products and 40 sets restored from the pre-ERP snapshot and wrote
-- identical rows, apart from the intended `upc` column write). Nothing else in the database calls them.
-- wf0_import_images read the website export's "Image Link" sheet; photos come from the R2 upload now, and no
-- function or script uses it.
-- =============================================================

drop function if exists wf0_import_website_export(jsonb, text, text);
drop function if exists wf0_import_bundle(jsonb, text, text);
drop function if exists wf0_import_images(jsonb, text, text);
