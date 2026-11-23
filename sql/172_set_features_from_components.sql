-- =============================================================
-- 172_set_features_from_components.sql · A set's empty bullet points come from its components when the AI reads it
--
-- v_product_for_ai is what generation and exports read as "the product". For a set (a product with COMPONENT
-- relations) whose own features has fewer than 2 entries (the ERP gave the set no Bullet Point 2), features is its own
-- entries followed by its components' entries, in component order, without repeats, at most 20. A set with 2 or more of
-- its own bullets, and every single product, is untouched. Nothing is stored: product_info_master.features stays exactly
-- what the ERP wrote, so a change to a component shows up in the set's next generation.
-- =============================================================

create or replace view v_product_for_ai as
 SELECT p.id,
    p.model_number,
    p.description,
    p.long_description,
    p.internal_category_code,
    p.mbs_type,
    p.sellable_standalone,
    p.variant_group_key,
    p.collection_name,
    p.product_style,
    p.product_type,
    p.setup_size_raw,
    p.carton_dimension_raw,
    p.cbf,
    p.gross_weight,
    p.net_weight,
    p.pieces_per_carton,
    p.case_pack,
    case when coalesce(cardinality(p.features), 0) < 2 then
      coalesce((
        select (p.features || array_agg(t.val order by t.o) filter (where not (t.val = any (p.features))))[1:20]
          from (select f.val, min(r.sequence_no * 1000 + f.n) as o
                  from product_relations r
                  join product_info_master c on c.id = r.child_product_id
                  cross join lateral unnest(c.features) with ordinality as f(val, n)
                 where r.parent_product_id = p.id and r.relation_type = 'COMPONENT' and coalesce(r.active, true)
                 group by f.val) t
         having count(*) > 0
      ), p.features)
    else p.features end as features,
    p.fabric_color,
    p.fabric_content,
    p.fabric_cleaning_code,
    p.fabric_type,
    p.country_of_origin,
    p.additional_product_info,
    p.data_version,
    p.selling_features,
    ( SELECT cc.copy_text
           FROM collection_copy cc
          WHERE (p.model_number = ANY (cc.member_models))
          ORDER BY cc.applied_at DESC, cc.id
         LIMIT 1) AS collection_marketing_copy,
    p.bundle_components
   FROM product_info_master p;
