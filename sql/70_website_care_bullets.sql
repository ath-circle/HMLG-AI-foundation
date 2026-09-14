-- =============================================================
-- 70_website_care_bullets.sql · fabric_cleaning_code for the Website
-- marketplace's trailing Care Instruction / Buyer disclaimer bullets
--
-- The live website's product page also shows a fixed Care Instruction +
-- Buyer disclaimer block after Highlights (per the reference doc) -
-- constant text except for the Fabric Cleaning Code line, which depends on
-- this product's own fabric_cleaning_code (embeds "(S)"/"(P)"/"(X)", e.g.
-- "Upholstery (S)" - listing-api extracts the letter and maps it to the
-- right sentence). Everything else about wf2_next_website_items (sql/69)
-- is unchanged; this just adds the one extra column it was missing.
-- =============================================================

create or replace function wf2_next_website_items(
  p_batch_id uuid,
  p_limit    int default 500
) returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'batch_item_id',        x.id,
           'model_number',         x.model_number,
           'long_description',     x.long_description,
           'features',             to_jsonb(x.features),
           'fabric_cleaning_code', x.fabric_cleaning_code
         )), '[]'::jsonb)
  from (
    select bi.id, bi.model_number, p.long_description, p.features, p.fabric_cleaning_code
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ) x;
$$;

grant execute on function wf2_next_website_items(uuid, int) to service_role;
