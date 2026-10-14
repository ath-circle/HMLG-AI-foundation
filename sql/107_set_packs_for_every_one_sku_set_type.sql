-- =============================================================
-- 107_set_packs_for_every_one_sku_set_type.sql
-- Naming rule, applied on every catalog / Bundle upload (derive_product_taxonomy, wf0_import_bundle):
--   "...Set" / "...Sets"      real set (has components)            -> SET prompt
--   "...Set Packs"            one SKU / one product, no components -> the "ALL" prompt
-- A website type ending in Set(s) with no components - Office Sets, Occasional Sets, the one-SKU
-- Dining Sets packs - now becomes "<X> Set Packs" by rule instead of a hand-picked name:
--   Office Sets -> Office Set Packs, Occasional Sets -> Occasional Set Packs, Dining Sets (pack) -> Dining Set Packs
-- (sql/104 + 106 hold the rest of the rule; this replaces apply_bundle_set_labels() only.)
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

revoke all on function apply_bundle_set_labels(uuid[]) from public, anon, authenticated;
grant execute on function apply_bundle_set_labels(uuid[]) to service_role;

-- re-derive so what is already in the table follows the rule
select derive_product_taxonomy();
