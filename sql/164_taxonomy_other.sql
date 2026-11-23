-- =============================================================
-- 164_taxonomy_other.sql · A product with a category but no item type gets item type "Other"
--
-- ERP lines that carry only the department ("Bedroom", "Youth", ...) and are not recognised as a set had item type
-- NULL. They now get "Other" (Bedroom / Other), so every product with a category has an item type and the prompts,
-- field prompts and the review table can name that group. A prompt scoped to the category (or the catch-all) still
-- matches it exactly as before; only a product with no category at all keeps a null item type.
--
-- prompt_ref_taxonomy (the list of scopes the Prompt Assistant offers) is topped up from the products by
-- prompt_ref_taxonomy_sync(), called at the end of derive_product_taxonomy(): a new ERP category or item type becomes a
-- selectable scope on its own instead of waiting for a row to be added by hand.
-- =============================================================

create or replace function prompt_ref_taxonomy_sync() returns int
language plpgsql
as $$
declare
  v_n int := 0;
  v_c int;
begin
  -- a category level row for every category in use
  insert into prompt_ref_taxonomy (scope, level, category, item_type)
  select p.internal_category, 'Category', p.internal_category, null
  from product_info_master p
  where p.internal_category is not null
  group by p.internal_category
  on conflict (scope) do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;

  -- an item type level row for every (category, item type) in use
  insert into prompt_ref_taxonomy (scope, level, category, item_type)
  select p.internal_category || ' | ' || p.internal_item_type, 'Item Type', p.internal_category, p.internal_item_type
  from product_info_master p
  where p.internal_category is not null and p.internal_item_type is not null
  group by p.internal_category, p.internal_item_type
  on conflict (scope) do nothing;
  get diagnostics v_c = row_count; v_n := v_n + v_c;
  return v_n;
end;
$$;

revoke execute on function prompt_ref_taxonomy_sync() from public, anon, authenticated;
grant execute on function prompt_ref_taxonomy_sync() to service_role;


CREATE OR REPLACE FUNCTION public.apply_bundle_set_labels(p_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS integer
 LANGUAGE plpgsql
AS $function$
declare
  v_changed int;
begin
  with base as (
    select p.id,
           p.internal_category as dept,
           p.description,
           exists (select 1 from product_relations r
                    where r.parent_product_id = p.id and r.relation_type = 'COMPONENT') as has_comp,
           -- what derive_product_taxonomy()'s first pass gives this row
           coalesce(cw.internal_item_type,
                    case when p.internal_category_raw like '%|%' then null
                         else nullif(btrim(split_part(p.internal_category_raw, ';', 2)), '') end) as first_pass
      from product_info_master p
      left join category_crosswalk cw
             on cw.alias_source = 'WEBSITE_CATEGORY'
            and cw.active
            and cw.alias_value = p.internal_category_raw
     where p.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress', 'Occasional')
       and (p_ids is null or p.id = any (p_ids))
  ), decided as (
    select b.id,
           case
             when b.has_comp and b.dept = 'Seating' and bundle_is_sectional(b.description)
               then 'Sectional Set Packs'
             when b.has_comp and bundle_is_real_set(b.description)
                  and bundle_department_set_label(b.dept) is not null
               then bundle_department_set_label(b.dept)
             -- a website "...Set(s)" type with no components is a one-SKU pack: "<X> Set Packs"
             when not b.has_comp
                  and b.first_pass ~* '\mSets?$'
                  and (b.first_pass = 'Dining Sets'
                       or b.first_pass not in ('Bedroom Set', 'Living Room Set', 'Youth Bedroom Set',
                                               'Office Set', 'Mattress Set'))
                  and coalesce(b.description, '') ~* '\mset\M|\mpack\M|\d\s*-?\s*pc|piece'
                  and coalesce(b.description, '') !~ '^\s*\(\d+\)'
               then regexp_replace(b.first_pass, '\s*Sets?$', '', 'i') || ' Set Packs'
             when b.first_pass is not null
                  and b.first_pass not in ('Bedroom Set', 'Dining Sets', 'Living Room Set',
                                           'Youth Bedroom Set', 'Office Set', 'Mattress Set')
               then b.first_pass
             else 'Other'
           end as new_type
      from base b
  )
  update product_info_master p
     set internal_item_type = d.new_type,
         updated_at = now()
    from decided d
   where d.id = p.id
     and p.internal_item_type is distinct from d.new_type;
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$function$;


CREATE OR REPLACE FUNCTION public.derive_product_taxonomy()
 RETURNS TABLE(classified integer, room_level_only integer, unclassified integer)
 LANGUAGE plpgsql
AS $function$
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

  perform apply_bundle_set_labels(null);

  -- a category without an item type (a department the set rules do not cover, or no subcategory)
  update product_info_master
     set internal_item_type = 'Other', updated_at = now()
   where internal_category is not null and internal_item_type is null;

  perform prompt_ref_taxonomy_sync();

  return query
  select
    count(*) filter (where pim.internal_item_type is not null)::int,
    count(*) filter (where pim.internal_category is not null
                       and pim.internal_item_type is null)::int,
    count(*) filter (where pim.internal_category is null)::int
  from product_info_master pim;
end;
$function$;
