-- =============================================================
-- 106_sectional_set_packs.sql
-- Naming rule: a type that ends in "Set"/"Sets" is a real set and uses the SET prompt;
-- a type ending in "Set Packs" is not (one product / one SKU) and follows the "ALL" prompt.
-- "Sectional Set" (381 sectionals, sql/104) becomes "Sectional Set Packs", like "Dining Set Packs".
-- =============================================================

create or replace function apply_bundle_set_labels(p_ids uuid[] default null)
returns int
language plpgsql
as $$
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
     where p.internal_category in ('Bedroom', 'Dining', 'Seating', 'Youth', 'Office', 'Mattress')
       and (p_ids is null or p.id = any (p_ids))
  ), decided as (
    select b.id,
           case
             when b.has_comp and b.dept = 'Seating' and bundle_is_sectional(b.description)
               then 'Sectional Set Packs'
             when b.has_comp and bundle_is_real_set(b.description)
               then bundle_department_set_label(b.dept)
             when not b.has_comp and b.first_pass = 'Dining Sets'
                  and coalesce(b.description, '') ~* '\mset\M|\mpack\M|\d\s*-?\s*pc|piece'
                  and coalesce(b.description, '') !~ '^\s*\(\d+\)'
               then 'Dining Set Packs'
             when b.first_pass is not null
                  and b.first_pass not in ('Bedroom Set', 'Dining Sets', 'Living Room Set',
                                           'Youth Bedroom Set', 'Office Set', 'Mattress Set')
               then b.first_pass
             else null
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
$$;

grant execute on function apply_bundle_set_labels(uuid[]) to service_role;
revoke all on function apply_bundle_set_labels(uuid[]) from public, anon, authenticated;

update product_info_master set internal_item_type = 'Sectional Set Packs', updated_at = now() where internal_item_type = 'Sectional Set';
