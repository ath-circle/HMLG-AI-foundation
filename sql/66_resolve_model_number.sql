-- =============================================================
-- 66_resolve_model_number.sql · Supplier SKU -> internal model_number
--
-- The reverse of sql/65_resolve_supplier_sku.sql. The Dropbox photo-export
-- tool now always writes both Supplier SKU and Internal Model Number into
-- the "Dropbox Image URL" Airtable base regardless of which one the user
-- searched by, so when they search by Supplier SKU it needs this crosswalk
-- to fill in Internal Model Number too (and vice versa, see sql/65).
--
-- Same shape as sql/65: one call for the whole batch, always one row per
-- input supplier_sku, model_number null when product_identifiers has no
-- matching (product, marketplace, 'SKU') row.
-- =============================================================

create or replace function wf_resolve_model_numbers(
  p_supplier_skus    text[],
  p_marketplace_code text
) returns table(supplier_sku text, model_number text)
language sql
stable
as $$
  select
    sk.supplier_sku,
    pim.model_number
  from unnest(p_supplier_skus) as sk(supplier_sku)
  left join marketplaces m on m.marketplace_code = p_marketplace_code
  left join product_identifiers pi
    on pi.identifier_type = 'SKU'
   and pi.identifier_value = sk.supplier_sku
   and pi.marketplace_id = m.id
   and pi.active
  left join product_info_master pim on pim.id = pi.product_id
$$;
