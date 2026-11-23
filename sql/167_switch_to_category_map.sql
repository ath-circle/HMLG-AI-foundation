-- =============================================================
-- 167_switch_to_category_map.sql · The taxonomy is resolved from erp_category_map; the scope list is pim_taxonomy
--
-- erp_taxonomy_diff() was empty for all 5662 products (sql/166), so the rules reproduce today's taxonomy exactly. Now:
--   - derive_product_taxonomy() and apply_bundle_set_labels() set category / item type from erp_taxonomy_resolve()
--     (apply_bundle_set_labels keeps its name and arguments: erp_write_relations calls it for the sets it touches);
--   - prompt_ref_taxonomy is renamed pim_taxonomy (the list of valid PIM categories and item types, which prompts,
--     field prompts and the review table scope by), and its top-up function is pim_taxonomy_sync();
--   - category_crosswalk and bundle_is_real_set (only the old rules used them) are dropped.
-- =============================================================

alter table prompt_ref_taxonomy rename to pim_taxonomy;
comment on table pim_taxonomy is 'The valid PIM categories and item types (content). Topped up from the products by pim_taxonomy_sync(); prompts, field prompts and the review table scope by these.';

create or replace function pim_taxonomy_sync() returns int
language plpgsql
as $$
declare
  v_n int := 0;
  v_c int;
begin
  insert into pim_taxonomy (scope, level, category, item_type)
  select p.internal_category, 'Category', p.internal_category, null
  from product_info_master p
  where p.internal_category is not null
  group by p.internal_category
  on conflict (scope) do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  insert into pim_taxonomy (scope, level, category, item_type)
  select p.internal_category || ' | ' || p.internal_item_type, 'Item Type', p.internal_category, p.internal_item_type
  from product_info_master p
  where p.internal_category is not null and p.internal_item_type is not null
  group by p.internal_category, p.internal_item_type
  on conflict (scope) do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;
  return v_n;
end;
$$;
revoke execute on function pim_taxonomy_sync() from public, anon, authenticated;
grant execute on function pim_taxonomy_sync() to service_role;

CREATE OR REPLACE FUNCTION public.prompt_taxonomy_products()
 RETURNS TABLE(scope text, products bigint)
 LANGUAGE sql
 STABLE
AS $function$
  select t.scope,
         case t.level
           when 'All'       then (select count(*) from product_info_master)
           when 'Category'  then (select count(*) from product_info_master p where p.internal_category = t.category)
           when 'Item Type' then (select count(*) from product_info_master p where p.internal_category = t.category and p.internal_item_type = t.item_type)
           else 0 end
  from pim_taxonomy t;
$function$;


CREATE OR REPLACE FUNCTION public.listing_req_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not current_user_active() then
    raise exception 'NOT_SIGNED_IN' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'marketplaces', coalesce((
      select jsonb_agg(m.marketplace_name order by m.marketplace_name)
      from marketplaces m
      where m.active
    ), '[]'::jsonb),
    -- the REMOVE row is Prompt Manager's retire marker, not a category
    'taxonomies', coalesce((
      select jsonb_agg(jsonb_build_object('scope', t.scope, 'level', t.level, 'category', t.category, 'item_type', t.item_type)
                       order by t.scope)
      from pim_taxonomy t
      where t.scope not like 'REMOVE%'
    ), '[]'::jsonb),
    'facts', coalesce((
      select jsonb_agg(f.name order by f.name) from prompt_ref_fact_fields f
    ), '[]'::jsonb),
    'attributes', coalesce((
      select jsonb_agg(a.name order by a.name) from prompt_ref_attribute_fields a
    ), '[]'::jsonb)
  );
end;
$function$;


create or replace function apply_bundle_set_labels(p_ids uuid[] default null)
returns integer
language plpgsql
as $$
declare
  v_changed int;
begin
  update product_info_master p
     set internal_category = x.category, internal_item_type = x.item_type, updated_at = now()
    from erp_taxonomy_resolve(p_ids) x
   where x.id = p.id
     and (p.internal_category is distinct from x.category or p.internal_item_type is distinct from x.item_type);
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$$;

create or replace function derive_product_taxonomy()
returns table (classified integer, room_level_only integer, unclassified integer)
language plpgsql
as $$
begin
  perform apply_bundle_set_labels(null);
  perform pim_taxonomy_sync();

  return query
  select
    count(*) filter (where pim.internal_item_type is not null)::int,
    count(*) filter (where pim.internal_category is not null and pim.internal_item_type is null)::int,
    count(*) filter (where pim.internal_category is null)::int
  from product_info_master pim;
end;
$$;

drop function if exists prompt_ref_taxonomy_sync();
drop function if exists bundle_is_real_set(text);
drop table if exists category_crosswalk;
