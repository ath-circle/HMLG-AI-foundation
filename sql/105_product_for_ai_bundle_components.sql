-- =============================================================
-- 105_product_for_ai_bundle_components.sql
--
-- A prompt's "Call 1 Fact for AI" is a whitelist over the columns of the
-- v_product_for_ai view (wf2_next_items reads to_jsonb(v_product_for_ai) and
-- keeps only the whitelisted keys). bundle_components (sql/88) was never added
-- to that view, so ticking it in a prompt's Fact for AI silently sent nothing:
-- the key was just absent from the row. Found 2026-10-14 when the SET prompts
-- were published.
--
-- Adds it as the last column. For a row that is not a set it is '[]', which
-- the facts renderer and required_any_of (sql/87) already treat as empty.
-- =============================================================

create or replace view v_product_for_ai as
select
  id,
  model_number,
  description,
  long_description,
  internal_category_code,
  mbs_type,
  sellable_standalone,
  variant_group_key,
  collection_name,
  product_style,
  product_type,
  setup_size_raw,
  carton_dimension_raw,
  cbf,
  gross_weight,
  net_weight,
  pieces_per_carton,
  case_pack,
  features,
  fabric_color,
  fabric_content,
  fabric_cleaning_code,
  fabric_type,
  country_of_origin,
  additional_product_info,
  data_version,
  selling_features,
  ( select cc.copy_text
      from collection_copy cc
     where product_info_master.model_number = any (cc.member_models)
     order by cc.applied_at desc, cc.id
     limit 1) as collection_marketing_copy,
  bundle_components
from product_info_master;
