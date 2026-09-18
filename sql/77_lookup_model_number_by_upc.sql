-- =============================================================
-- 77 · wf_lookup_model_numbers_by_upc · UPC -> internal model_number
--
-- Reverse of sql/76 (model_number -> UPCs). Amazon's dropbox-export search
-- is now UPC-only (the user simplified it: Amazon Vendor SKU = UPC for
-- real Amazon Vendor Central listings, confirmed against the actual
-- "Item setup" exports) — this is only for best-effort filling the
-- "Internal Model Number" column for traceability, not for finding the
-- Dropbox file itself (that's an exact filename match on the UPC, no
-- database round-trip needed).
--
-- upc/master_upc are mutually exclusive on product_info_master (sql/41/42),
-- so a UPC is looked up against both.
-- =============================================================
create or replace function wf_lookup_model_numbers_by_upc(p_upcs text[])
returns table(upc text, model_number text)
language sql
stable
as $$
  select u, p.model_number
  from unnest(p_upcs) as u
  left join product_info_master p
    on p.upc = u or p.master_upc @> array[u];
$$;
