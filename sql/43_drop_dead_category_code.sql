-- =============================================================
-- 43_drop_dead_category_code.sql · Retire the pre-split category_code field
--
-- selection_rules.internal_category_code: 100% null, nothing reads or
-- writes it - a leftover from before the split-first taxonomy pivot
-- (26_split_first_taxonomy.sql), fully superseded by internal_category /
-- internal_item_type. Clean drop, no coordinated changes needed.
--
-- product_info_master.internal_category_code is NOT included here. A first
-- pass said it was equally dead; re-checking found wf0_import_website_export
-- still writes it every import (the category_crosswalk alignment step) and
-- v_product_for_ai / v_product_public still select it. Nothing downstream
-- actually branches on it any more - resolve_prompt_version moved to
-- internal_category/internal_item_type + prompt_version_scopes - but
-- dropping the column outright would break that UPDATE statement and both
-- views. Retiring it properly needs those three touched together, which is
-- a separate, deliberate change, not a same-risk companion to this one.
-- =============================================================

alter table selection_rules drop column if exists internal_category_code;
