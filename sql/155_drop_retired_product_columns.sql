-- =============================================================
-- 155_drop_retired_product_columns.sql · Columns nothing writes or reads any more
--
-- Website-only columns (the ERP export carries none of them, sql/153 stopped writing them, and only the old
-- website upload read them): product_url, promo_expire_on, oversea_direct_price, confirmed_raw, estimated_raw,
-- availability_raw. v_product_public exposed product_url, so the view is rebuilt without it.
--
-- Never-filled and unreferenced anywhere (no function, view, prompt or page): factory_item_no, field_provenance,
-- primary_source_record_id (its foreign key to source_records goes with it).
--
-- Deliberately NOT dropped:
--   internal_category_code  wf2_prepare_batch still joins marketplace_categories on it (live batch routing)
--   product_style, product_type, pieces_per_carton, case_pack   live prompts' fact whitelists and the Prompt
--                           Assistant's fact menu list them
-- =============================================================

drop view if exists v_product_public;

alter table product_info_master
  drop column if exists product_url,
  drop column if exists promo_expire_on,
  drop column if exists oversea_direct_price,
  drop column if exists confirmed_raw,
  drop column if exists estimated_raw,
  drop column if exists availability_raw,
  drop column if exists factory_item_no,
  drop column if exists field_provenance,
  drop column if exists primary_source_record_id;

create view v_product_public as
select
  id, model_number, description, long_description,
  internal_category_code, mbs_type, sellable_standalone, variant_group_key,
  collection_name, setup_size_raw, carton_dimension_raw,
  cbf, gross_weight, net_weight, pieces_per_carton, case_pack,
  packing_standard, carton_burst_strength,
  features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type,
  country_of_origin, data_version, updated_at
from product_info_master;

grant select on v_product_public to anon, authenticated;
