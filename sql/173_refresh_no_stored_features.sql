-- =============================================================
-- 173_refresh_no_stored_features.sql · wf0_refresh_bundle_components no longer copies component features into a set
--
-- It used to put the alphabetically sorted union of a set's components' features into the set's own features when that was
-- empty. That stored copy is where most set features that were not in the ERP came from (sql/172 now merges them when the
-- AI reads the product, in component order, and stores nothing). The function still rebuilds bundle_components and calls
-- set_rollup_apply.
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
           v.fabric_type, v.fabric_content, v.fabric_color, v.setup_size_raw, v.selling_features,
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
        'attributes',        attributes,
        'selling_features',  to_jsonb(selling_features),
        'filter_style',      attributes -> 'filter_style' ->> 'v'
      ) order by model_number) as components_json
    from children
    group by parent_product_id
  )
  update product_info_master m
  set bundle_components = a.components_json,
      updated_at = now()
  from agg a
  where m.id = a.parent_product_id;

  get diagnostics v_updated = row_count;

  -- the master's own empty fields that its components agree on (set_rollup_fields)
  perform set_rollup_apply(p_parent_product_ids);

  return jsonb_build_object(
    'masters_updated', v_updated,
    'scope', case when p_parent_product_ids is null then 'all_bundle_masters' else 'targeted' end
  );
end;
$function$;
