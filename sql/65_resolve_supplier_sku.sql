-- =============================================================
-- 65_resolve_supplier_sku.sql · Internal model_number -> per-marketplace
-- Supplier SKU, for the Dropbox photo-export tool
--
-- Dropbox's folders/filenames are keyed by Supplier SKU (the platform's own
-- style number, e.g. "194S1031BR-1"), not by our internal model_number
-- (e.g. "1031BR-1"). The photo-export tool lets the user search by either;
-- when they search by model_number it needs this crosswalk to find the
-- Supplier SKU to actually search Dropbox with.
--
-- Takes a batch (one call for the whole pasted list, not one per row) and
-- always returns one row per input model_number, supplier_sku null when
-- no product_identifiers row exists for that (product, marketplace, 'SKU')
-- — the caller reports that as "no mapping" rather than silently skipping.
-- product_identifiers only has ~73 rows today (see docs/SCHEMA.md), so
-- misses are expected until the ERP crosswalk import runs at scale.
-- =============================================================

create or replace function wf_resolve_supplier_skus(
  p_model_numbers    text[],
  p_marketplace_code text
) returns table(model_number text, supplier_sku text)
language sql
stable
as $$
  select
    mn.model_number,
    pi.identifier_value as supplier_sku
  from unnest(p_model_numbers) as mn(model_number)
  left join product_info_master pim on pim.model_number = mn.model_number
  left join marketplaces m on m.marketplace_code = p_marketplace_code
  left join product_identifiers pi
    on pi.product_id = pim.id
   and pi.marketplace_id = m.id
   and pi.identifier_type = 'SKU'
   and pi.active
$$;
