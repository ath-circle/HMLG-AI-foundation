-- =============================================================
-- 174_set_facts_per_component.sql · What the AI reads for a set: an empty field becomes a per-component JSON
--
-- Rule (the ERP's own flags): a product whose ERP MASTER row has "Single (2)" = False (a set) and an empty "Bullet Point 2"
-- is a set the ERP gave no bullet points. When its facts are read for an AI call, every field in the list below that is
-- empty on the set becomes a JSON object with one entry per component, e.g. fabric_type:
--   {"5919-71T": "-", "5919-71B": "-", "5919S": "Textured"}
-- (a component without a value shows "-"; a field no component has a value for stays empty). Nothing is stored: the
-- product table keeps exactly what the ERP wrote. A set with its own Bullet Point 2 is read as it is.
--
-- This replaces two earlier ways of filling a set: set_rollup_fields (a stored value when all components agreed; every row
-- is switched off here and erp_clear_non_erp() empties what it had stored) and the flat features merge in v_product_for_ai
-- (sql/172; the view goes back to the plain columns).
-- =============================================================

update set_rollup_fields set active = false;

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
    bundle_components
   FROM product_info_master;

create or replace function ai_facts_fill(p_product_id uuid, p_facts jsonb) returns jsonb
language plpgsql
stable
as $$
declare
  v_k    text;
  v_obj  jsonb;
  v_out  jsonb := p_facts;
begin
  if not exists (
    select 1
      from product_info_master p
      join erp_catalog_raw r on r.model_number = p.model_number and r.row_kind = 'MASTER'
     where p.id = p_product_id
       and r.raw ->> 'Single (2)' = 'False'
       and nullif(btrim(coalesce(r.raw ->> 'Bullet Point 2', '')), '') is null
  ) then
    return p_facts;
  end if;

  foreach v_k in array array['description', 'long_description', 'setup_size_raw', 'carton_dimension_raw', 'cbf',
                             'gross_weight', 'net_weight', 'features', 'fabric_color', 'fabric_content',
                             'fabric_cleaning_code', 'fabric_type', 'country_of_origin', 'selling_features']
  loop
    if p_facts -> v_k is null or p_facts -> v_k in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then
      select case when bool_or(t.val is not null) then jsonb_object_agg(t.model_number, coalesce(t.val, '"-"'::jsonb)) end
        into v_obj
        from (select c.model_number,
                     case when to_jsonb(c) -> v_k is null or to_jsonb(c) -> v_k in ('null'::jsonb, '""'::jsonb, '[]'::jsonb)
                          then null else to_jsonb(c) -> v_k end as val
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

revoke execute on function ai_facts_fill(uuid, jsonb) from public, anon, authenticated;
grant execute on function ai_facts_fill(uuid, jsonb) to service_role;


CREATE OR REPLACE FUNCTION public.wf2_field_context(p_batch_id uuid, p_item_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  with b0 as (
    select m.id as marketplace_id, m.marketplace_code, pm.marketplace_code as parent_code
    from batches bt
    join marketplaces m on m.id = bt.marketplace_id
    left join marketplaces pm on pm.id = m.parent_marketplace_id
    where bt.id = p_batch_id
  ),
  it0 as (
    select bi.id, bi.product_id, p.internal_category, p.internal_item_type, p.collection_name,
           field_rules_resolve(b0.marketplace_code, p.internal_category, p.internal_item_type) as own
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    cross join b0
    where bi.batch_id = p_batch_id and bi.id = any (p_item_ids)
  ),
  it as (
    select it0.*,
           coalesce(src.marketplace_code, b0.marketplace_code) as eff_code,
           coalesce(src.id, b0.marketplace_id)                  as eff_marketplace_id,
           case when src.marketplace_code is null then b0.parent_code else spm.marketplace_code end as eff_parent,
           case when src.marketplace_code is null then it0.own
                else field_rules_resolve(src.marketplace_code, it0.internal_category, it0.internal_item_type) end as cfg
    from it0
    cross join b0
    left join marketplaces src on src.marketplace_code = it0.own #>> '{fields,*,rules_from}'
    left join marketplaces spm on spm.id = src.parent_marketplace_id
  ),
  mods as (
    select it.id,
           case
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'boolean'
                  and not (it.cfg #>> '{fields,*,brand_voice}')::boolean then null
             when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'string'
                  then brand_voice_text(it.cfg #>> '{fields,*,brand_voice}')
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.eff_code)
                  then brand_voice_text(it.eff_code)
             when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.eff_parent)
                  then brand_voice_text(it.eff_parent)
             else brand_voice_text('')
           end as voice,
           case
             when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'boolean'
                  and not (it.cfg #>> '{fields,*,selection_rules}')::boolean then null
             when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'string'
                  then selection_rules_text(it.cfg #>> '{fields,*,selection_rules}')
             when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.eff_code)
                  then selection_rules_text(it.eff_code)
             when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.eff_parent)
                  then selection_rules_text(it.eff_parent)
             else selection_rules_text('')
           end as selection
    from it
  )
  select coalesce(jsonb_object_agg(it.id, jsonb_build_object(
           'category',  it.internal_category,
           'item_type', it.internal_item_type,
           'config',    it.cfg,
           'rules_from', case when it.eff_code <> (select marketplace_code from b0) then it.eff_code end,
           'brand_voice', mods.voice,
           'selection_rules', mods.selection,
           'taxonomy_preference', taxonomy_preference_json(it.internal_category, it.internal_item_type),
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(ai_facts_fill(v.id, to_jsonb(v)) || jsonb_build_object('marketplace_collection_name',
                                     to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                              where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
           'attributes', coalesce(f.attributes, '{}'::jsonb)
         )), '{}'::jsonb)
  from it
  join mods on mods.id = it.id
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.eff_marketplace_id and cmn.final_name is not null
  where coalesce((it.own #>> '{fields,*,use_field_prompts}')::boolean, false)
    and exists (
    select 1 from jsonb_each(it.cfg -> 'fields') fe
    where fe.key not in ('*', 'plan') and coalesce((fe.value ->> 'enabled')::boolean, true)
  )
$function$;

CREATE OR REPLACE FUNCTION public.field_test_context(p_marketplace_code text, p_model_number text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  with b as (
    select m.id as marketplace_id, m.marketplace_code, pm.marketplace_code as parent_code
    from marketplaces m left join marketplaces pm on pm.id = m.parent_marketplace_id
    where m.marketplace_code = p_marketplace_code
  ),
  p as (select * from product_info_master where model_number = p_model_number limit 1),
  it as (
    select p.id as product_id, p.model_number, p.internal_category, p.internal_item_type, p.collection_name, b.marketplace_id,
           b.marketplace_code, b.parent_code,
           field_rules_resolve(b.marketplace_code, p.internal_category, p.internal_item_type) as cfg
    from p cross join b
  )
  select jsonb_build_object(
    'model_number', it.model_number,
    'category',     it.internal_category,
    'item_type',    it.internal_item_type,
    'photo_key',    r2_photo_key(it.model_number),
    'config',       it.cfg,
    'brand_voice',
      case
        when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'boolean' and not (it.cfg #>> '{fields,*,brand_voice}')::boolean then null
        when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'string' then brand_voice_text(it.cfg #>> '{fields,*,brand_voice}')
        when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.marketplace_code) then brand_voice_text(it.marketplace_code)
        when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.parent_code) then brand_voice_text(it.parent_code)
        else brand_voice_text('')
      end,
    'selection_rules',
      case
        when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'boolean' and not (it.cfg #>> '{fields,*,selection_rules}')::boolean then null
        when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'string' then selection_rules_text(it.cfg #>> '{fields,*,selection_rules}')
        when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.marketplace_code) then selection_rules_text(it.marketplace_code)
        when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.parent_code) then selection_rules_text(it.parent_code)
        else selection_rules_text('')
      end,
    'taxonomy_preference', taxonomy_preference_json(it.internal_category, it.internal_item_type),
    'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                       from jsonb_each(ai_facts_fill(v.id, to_jsonb(v)) || jsonb_build_object('marketplace_collection_name',
                              to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                       where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
    'attributes', coalesce(f.attributes, '{}'::jsonb))
  from it
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.marketplace_id and cmn.final_name is not null
$function$;

