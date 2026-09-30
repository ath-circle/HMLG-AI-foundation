-- =============================================================
-- 90_create_bundle_master_avoids_full_recompute.sql · Fix
-- "wf0_create_bundle_master: canceling statement due to statement timeout"
--
-- wf0_create_bundle_master() (sql/89) ended with `perform
-- derive_product_taxonomy()` so a newly created master would come out
-- classified. That function does two full-table UPDATEs over every
-- product_info_master row (5669+ as of 2026-09-30) - fine when run
-- directly (Management API, no timeout), but listing-api's rpc() helper
-- calls it through PostgREST (/rest/v1/rpc/...), whose connection role
-- (`authenticator`) has an 8s statement_timeout (see import-catalog's own
-- header comment for the same ceiling hit before). Creating one master
-- was rewriting the entire catalog's taxonomy every time - that's what
-- timed out, not the actual creation.
--
-- Fix: extract the six-department "<Department> Set" mapping into its own
-- tiny function - derive_product_taxonomy() (sql/88) now calls it too, so
-- there is still exactly one place to edit a label - and
-- wf0_create_bundle_master() sets internal_category/internal_item_type
-- directly on just the row(s) it created instead of asking
-- derive_product_taxonomy() to recompute the whole table. No behavior
-- change for derive_product_taxonomy() itself; wf0_create_bundle_master()
-- no longer touches any row but the one(s) it just created.
-- =============================================================

create or replace function bundle_department_set_label(p_department text)
returns text
language sql
immutable
as $$
  select case p_department
    when 'Bedroom'  then 'Bedroom Set'
    when 'Dining'   then 'Dining Sets'  -- plural, matches the website's own pre-existing "Dining Sets" label
    when 'Seating'  then 'Living Room Set'
    when 'Youth'    then 'Youth Bedroom Set'
    when 'Office'   then 'Office Set'
    when 'Mattress' then 'Mattress Set'
    else null
  end
$$;

comment on function bundle_department_set_label(text) is
  'The one place a bundle master''s "<Department> Set" internal_item_type
   label lives - used by both derive_product_taxonomy() (sql/88, its
   bundle-only second pass) and wf0_create_bundle_master() (sql/89/90, set
   directly on a newly created master instead of waiting for the next
   derive_product_taxonomy() run). Relabeling a department''s Set name
   needs one CREATE OR REPLACE here, not an update to every place that
   used to hardcode it.';

create or replace function derive_product_taxonomy()
returns table (classified int, room_level_only int, unclassified int)
language plpgsql
as $$
begin
  update product_info_master p
  set internal_category = coalesce(
        cw.internal_category,
        case when p.internal_category_raw like '%|%' then null
             else nullif(btrim(split_part(p.internal_category_raw, ';', 1)), '') end),
      internal_item_type = coalesce(
        cw.internal_item_type,
        case when p.internal_category_raw like '%|%' then null
             else nullif(btrim(split_part(p.internal_category_raw, ';', 2)), '') end),
      updated_at = now()
  from product_info_master src
  left join category_crosswalk cw
         on cw.alias_source = 'WEBSITE_CATEGORY'
        and cw.active
        and cw.alias_value = src.internal_category_raw
  where src.id = p.id;

  update product_info_master p
  set internal_item_type = bundle_department_set_label(p.internal_category),
      updated_at = now()
  where p.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress')
    and (
      p.internal_item_type is null
      or p.internal_item_type in (
        'Sectionals', 'Sofas', 'Recliners', 'Chairs', 'Ottomans & Benches',
        'Love Seats', 'Chaises', 'Accent Chairs', 'Mattresses'
      )
    )
    and exists (
      select 1 from product_relations pr
      where pr.parent_product_id = p.id and pr.relation_type = 'COMPONENT'
    );

  return query
  select
    count(*) filter (where pim.internal_item_type is not null)::int,
    count(*) filter (where pim.internal_category is not null
                       and pim.internal_item_type is null)::int,
    count(*) filter (where pim.internal_category is null)::int
  from product_info_master pim;
end;
$$;

revoke all on function derive_product_taxonomy() from public, anon, authenticated;
grant execute on function derive_product_taxonomy() to service_role;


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
