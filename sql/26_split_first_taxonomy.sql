-- =============================================================
-- 26_split_first_taxonomy.sql · Split by default, translate only where needed
--
-- The vocabulary is now the website's own, taken by splitting
-- internal_category_raw on ';'. category_crosswalk stops being a complete
-- mapping and becomes an override table holding only the rows where the
-- split gives the wrong answer.
--
-- Three things the split cannot handle, and only these are overridden:
--   duplicates  the same product differing only by size - six mattress sizes
--               would otherwise each need their own prompt and mapping set
--   empty       room-level values with no item type at all (Bedroom, Youth)
--   joined      several categories piped into one string
--
-- Deliberately NOT collapsed, to stay close to the source: Counter & Bar
-- Height Chairs vs Stools, Recliners vs Lift Chairs. They read as near
-- duplicates but are different products, and the website has not made that
-- call - so neither does this.
-- =============================================================

alter table product_info_master
  add column if not exists internal_category  text,
  add column if not exists internal_item_type text;

comment on column product_info_master.internal_category is
  'Left half of internal_category_raw, or an override from category_crosswalk.';
comment on column product_info_master.internal_item_type is
  'Right half of internal_category_raw, or an override. NULL means the raw value was room-level and the product is unclassified.';

create index if not exists ix_pim_taxonomy
  on product_info_master (internal_category, internal_item_type);


-- -------------------------------------------------------------
-- category_crosswalk keeps its shape but changes meaning: a row is now an
-- exception rather than the rule. Clearing the old rows leaves only what
-- genuinely needs overriding.
--
-- internal_category_code is NOT NULL and no longer routes anything, so it is
-- filled with a readable derived value rather than being dropped here -
-- other tables still reference it and removing it is a separate step.
-- -------------------------------------------------------------
delete from category_crosswalk where alias_source = 'WEBSITE_CATEGORY';

insert into category_crosswalk
  (alias_source, alias_value, internal_category_code, internal_category, internal_item_type, notes, active)
values
  -- Six sizes of one product; a single prompt should cover them all.
  ('WEBSITE_CATEGORY', 'Mattress;Twin Mattresses',            'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Mattress;Twin XL Mattresses',         'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Mattress;Full Mattresses',            'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Mattress;Queen Mattresses',           'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Mattress;Eastern King Mattresses',    'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Mattress;California King Mattresses', 'MATTRESS_MATTRESSES', 'Mattress', 'Mattresses', 'Size variant of the same product', true),
  -- Bed sizes, same product type.
  ('WEBSITE_CATEGORY', 'Bedroom;Full Beds',                   'BEDROOM_BEDS',        'Bedroom',  'Beds',       'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Bedroom;Queen Beds',                  'BEDROOM_BEDS',        'Bedroom',  'Beds',       'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Bedroom;King Beds',                   'BEDROOM_BEDS',        'Bedroom',  'Beds',       'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Youth;Twin Beds',                     'YOUTH_BEDS',          'Youth',    'Beds',       'Size variant of the same product', true),
  ('WEBSITE_CATEGORY', 'Youth;Full Beds',                     'YOUTH_BEDS',          'Youth',    'Beds',       'Size variant of the same product', true)
on conflict (alias_source, alias_value) do update set
  internal_category_code = excluded.internal_category_code,
  internal_category      = excluded.internal_category,
  internal_item_type     = excluded.internal_item_type,
  notes                  = excluded.notes,
  active                 = true,
  updated_at             = now();


-- -------------------------------------------------------------
-- derive_product_taxonomy
-- Split first, override second. Re-run after any product import.
-- -------------------------------------------------------------
create or replace function derive_product_taxonomy()
returns table (classified int, room_level_only int, unclassified int)
language plpgsql
as $$
begin
  update product_info_master p
  set internal_category = coalesce(
        cw.internal_category,
        -- A joined value names several categories at once, so splitting it
        -- yields a fragment; leave it unclassified instead.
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
