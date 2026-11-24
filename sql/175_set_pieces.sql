-- =============================================================
-- 175_set_pieces.sql · set_pieces: which pieces a set has, for the AI
--
-- Every set (a product whose ERP MASTER row has "Single (2)" = False) now reads with one more fact, set_pieces: one entry per
-- component, {"5919S": {"item_type": "Dining Room Chairs", "quantity": 4, "attributes": {...}}, ...}. It is what bundle_components gave for
-- "how many pieces, what is each, and its own attributes (seat width, arm height...)" (the piece count is the sum of the quantities). The per-component values of the
-- empty facts (sql/174) are unchanged and still apply only when the set has no Bullet Point 2.
-- =============================================================

create or replace function ai_facts_fill(p_product_id uuid, p_facts jsonb) returns jsonb
language plpgsql
stable
as $$
declare
  v_k      text;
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
                             'gross_weight', 'net_weight', 'features', 'fabric_color', 'fabric_content',
                             'fabric_cleaning_code', 'fabric_type', 'country_of_origin', 'selling_features']
  loop
    if p_facts -> v_k is null or p_facts -> v_k in ('null'::jsonb, '""'::jsonb, '[]'::jsonb) then
      select case when bool_or(t.val is not null) then jsonb_object_agg(t.model_number, coalesce(t.val, '""'::jsonb)) end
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

-- the draft copy of the test context (Field Prompt Manager "Save & test" on the draft) reads the same facts
CREATE OR REPLACE FUNCTION fp_draft.field_test_context(p_marketplace_code text, p_model_number text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'fp_draft', 'public'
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
                       from jsonb_each(public.ai_facts_fill(v.id, to_jsonb(v)) || jsonb_build_object('marketplace_collection_name',
                              to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                       where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
    'attributes', coalesce(f.attributes, '{}'::jsonb))
  from it
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.marketplace_id and cmn.final_name is not null
$function$;
