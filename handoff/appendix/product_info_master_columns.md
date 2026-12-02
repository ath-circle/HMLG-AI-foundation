# product_info_master columns

| column_name | data_type | is_nullable | column_default |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| model_number | text | NO | None |
| description | text | YES | None |
| long_description | text | YES | None |
| internal_category_code | text | YES | None |
| internal_category_raw | text | YES | None |
| mbs_type | text | YES | None |
| sellable_standalone | boolean | NO | true |
| variant_group_key | text | YES | None |
| collection_name | text | YES | None |
| homelegance_item_no | text | YES | None |
| port_of_origin | text | YES | None |
| product_style | text | YES | None |
| product_type | text | YES | None |
| pieces_per_carton | integer | YES | None |
| case_pack | integer | YES | None |
| setup_size_raw | text | YES | None |
| carton_dimension_raw | text | YES | None |
| cbf | numeric | YES | None |
| gross_weight | numeric | YES | None |
| net_weight | numeric | YES | None |
| pcs_raw | text | YES | None |
| freight_type_raw | text | YES | None |
| product_packing | text | YES | None |
| packing_material | text | YES | None |
| packing_standard | text | YES | None |
| carton_burst_strength | text | YES | None |
| features | ARRAY | NO | '{}'::text[] |
| fabric_color | text | YES | None |
| fabric_content | text | YES | None |
| fabric_cleaning_code | text | YES | None |
| fabric_type | text | YES | None |
| country_of_origin | text | YES | None |
| unit_price | numeric | YES | None |
| promo_price | numeric | YES | None |
| additional_product_info | jsonb | NO | '{}'::jsonb |
| internal_only_info | jsonb | NO | '{}'::jsonb |
| data_version | integer | NO | 1 |
| created_at | timestamp with time zone | NO | now() |
| updated_at | timestamp with time zone | NO | now() |
| updated_by | uuid | YES | None |
| internal_category | text | YES | None |
| internal_item_type | text | YES | None |
| upc | text | YES | None |
| master_upc | ARRAY | YES | None |
| selling_features | ARRAY | NO | '{}'::text[] |
| long_description_imported | boolean | NO | false |
