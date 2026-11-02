-- sql/127: a set's component snapshot also carries each piece's selling features and its filter style.
--
-- bundle_components (product_info_master) is a snapshot: per piece its copy, features, fabric, size, quantity and attributes. It now
-- also has `selling_features` (the piece's Selling Features & Benefits, from a New Arrival import) and `filter_style` (its Style, from a
-- New Template / New Arrival import, as the text "A, B"). Nothing is removed: the other marketplaces' SET prompts still read
-- fabric_color and the rest (sql/108). What the AI is shown is decided when the text is built (listing-api: the Wholesale SET prompts get
-- only model, description, long description, selling features, features, fabric type, size, quantity and style).
--
-- When the snapshot is taken: when sets are made / the catalog is uploaded (as before) and at the end of every applied Content Import
-- (sql/126), so a Style or selling feature imported after the set was made reaches it. All snapshots are rebuilt once here.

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
