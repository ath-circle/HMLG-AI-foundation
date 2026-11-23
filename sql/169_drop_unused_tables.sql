-- =============================================================
-- 169_drop_unused_tables.sql · Three tables nothing reads or writes
--
-- product_assets   emptied in sql/158 (the website's image links); image columns read R2 (sql/157)
-- field_prompt_versions   3 old rows, superseded by field_prompt_scope_versions; no function or page uses it
-- prompt_code_remap       a one-off prompt-code renumbering table (6 rows), finished
--
-- NOT dropped although empty: product_marketplaces (the variant-role store _mapping_eval_rule writes for the 19 active
-- Overstock RANK_IN_GROUP rules) and mapping_review_notes (the notes feature of the mapping page).
-- =============================================================

drop table if exists product_assets;
drop table if exists field_prompt_versions;
drop table if exists prompt_code_remap;
