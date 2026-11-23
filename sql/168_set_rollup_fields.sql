-- =============================================================
-- 168_set_rollup_fields.sql · Which of a set's empty fields are filled from its components
--
-- set_rollup_fields lists the product columns a set (a product with COMPONENT relations) takes from its components when
-- its own value is empty and all components that have a value agree on one value (the rule is code, the list is data).
-- set_rollup_apply(parent ids) does it; wf0_refresh_bundle_components, which runs whenever a set's components or a
-- component's facts change, calls it. This replaces the two fields (fabric_type, fabric_content) that function
-- used to roll up on its own. A value the ERP gives the set itself is never replaced; piece-specific data
-- (features, size, weight) is not rolled up: it stays one entry per piece in bundle_components.
-- =============================================================

create table set_rollup_fields (
  field   text primary key,
  active  boolean not null default true,
  note    text
);
alter table set_rollup_fields enable row level security;
revoke all on set_rollup_fields from public, anon, authenticated;
grant all on set_rollup_fields to service_role;

insert into set_rollup_fields (field, note) values
  ('fabric_type',          'was rolled up before this table'),
  ('fabric_content',       'was rolled up before this table'),
  ('fabric_color',         null),
  ('fabric_cleaning_code', null),
  ('country_of_origin',    null),
  ('collection_name',      null),
  ('long_description',     'components of one collection share the collection text');

create or replace function set_rollup_apply(p_parent_ids uuid[] default null) returns int
language plpgsql
as $$
declare
  v_f       text;
  v_n       int;
  v_total   int := 0;
begin
  for v_f in select field from set_rollup_fields where active order by field loop
    -- only a text column of product_info_master can be rolled up
    if not exists (select 1 from information_schema.columns
                    where table_schema = 'public' and table_name = 'product_info_master' and column_name = v_f and data_type = 'text') then
      raise exception 'set_rollup_fields: "%" is not a text column of product_info_master', v_f;
    end if;
    execute format($q$
      update product_info_master m
         set %1$I = a.v, updated_at = now()
        from (select r.parent_product_id as id,
                     case when count(distinct c.%1$I) filter (where c.%1$I is not null) = 1
                          then max(c.%1$I) filter (where c.%1$I is not null) end as v
                from product_relations r
                join product_info_master c on c.id = r.child_product_id
               where r.relation_type = 'COMPONENT'
                 and ($1 is null or r.parent_product_id = any ($1))
               group by r.parent_product_id) a
       where a.id = m.id and m.%1$I is null and a.v is not null
    $q$, v_f) using p_parent_ids;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end loop;
  return v_total;
end;
$$;

revoke execute on function set_rollup_apply(uuid[]) from public, anon, authenticated;
grant execute on function set_rollup_apply(uuid[]) to service_role;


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
  ),
  feat as (
    select parent_product_id, array_agg(distinct f order by f) as union_features
    from children, unnest(features) as f
    group by parent_product_id
  )
  update product_info_master m
  set bundle_components = a.components_json,
      features = case when coalesce(array_length(m.features, 1), 0) = 0
                       then coalesce(ft.union_features, '{}'::text[])
                       else m.features end,
      updated_at = now()
  from agg a
  left join feat ft on ft.parent_product_id = a.parent_product_id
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
