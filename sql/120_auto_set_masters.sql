-- =============================================================
-- 120_auto_set_masters.sql · "Create a Set" also builds Bedroom *3, and the missing sets can be found
--
-- The website export lists most masters itself (216 of 217 possible *2 masters were in it) but not
-- the Seating *3 (chair + love seat + sofa) and not the Bedroom *3, so those have to be created.
--
--   Seating  <root>*3<tail>  = <root>-1<tail> + <root>-2<tail> + <root>-3<tail>      (as before)
--   Bedroom  <base>-1*3      = <base>-1*      + <base>-5       + <base>-6            (new)
--
-- wf0_create_bundle_master() gets the Bedroom branch (the master's name ends in "-1*3"; the department
-- of the components decides Bedroom Set / Youth Bedroom Set). wf0_missing_set_masters() lists the
-- masters that can be built from what is in the catalog and are not there yet, so every upload can
-- build them. A set with a missing component is simply not listed; it appears once the component is.
-- =============================================================

CREATE OR REPLACE FUNCTION public.wf0_create_bundle_master(p_master_model_numbers text[])
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
declare
  v_model text;
  v_root text;
  v_bed_base text;
  v_suffix text;
  v_tail text;
  v_required text[];
  v_component_models text[];
  v_components jsonb;
  v_comp_count int;
  v_found_count int;
  v_missing text[];
  v_department text;
  v_department_count int;
  v_collection_name text;
  v_collection_count int;
  v_description text;
  v_item_type text;
  v_new_id uuid;
  v_results jsonb := '[]'::jsonb;
begin
  if p_master_model_numbers is null or array_length(p_master_model_numbers, 1) is null then
    raise exception 'p_master_model_numbers is required';
  end if;

  foreach v_model in array p_master_model_numbers loop
    v_model := btrim(coalesce(v_model, ''));
    if v_model = '' then
      continue;
    end if;

    if position('*' in v_model) = 0 then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    end if;
    v_root := split_part(v_model, '*', 1);
    v_suffix := split_part(v_model, '*', 2);

    -- Bedroom / Youth "*3": <base>-1*3 = bed <base>-1* + <base>-5 + <base>-6. The master's own name
    -- is <base>-1*3, so v_root ends in "-1"; the components are named from <base>, not from v_root.
    v_bed_base := null;
    if v_suffix = '3' and v_root ~ '-1$' then
      v_bed_base := substring(v_root from 1 for length(v_root) - 2);
      v_required := array['-1*', '-5', '-6'];
      v_tail := '';
    -- Seating "*2" / "*3" picks the component set; whatever follows that digit
    -- (PW, PWHB, ...) is carried onto every component's model number as-is.
    -- The tail may not start with another digit, so *25 / *39 and the
    -- bedroom/dining-style *4 / *5 / *9 codes stay unrecognized.
    elsif v_suffix !~ '^[23]([^0-9].*)?$' then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    else
      v_tail := substring(v_suffix from 2);
      v_required := case left(v_suffix, 1)
        when '2' then array['-3' || v_tail, '-2' || v_tail]                -- Sofa, Love Seat
        else          array['-3' || v_tail, '-2' || v_tail, '-1' || v_tail] -- Sofa, Love Seat, Chair
      end;
    end if;

    if exists (select 1 from product_info_master where model_number = v_model) then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'already_exists');
      continue;
    end if;

    select array_agg(coalesce(v_bed_base, v_root) || s) into v_component_models from unnest(v_required) s;

    select
      jsonb_agg(jsonb_build_object('id', p.id, 'model_number', p.model_number, 'description', p.description)
                order by array_position(v_required, substring(p.model_number from length(coalesce(v_bed_base, v_root)) + 1))),
      count(*),
      count(distinct split_part(p.internal_category_raw, ';', 1)),
      max(split_part(p.internal_category_raw, ';', 1)),
      count(distinct p.collection_name) filter (where p.collection_name is not null),
      max(p.collection_name)
    into v_components, v_found_count, v_department_count, v_department, v_collection_count, v_collection_name
    from product_info_master p
    where p.model_number = any(v_component_models);

    v_comp_count := array_length(v_required, 1);
    if coalesce(v_found_count, 0) < v_comp_count then
      select array_agg(m) into v_missing
      from unnest(v_component_models) m
      where not exists (select 1 from product_info_master p2 where p2.model_number = m);
      v_results := v_results || jsonb_build_object(
        'model_number', v_model, 'status', 'missing_components', 'missing', to_jsonb(v_missing)
      );
      continue;
    end if;

    if v_department_count <> 1 or v_department is null then
      v_results := v_results || jsonb_build_object(
        'model_number', v_model, 'status', 'category_mismatch',
        'detail', 'components do not agree on a single department (internal_category_raw)'
      );
      continue;
    end if;
    if v_collection_count <> 1 then
      v_collection_name := null; -- components disagree (or none had one) - leave it null, not a hard failure
    end if;

    select string_agg(c->>'description', ', ' order by ord)
      into v_description
    from jsonb_array_elements(v_components) with ordinality as t(c, ord);
    v_description := v_comp_count::text || 'pc Set: ' || v_description;

    -- Classified directly here (same label as derive_product_taxonomy()'s
    -- bundle pass would give it, via the same shared function) instead of
    -- calling that function - it does a full-table recompute, which is
    -- what timed out creating just one master (see this file's header).
    v_item_type := bundle_department_set_label(v_department);

    insert into product_info_master
      (model_number, description, internal_category_raw, internal_category, internal_item_type, collection_name, sellable_standalone)
    values
      (v_model, v_description, v_department, v_department, v_item_type, v_collection_name, true)
    returning id into v_new_id;

    insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
    select v_new_id, (c->>'id')::uuid, 'COMPONENT', 1
    from jsonb_array_elements(v_components) c;

    perform wf0_refresh_bundle_components(array[v_new_id]);

    v_results := v_results || jsonb_build_object(
      'model_number', v_model, 'status', 'created', 'master_id', v_new_id,
      'component_model_numbers', v_component_models, 'description', v_description,
      'internal_category', v_department, 'internal_item_type', v_item_type
    );
  end loop;

  return jsonb_build_object('results', v_results);
end;
$function$;


create or replace function wf0_missing_set_masters()
returns table (master_model text, kind text)
language sql
stable
as $$
  -- Seating *3: -1, -2, -3 of one root (+ tail) all exist, all Seating, master not yet there
  with c as (
    select model_number m, internal_category cat,
           (regexp_match(model_number, '^(.*?)-([123])([A-Z][A-Z0-9]*)?$'))[1] root,
           (regexp_match(model_number, '^(.*?)-([123])([A-Z][A-Z0-9]*)?$'))[2] n,
           coalesce((regexp_match(model_number, '^(.*?)-([123])([A-Z][A-Z0-9]*)?$'))[3], '') tail
    from product_info_master
    where model_number !~ '\*'
  ),
  g as (
    select root, tail, array_agg(distinct n) ns, array_agg(distinct cat) cats
    from c where root is not null group by 1, 2
  )
  select g.root || '*3' || g.tail, 'seating_3'
  from g
  where g.ns @> array['1', '2', '3'] and g.cats = array['Seating']
    and not exists (select 1 from product_info_master p where p.model_number = g.root || '*3' || g.tail)
  union all
  -- Bedroom *3: <base>-1* , <base>-5 , <base>-6 all exist, master <base>-1*3 not yet there
  select b.base || '-1*3', 'bedroom_3'
  from (
    select substring(model_number from 1 for length(model_number) - 3) base
    from product_info_master where model_number ~ '-1\*$'
  ) b
  where exists (select 1 from product_info_master where model_number = b.base || '-5')
    and exists (select 1 from product_info_master where model_number = b.base || '-6')
    and not exists (select 1 from product_info_master where model_number = b.base || '-1*3')
  order by 1
$$;

revoke all on function wf0_missing_set_masters() from public, anon, authenticated;
grant execute on function wf0_missing_set_masters() to service_role;
