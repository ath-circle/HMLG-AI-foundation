-- =============================================================
-- 93_create_bundle_master_any_suffix.sql · "Create a Set" accepts any
-- suffix after *2 / *3, not just PW
--
-- wf0_create_bundle_master() (sql/89/90) only recognized *2, *3, *2PW and
-- *3PW. Real catalog masters use longer tails - 8340GRY*2PWHB already exists
-- with components 8340GRY-2PWHB + 8340GRY-3PWHB - so creating
-- 8340GRY*3PWHB was refused as "unrecognized suffix" even though all three
-- of its components (8340GRY-1PWHB / -2PWHB / -3PWHB) are in the catalog.
--
-- Now: "*2" or "*3" selects the component set (Sofa+Love Seat, or
-- Chair+Love Seat+Sofa), and whatever follows that digit is carried onto
-- every component's model number as-is (PW, PWHB, ...). The tail may not
-- start with a digit, so *25 / *39 and the *4/*5/*9 bedroom/dining-style
-- codes are still "unrecognized". The trade-off, accepted on purpose: a
-- mistyped tail used to be caught as "unrecognized suffix"; it now shows up
-- as "missing components" (listing the model numbers it looked for).
--
-- Components are matched by exact model number only - a component whose
-- real name has a trailing "*" (8429-1*) is NOT picked up for 8429*3; by
-- design there is no fallback, so those stay "missing components".
--
-- Only this function changes; the rest of the body is unchanged from
-- sql/90.
-- =============================================================

create or replace function wf0_create_bundle_master(
  p_master_model_numbers text[]
) returns jsonb
language plpgsql
as $$
declare
  v_model text;
  v_root text;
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

    -- "*2" / "*3" picks the component set; whatever follows that digit
    -- (PW, PWHB, ...) is carried onto every component's model number as-is.
    -- The tail may not start with another digit, so *25 / *39 and the
    -- bedroom/dining-style *4 / *5 / *9 codes stay unrecognized.
    if v_suffix !~ '^[23]([^0-9].*)?$' then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    end if;
    v_tail := substring(v_suffix from 2);
    v_required := case left(v_suffix, 1)
      when '2' then array['-3' || v_tail, '-2' || v_tail]                -- Sofa, Love Seat
      else          array['-3' || v_tail, '-2' || v_tail, '-1' || v_tail] -- Sofa, Love Seat, Chair
    end;

    if exists (select 1 from product_info_master where model_number = v_model) then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'already_exists');
      continue;
    end if;

    select array_agg(v_root || s) into v_component_models from unnest(v_required) s;

    select
      jsonb_agg(jsonb_build_object('id', p.id, 'model_number', p.model_number, 'description', p.description)
                order by array_position(v_required, substring(p.model_number from length(v_root) + 1))),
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
$$;

revoke all on function wf0_create_bundle_master(text[]) from public, anon, authenticated;
grant execute on function wf0_create_bundle_master(text[]) to service_role;
