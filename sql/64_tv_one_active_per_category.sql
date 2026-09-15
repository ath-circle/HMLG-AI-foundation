-- =============================================================
-- 64_tv_one_active_per_category.sql · Enforce "one ACTIVE template per
-- category" in the schema instead of by convention
--
-- sql/63 fixed wf2_prepare_batch's insert to match templates by category,
-- not just marketplace - but that fix only works because today every
-- category happens to have exactly one ACTIVE template_version. Nothing in
-- the schema stopped a second ACTIVE row from landing on the same category
-- (e.g. activating a new version before retiring the old one). If that ever
-- happens again, the same fan-out/uk_bi crash comes back, just scoped to
-- one category instead of the whole marketplace.
--
-- This makes the assumption a constraint: at most one ACTIVE row per
-- (marketplace_id, marketplace_category_id). Confirmed against live data
-- before adding - no category currently has more than one ACTIVE template,
-- so this does not touch any existing row. Postgres partial unique indexes
-- treat NULL marketplace_category_id as distinct per row, so a future
-- marketplace-wide (category = null) template isn't constrained by this -
-- only category-specific ones, which is the case that actually fans out.
-- =============================================================

create unique index uk_tv_one_active_per_category
  on template_versions (marketplace_id, marketplace_category_id)
  where status = 'ACTIVE';
