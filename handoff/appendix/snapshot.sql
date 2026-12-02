-- snapshot.sql · the numbers the handoff docs quote, as ONE json object (read-only).
--   python handoff/tools/sbsql.py --file handoff/appendix/snapshot.sql
-- Data changes every time someone uploads an ERP file or photos, so any number in a doc is "as of its snapshot date":
-- run this to get today's values before you rely on one.
with comp as (
  select r.parent_product_id as set_id, r.child_product_id as comp_id, coalesce(cardinality(c.features), 0) as comp_n
  from product_relations r
  join product_info_master c on c.id = r.child_product_id
  where r.relation_type = 'COMPONENT' and coalesce(r.active, true)
), per_set as (
  select s.id, coalesce(cardinality(s.features), 0) as own_n,
         count(*) as comps, count(*) filter (where comp.comp_n = 0) as comps_empty
  from product_info_master s
  join comp on comp.set_id = s.id
  group by s.id, s.features
)
select jsonb_build_object(
  'measured_on', now()::date,
  'products', (select count(*) from product_info_master),
  'products_without_bullets', (select count(*) from product_info_master where coalesce(cardinality(features), 0) = 0),
  'products_with_unit_price', (select count(*) from product_info_master where unit_price is not null),
  'products_with_photo', (select count(*) from product_info_master where r2_photo_key(model_number) is not null),
  'products_without_category', (select count(*) from product_info_master where internal_category is null),
  'products_item_type_other', (select count(*) from product_info_master where internal_item_type = 'Other'),
  'sets', (select count(*) from per_set),
  'component_relations', (select count(*) from product_relations where relation_type = 'COMPONENT' and coalesce(active, true)),
  'sets_own_bullets_empty', (select count(*) from per_set where own_n = 0),
  'sets_all_components_empty', (select count(*) from per_set where comps_empty = comps),
  'sets_own_and_all_components_empty', (select count(*) from per_set where own_n = 0 and comps_empty = comps),
  'sets_some_component_empty', (select count(*) from per_set where comps_empty > 0),
  'components_without_bullets', (select count(distinct comp_id) from comp where comp_n = 0),
  'upc_codes', (select count(*) from product_upc_codes),
  'erp_raw_rows', (select count(*) from erp_catalog_raw),
  'erp_models', (select count(distinct model_number) from erp_catalog_raw),
  'erp_field_map_rows', (select count(*) from erp_field_map),
  'erp_category_map_rows', (select count(*) from erp_category_map),
  'r2_files', (select count(*) from r2_media_files),
  'r2_upload_batches', (select count(*) from r2_upload_batches),
  'batches', (select count(*) from batches),
  'batch_items_by_status', (select jsonb_object_agg(coalesce(workflow2_status, 'null'), n) from (select workflow2_status, count(*) n from batch_items group by 1) x),
  'field_prompt_rules', (select count(*) from field_prompt_rules),
  'field_prompt_rules_by_mode', (select jsonb_object_agg(mode, n) from (select coalesce(settings ->> 'mode', 'none') as mode, count(*) n from field_prompt_rules group by 1) x),
  'field_prompt_scope_versions', (select count(*) from field_prompt_scope_versions),
  'review_cell_versions', (select count(*) from review_cell_versions),
  'review_item_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from review_item_status group by 1) x),
  'accounts_by_role', (select jsonb_object_agg(role, n) from (select role, count(*) n from app_users group by 1) x),
  'public_tables', (select count(*) from pg_tables where schemaname = 'public'),
  'public_views', (select count(*) from pg_views where schemaname = 'public'),
  'own_functions', (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e'))
) as snapshot;
