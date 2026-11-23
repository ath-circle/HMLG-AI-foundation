-- =============================================================
-- 160_erp_orphans.sql · Products the ERP does not list
--
-- erp_orphans() lists every product whose model number has no line in erp_catalog_raw (neither as a single, a set
-- nor a set component), with what still points at it: generated batch items, set relations, reviewed listings,
-- generation items and R2 photos. Read-only. It is the list to read before removing the products that came from
-- the old website export once a full ERP export is in: a product with batch items or reviewed listings has
-- history that would be lost with it.
-- =============================================================

create or replace function erp_orphans()
returns table (
  model_number    text,
  batch_items     bigint,
  relations       bigint,
  reviewed        bigint,
  generation_items bigint,
  r2_files        bigint,
  created_at      timestamptz
)
language sql
stable
as $$
  select p.model_number,
         (select count(*) from batch_items bi where bi.product_id = p.id),
         (select count(*) from product_relations r where r.parent_product_id = p.id or r.child_product_id = p.id),
         (select count(*) from reviewed_listings rl where rl.model_number = p.model_number),
         (select count(*) from generation_items gi where gi.model_number = p.model_number),
         (select count(*) from r2_media_files r2 where r2.model_number = p.model_number),
         p.created_at
  from product_info_master p
  where not exists (select 1 from erp_catalog_raw r where r.model_number = p.model_number)
  order by p.model_number;
$$;

revoke execute on function erp_orphans() from public, anon, authenticated;
grant execute on function erp_orphans() to service_role;
