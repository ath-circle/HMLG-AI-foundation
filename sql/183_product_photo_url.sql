-- =============================================================
-- 183_product_photo_url.sql · The product's R2 photo link as a column of v_product_for_ai
--
-- So anything that reads the product data straight from the database (an agent on the Supabase MCP, a SQL query)
-- sees the same photo the generators attach. Same photo and same link as listing-api's r2ResizeUrl(): the
-- wholesale/ photo r2_photo_key() picks, through the resize URL (1024 px JPEG). null when the model has no photo.
--
-- Not added to prompt_ref_fact_fields: the model cannot open a link, the photo itself is already attached to the
-- calls that ask for it. v_product_for_ai gains the column at the end; nothing reads it by position.
-- =============================================================

-- Percent-encodes everything but unreserved characters and "/", like encodeURIComponent per path segment.
create or replace function url_encode_path(p text)
returns text
language sql
immutable
as $$
  select string_agg(
           case when ch ~ '[A-Za-z0-9._~/-]' then ch
                else (select string_agg('%' || upper(lpad(to_hex(b), 2, '0')), '')
                      from (select get_byte(convert_to(ch, 'UTF8'), i) as b
                            from generate_series(0, octet_length(convert_to(ch, 'UTF8')) - 1) i) x)
           end, '' order by n)
  from regexp_split_to_table(p, '') with ordinality as t(ch, n)
$$;

create or replace function r2_photo_url(p_model text)
returns text
language sql
stable
as $$
  select 'https://images.homelegance.work/cdn-cgi/image/width=1024,height=1024,fit=scale-down,format=jpeg/'
         || url_encode_path(k)
  from (select r2_photo_key(p_model) as k) s
  where k is not null
$$;

create or replace view v_product_for_ai as
 SELECT id,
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
    ( SELECT cc.copy_text
           FROM collection_copy cc
          WHERE (product_info_master.model_number = ANY (cc.member_models))
          ORDER BY cc.applied_at DESC, cc.id
         LIMIT 1) AS collection_marketing_copy,
    r2_photo_url(model_number) AS photo_url
   FROM product_info_master;

comment on column v_product_for_ai.photo_url is
  'The product''s R2 photo (wholesale/, the one the generators attach), as a 1024 px JPEG link. null = no photo in R2.';
