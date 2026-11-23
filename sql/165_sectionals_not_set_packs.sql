-- =============================================================
-- 165_sectionals_not_set_packs.sql · A sectional with components is "Sectionals" again
--
-- sql/104-106 relabelled every sectional that has components (module lines) "Sectional Set Packs" so it would not
-- take a SET prompt. That is no longer needed to keep it out of the set prompts (the label "Sectionals" is not a
-- set label either), and it split one product type in two (Sectionals 107, Sectional Set Packs 120). The ERP gives
-- each sectional's modules as its components anyway, so its component facts (bundle_components) are unchanged.
-- The "...Set Packs" label stays for Dining / Occasional / Office one-SKU packs.
-- =============================================================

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
               then 'Sectionals'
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

delete from prompt_ref_taxonomy where scope = 'Seating | Sectional Set Packs';
