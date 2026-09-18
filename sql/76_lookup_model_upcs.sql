-- =============================================================
-- 76 · wf_lookup_model_upcs · model_number -> candidate UPC(s)
--
-- dropbox-export's Amazon assembly-PDF fallback: most Amazon_AI PDFs sit
-- flat inside a base-model folder with no per-color subfolder, named
-- "InstallationManual_<code>.pdf" where <code> is the item's own UPC (real
-- Amazon Vendor Central "Item setup" exports confirmed Vendor SKU =
-- External Product ID = UPC for these listings) — not traceable by folder
-- name the way the minority nested-subfolder case is. When that folder
-- match fails, the edge function tries each of this model_number's known
-- UPCs as an exact filename match instead.
--
-- upc/master_upc are mutually exclusive on product_info_master (sql/41/42:
-- a single-barcode item uses `upc`, a multi-carton set uses `master_upc`)
-- so this just coalesces whichever one is populated into one array.
-- =============================================================
create or replace function wf_lookup_model_upcs(p_model_numbers text[])
returns table(model_number text, upcs text[])
language sql
stable
as $$
  select p.model_number,
         coalesce(p.master_upc, case when p.upc is not null then array[p.upc] end) as upcs
  from product_info_master p
  where p.model_number = any(p_model_numbers)
    and (p.upc is not null or p.master_upc is not null);
$$;
