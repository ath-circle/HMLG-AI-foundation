-- =============================================================
-- 185_features_to_bullet_points.sql · The Fact for AI "features" is now called bullet_points
--
-- It holds ERP's Bullet Point 1-15, so it takes their name. Only the name the AI-side reads change; the stored column
-- product_info_master.features and everything that works on it (importers, colour-variant matching, the Website
-- marketplace, taxonomy_preferences.features which is a different thing) keep their names.
--
--   prompt_ref_fact_fields            features -> bullet_points
--   v_product_for_ai                  column features -> bullet_points (same position; nothing is stored differently)
--   ai_facts_fill                     reads the component's `features` column for the bullet_points key
--   extract_data_config.fact_fields   features -> bullet_points
--   field_prompt_rules (live + draft) the facts / plan_facts / required_any_of lists, and the {existing_features} / {features}
--                                     slots in the prompt texts, now say bullet_points. field_prompt_scope_versions (the
--                                     published history) is left as it was: listing-api still understands the old name,
--                                     so rolling back to an old version keeps working.
--
-- Apply AFTER listing-api that understands both names is deployed.
-- =============================================================

update prompt_ref_fact_fields set name = 'bullet_points' where name = 'features';

drop view v_product_for_ai;
create view v_product_for_ai as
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
    features AS bullet_points,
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
comment on column v_product_for_ai.bullet_points is
  'ERP Bullet Point 1-15 (stored in product_info_master.features).';

create or replace function ai_facts_fill(p_product_id uuid, p_facts jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  v_k      text;
  v_col    text;
  v_obj    jsonb;
  v_out    jsonb := p_facts;
  v_set    boolean;
  v_fill   boolean;
begin
  select true, nullif(btrim(coalesce(r.raw ->> 'Bullet Point 2', '')), '') is null
    into v_set, v_fill
    from product_info_master p
    join erp_catalog_raw r on r.model_number = p.model_number and r.row_kind = 'MASTER'
   where p.id = p_product_id and r.raw ->> 'Single (2)' = 'False'
   limit 1;
  if not coalesce(v_set, false) then
    return p_facts;
  end if;

  select jsonb_object_agg(c.model_number, jsonb_build_object('item_type', c.internal_item_type, 'quantity', x.quantity,
                                                             'attributes', coalesce(f.attributes, '{}'::jsonb)))
    into v_obj
    from product_relations x
    join product_info_master c on c.id = x.child_product_id
    left join v_product_facts f on f.product_id = c.id
   where x.parent_product_id = p_product_id and x.relation_type = 'COMPONENT' and coalesce(x.active, true);
  if v_obj is not null then
    v_out := v_out || jsonb_build_object('set_pieces', v_obj);
  end if;

  if not v_fill then
    return v_out;
  end if;

  foreach v_k in array array['description', 'long_description', 'setup_size_raw', 'carton_dimension_raw', 'cbf',
                             'gross_weight', 'net_weight', 'bullet_points', 'fabric_color', 'fabric_content',
                             'fabric_cleaning_code', 'fabric_type', 'country_of_origin', 'selling_features']
  loop
    v_col := case when v_k = 'bullet_points' then 'features' else v_k end;   -- the stored column keeps its name
    if p_facts -> v_k is null or p_facts -> v_k in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then
      select case when bool_or(t.val is not null) then jsonb_object_agg(t.model_number, coalesce(t.val, '""'::jsonb)) end
        into v_obj
        from (select c.model_number,
                     case when to_jsonb(c) -> v_col is null or to_jsonb(c) -> v_col in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)
                          then null else to_jsonb(c) -> v_col end as val
                from product_relations x
                join product_info_master c on c.id = x.child_product_id
               where x.parent_product_id = p_product_id and x.relation_type = 'COMPONENT' and coalesce(x.active, true)) t;
      if v_obj is not null then
        v_out := v_out || jsonb_build_object(v_k, v_obj);
      end if;
    end if;
  end loop;
  return v_out;
end;
$$;

update extract_data_config set fact_fields = array_replace(fact_fields, 'features', 'bullet_points') where 'features' = any (fact_fields);

-- the lists and the {existing_features} / {features} slots. "features" in quotes only ever matches a list item: a quote
-- inside a prompt text is stored escaped, so it is never followed straight by a quote.
update public.field_prompt_rules
   set settings = replace(replace(replace(settings::text, '"features"', '"bullet_points"'),
                                  '{existing_features}', '{bullet_points}'), '{features}', '{bullet_points}')::jsonb
 where settings::text like '%"features"%' or settings::text like '%{existing_features}%' or settings::text like '%{features}%';
update fp_draft.field_prompt_rules
   set settings = replace(replace(replace(settings::text, '"features"', '"bullet_points"'),
                                  '{existing_features}', '{bullet_points}'), '{features}', '{bullet_points}')::jsonb
 where settings::text like '%"features"%' or settings::text like '%{existing_features}%' or settings::text like '%{features}%';

revoke all on function ai_facts_fill(uuid, jsonb) from public, anon, authenticated;
grant execute on function ai_facts_fill(uuid, jsonb) to service_role;
