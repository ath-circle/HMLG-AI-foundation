-- =============================================================
-- 89_create_bundle_master_from_rule.sql · Create a bundle/master row that
-- doesn't exist in the catalog at all yet (not the sql/88 case - that one
-- already had a product_info_master row, just no product_relations),
-- from a fixed, business-given naming rule rather than a Bundle-sheet
-- upload:
--
--   root*2   = root-2, root-3          (2pc: Love Seat, Sofa)
--   root*3   = root-1, root-2, root-3  (3pc: Chair, Love Seat, Sofa)
--   root*2PW = root-2PW, root-3PW
--   root*3PW = root-1PW, root-2PW, root-3PW
--
-- Confirmed against this family's own descriptions (8517PWT-1 = "Rocker
-- Reclining Chair", -2 = "...Love Seat...", -3 = "...Sofa") and the
-- pattern already live for *2 (sql/44's only working example so far).
-- *3/*2PW/*3PW have the identical shape, just a different set of required
-- component suffixes - this function is one rule, not four.
--
-- Every required component must already exist in product_info_master or
-- nothing is created for that input - never guess a component into
-- existence, and never partially create a set. The master itself must not
-- already exist either (use wf0_import_bundle / wf0_refresh_bundle_components
-- instead for a master that's already in the catalog but missing its
-- product_relations - that's the sql/88 case, not this one).
--
-- Requires every found component to agree on department (the split-first
-- half of internal_category_raw, e.g. "Seating") - refuses to create a set
-- out of components that don't actually belong together rather than
-- guessing which one is right. collection_name is filled only when every
-- component agrees too (soft - a mismatch there doesn't block creation,
-- just leaves it null).
--
-- internal_category_raw is set to the bare department name, same shape as
-- every naturally-imported bare-department bundle master (sql/88's
-- second pass). internal_category/internal_item_type are then produced by
-- calling the *existing* derive_product_taxonomy() (re-queried after, not
-- duplicated here) - the "<Department> Set" label lives in exactly one
-- place, sql/88's function body, and renaming it there is enough.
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
  v_new_id uuid;
  v_results jsonb := '[]'::jsonb;
  v_created_ids uuid[] := '{}';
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

    v_required := case v_suffix
      when '2'   then array['-3', '-2']            -- Sofa, Love Seat
      when '3'   then array['-3', '-2', '-1']       -- Sofa, Love Seat, Chair
      when '2PW' then array['-3PW', '-2PW']
      when '3PW' then array['-3PW', '-2PW', '-1PW']
      else null
    end;
    if v_required is null then
      v_results := v_results || jsonb_build_object('model_number', v_model, 'status', 'unrecognized_suffix');
      continue;
    end if;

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

    insert into product_info_master (model_number, description, internal_category_raw, collection_name, sellable_standalone)
    values (v_model, v_description, v_department, v_collection_name, true)
    returning id into v_new_id;

    insert into product_relations (parent_product_id, child_product_id, relation_type, quantity)
    select v_new_id, (c->>'id')::uuid, 'COMPONENT', 1
    from jsonb_array_elements(v_components) c;

    perform wf0_refresh_bundle_components(array[v_new_id]);
    v_created_ids := v_created_ids || v_new_id;

    v_results := v_results || jsonb_build_object(
      'model_number', v_model, 'status', 'created', 'master_id', v_new_id,
      'component_model_numbers', v_component_models, 'description', v_description
    );
  end loop;

  -- One place the "<Department> Set" label lives (sql/88) - re-run it so
  -- every master just created gets classified the same way a naturally
  -- imported one would, then merge internal_category/internal_item_type
  -- back into this call's own results instead of returning them blank.
  if array_length(v_created_ids, 1) is not null then
    perform derive_product_taxonomy();
    select jsonb_agg(
      case when (r->>'status') = 'created' and (r->>'master_id')::uuid = any(v_created_ids)
        then r || jsonb_build_object(
          'internal_category', p.internal_category, 'internal_item_type', p.internal_item_type
        )
        else r
      end
    )
    into v_results
    from jsonb_array_elements(v_results) r
    left join product_info_master p on p.id = nullif(r->>'master_id', '')::uuid;
  end if;

  return jsonb_build_object('results', v_results);
end;
$$;

revoke all on function wf0_create_bundle_master(text[]) from public, anon, authenticated;
grant execute on function wf0_create_bundle_master(text[]) to service_role;
