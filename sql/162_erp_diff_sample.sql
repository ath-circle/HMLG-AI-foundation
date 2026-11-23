-- =============================================================
-- 162_erp_diff_sample.sql · The change preview works on a sample of the pending lines
--
-- erp_diff() compared every pending line in one call: 4400 models took 10s, over the 8s limit the Upload page's
-- call runs under. It now compares a sample of at most p_sample lines (default 1500, picked by a hash of the model
-- so it is spread over the file), which is what the per-field counts are for; the two "(models ...)" rows still
-- count all pending models.
-- =============================================================

drop function if exists erp_diff();

CREATE OR REPLACE FUNCTION public.erp_diff(p_sample integer DEFAULT 1500)
 RETURNS TABLE(field text, same integer, differ integer, db_empty integer, erp_empty integer)
 LANGUAGE plpgsql
 STABLE
AS $function$
#variable_conflict use_column
begin
  return query
  with pending as (
    select array_agg(id) as ids from (select id from erp_catalog_raw where applied_hash is distinct from apply_hash
                                        order by md5(model_number) limit greatest(p_sample, 1)) s
  ), items as (
    select e as elem from pending, jsonb_array_elements(erp_catalog_payload(pending.ids)) e
  ), joined as (
    select i.elem, to_jsonb(p) as prod
    from items i
    join product_info_master p on p.model_number = i.elem->>'model'
  ), pairs as (
    select m.k as field,
           nullif(btrim(j.elem->>m.k), '') as a,
           nullif(btrim(j.prod->>m.col), '') as b
    from joined j
    cross join (values
      ('description', 'description'), ('long_description', 'long_description'), ('categories', 'internal_category_raw'),
      ('collection', 'collection_name'), ('setup_size', 'setup_size_raw'), ('carton_dimension', 'carton_dimension_raw'),
      ('cbf', 'cbf'), ('gross_weight', 'gross_weight'), ('net_weight', 'net_weight'), ('pcs', 'pcs_raw'), ('freight', 'freight_type_raw'),
      ('fabric_color', 'fabric_color'), ('fabric_content', 'fabric_content'), ('fabric_cleaning_code', 'fabric_cleaning_code'),
      ('fabric_type', 'fabric_type'), ('country', 'country_of_origin'), ('unit_price', 'unit_price'), ('promo_price', 'promo_price'),
      ('upc', 'upc')
    ) as m(k, col)
    union all
    select 'features',
           nullif(array_to_string(array(select jsonb_array_elements_text(j.elem->'features')), ' | '), ''),
           nullif(array_to_string(array(select jsonb_array_elements_text(j.prod->'features')), ' | '), '')
    from joined j
  ), normed as (
    select field,
           case when a ~ '^-?[0-9]+(\.[0-9]+)?$' then trim_scale(a::numeric)::text else regexp_replace(a, '\s+', ' ', 'g') end as a,
           case when b ~ '^-?[0-9]+(\.[0-9]+)?$' then trim_scale(b::numeric)::text else regexp_replace(b, '\s+', ' ', 'g') end as b
    from pairs
  )
  select n.field,
         (count(*) filter (where n.a is not distinct from n.b))::int,
         (count(*) filter (where n.a is not null and n.b is not null and n.a <> n.b))::int,
         (count(*) filter (where n.a is not null and n.b is null))::int,
         (count(*) filter (where n.a is null and n.b is not null))::int
  from normed n
  group by n.field
  union all
  select '(models pending)', 0, (select count(distinct model_number) from erp_catalog_raw where applied_hash is distinct from apply_hash)::int, 0, 0
  union all
  select '(models new to the database)', 0,
         (select count(distinct r.model_number) from erp_catalog_raw r
           where r.applied_hash is distinct from r.apply_hash
             and not exists (select 1 from product_info_master p where p.model_number = r.model_number))::int, 0, 0
  order by 1;
end;
$function$;

revoke execute on function erp_diff(integer) from public, anon, authenticated;
grant execute on function erp_diff(integer) to service_role;
