-- =============================================================
-- 67_check_model_numbers.sql · Batch existence check against
-- product_info_master.model_number
--
-- Overstock and Walmart Supplier SKUs turn out to be a per-category prefix
-- glued directly onto our own model_number (confirmed against real data:
-- "194S4208BLK-1" -> prefix "194S" + model_number "4208BLK-1"), not a
-- separately-registered identifier — so product_identifiers (sql/65/66)
-- will never hold a "SKU" row for them no matter how much ERP data gets
-- imported. The dropbox-export edge function instead guesses candidate
-- model_numbers by stripping each of a marketplace's known prefixes off a
-- Supplier SKU, and uses this function to ask the one question SQL is
-- actually needed for: "which of these candidate strings is a real
-- model_number?" Dropbox itself (which candidate prefix actually finds
-- photos) resolves the same ambiguity in the other direction.
--
-- One call for a whole batch of candidates across every item, not one
-- query per item. Always returns one row per input candidate.
-- =============================================================

create or replace function wf_check_model_numbers(
  p_candidates text[]
) returns table(candidate text, model_number text)
language sql
stable
as $$
  select
    c.candidate,
    pim.model_number
  from unnest(p_candidates) as c(candidate)
  left join product_info_master pim on pim.model_number = c.candidate
$$;
