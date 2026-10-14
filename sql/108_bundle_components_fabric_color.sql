-- =============================================================
-- 108_bundle_components_fabric_color.sql
-- Each piece in bundle_components now also carries its fabric_color. 662 of the 1,000 sets have at least one
-- piece with a color (1,040 pieces) while the set master itself almost never does (37 of 1,000), and
-- titles use a color. Redefines wf0_refresh_bundle_components() (sql/88) with that one extra key, then
-- refreshes every bundle.
-- =============================================================

CREATE OR REPLACE FUNCTION public.wf0_refresh_bundle_components(p_parent_product_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_updated int := 0;
begin
  with scope as (
    select distinct pr.parent_product_id
    from product_relations pr
    where pr.relation_type = 'COMPONENT'
      and (p_parent_product_ids is null or pr.parent_product_id = any(p_parent_product_ids))
  ),
  children as (
    select pr.parent_product_id, pr.quantity,
           v.model_number, v.description, v.long_description, v.features,
           v.fabric_type, v.fabric_content, v.fabric_color, v.setup_size_raw,
           coalesce(vf.attributes, '{}'::jsonb) as attributes
    from product_relations pr
    join scope s on s.parent_product_id = pr.parent_product_id
    join v_product_for_ai v on v.id = pr.child_product_id
    left join v_product_facts vf on vf.product_id = pr.child_product_id
    where pr.relation_type = 'COMPONENT'
  ),
  agg as (
    select
      parent_product_id,
      jsonb_agg(jsonb_build_object(
        'model_number',     model_number,
        'description',      description,
        'long_description', long_description,
        'features',         to_jsonb(features),
        'fabric_type',       fabric_type,
        'fabric_content',    fabric_content,
        'fabric_color',      fabric_color,
        'setup_size_raw',    setup_size_raw,
        'quantity',          quantity,
        'attributes',        attributes
      ) order by model_number) as components_json,
      case when count(distinct fabric_type) filter (where fabric_type is not null) = 1
           then max(fabric_type) filter (where fabric_type is not null) end as agreed_fabric_type,
      case when count(distinct fabric_content) filter (where fabric_content is not null) = 1
           then max(fabric_content) filter (where fabric_content is not null) end as agreed_fabric_content
    from children
    group by parent_product_id
  ),
  feat as (
    select parent_product_id, array_agg(distinct f order by f) as union_features
    from children, unnest(features) as f
    group by parent_product_id
  )
  update product_info_master m
  set bundle_components = a.components_json,
      fabric_type    = coalesce(m.fabric_type, a.agreed_fabric_type),
      fabric_content = coalesce(m.fabric_content, a.agreed_fabric_content),
      features = case when coalesce(array_length(m.features, 1), 0) = 0
                       then coalesce(ft.union_features, '{}'::text[])
                       else m.features end,
      updated_at = now()
  from agg a
  left join feat ft on ft.parent_product_id = a.parent_product_id
  where m.id = a.parent_product_id;

  get diagnostics v_updated = row_count;

  return jsonb_build_object(
    'masters_updated', v_updated,
    'scope', case when p_parent_product_ids is null then 'all_bundle_masters' else 'targeted' end
  );
end;
$function$;

select wf0_refresh_bundle_components(null);
