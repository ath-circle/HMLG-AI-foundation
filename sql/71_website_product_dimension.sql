-- =============================================================
-- 71_website_product_dimension.sql · full HTML output for the Website
-- marketplace, replacing the flat Feature Bullets list
--
-- Romance Copy now carries the whole page: title placeholder, description,
-- then Highlights / Product Dimension / Care Instruction / Buyer
-- disclaimer as their own <ul> sections, matching the live website's own
-- layout. Product Name and Feature Bullets are left blank for Website —
-- everything lives in this one HTML field now.
--
-- Product Dimension pulls from three places, same as the reference doc:
--   - product_info_master.gross_weight/net_weight/setup_size_raw
--     ("Overall Gross/Net Weight", "Overall Dimension")
--   - additional_product_info->'component_dimensions' (sql/38's catch-all
--     for unrecognized Additional Dimension labels - "LSF seater",
--     "Sleeper", etc. on sectionals/sleepers)
--   - product_attributes, for the fixed set of measurement canonical_fields
--     (seat/arm/leg dimensions, pillow dimension, doorway width, weight
--     capacity, ...) - source_raw_value already holds the exact "Label:
--     value" text sql/38 parsed, e.g. "Seat Width: 65.5\"", so listing-api
--     prefers that verbatim and only builds a fallback string when it's
--     missing (weight_capacity parsed from Features text has no such raw
--     line - see wf0's own comment on that block).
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
           'fabric_cleaning_code', x.fabric_cleaning_code,
           'gross_weight',         x.gross_weight,
           'net_weight',           x.net_weight,
           'setup_size_raw',       x.setup_size_raw,
           'component_dimensions', coalesce(x.additional_product_info->'component_dimensions', '{}'::jsonb),
           'dimension_attributes', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'field_code',       cf.field_code,
                      'source_raw_value', pa.source_raw_value,
                      'value_number',     pa.value_number,
                      'unit',             pa.unit
                    ))
             from product_attributes pa
             join canonical_fields cf on cf.id = pa.canonical_field_id
             where pa.product_id = x.product_id
               and cf.field_code in (
                 'overall_width','overall_depth','overall_height',
                 'seat_width','seat_depth','seat_height',
                 'arm_width','arm_height','leg_height','distance_between_legs',
                 'required_back_clearance','inside_back_height',
                 'highest_height','lowest_height',
                 'fully_reclined_length','fully_reclined_height',
                 'headboard_height','headboard_width','footboard_height','footboard_width',
                 'rail_to_floor','length_of_leaf','pillow_dimension',
                 'drawer_interior','shelf_interior','doorway_width','weight_capacity'
               )
           ), '[]'::jsonb)
         )), '[]'::jsonb)
  from (
    select bi.id, bi.model_number, bi.product_id,
           p.long_description, p.features, p.fabric_cleaning_code,
           p.gross_weight, p.net_weight, p.setup_size_raw, p.additional_product_info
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
