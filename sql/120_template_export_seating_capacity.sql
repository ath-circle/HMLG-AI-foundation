-- sql/120: New Template export -- Dining seating capacity from the description, and the item type.
--
--  * Seating Capacity (Dining) is the number in the description minus one: "5pc Set (TB+4S)" -> 4,
--    "7pc Set (TB+6S)" -> 6, "9pc Set (TB+2A+6S)" -> 8 (the table is one of the pieces). The rule is the
--    template's own note on that column. It replaces whatever the AI picked, and only applies when the
--    result is one of the allowed options.
--  * Each product carries its `item_type`, so the page can check the template's required columns that
--    apply to certain item types only ("Bed Type_1 【for item_type=Beds, Bedroom Set】").
--
-- Same function as sql/111's ci_export_generated_template plus those two changes.

create or replace function ci_seating_capacity_from_description(p_attrs jsonb, p_category text, p_description text)
returns jsonb language sql stable as $$
  select case
    when p_category = 'Dining'
         and p_description ~ '^\s*[0-9]+\s*pc'
         and exists (select 1 from attribute_options o
                     where o.active and o.category = 'Dining' and o.attribute = 'Seating Capacity'
                       and o.value = (substring(p_description from '^\s*([0-9]+)')::int - 1)::text)
    then coalesce(p_attrs, '{}'::jsonb)
         || jsonb_build_object('seating_capacity', jsonb_build_array((substring(p_description from '^\s*([0-9]+)')::int - 1)::text))
    else p_attrs
  end;
$$;

create or replace function ci_export_generated_template(p_batch_id uuid)
returns jsonb
language plpgsql stable as $$
declare
  b        batches%rowtype;
  prods    jsonb;
  skipped  jsonb;
  flagged  jsonb;
begin
  select * into b from batches where id = p_batch_id;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;
  if not exists (select 1 from marketplaces m where m.id = b.marketplace_id and m.marketplace_code = 'website-wholesale') then
    raise exception 'batch % is not a Wholesale batch', b.batch_code;
  end if;

  with slotmap as materialized (   -- materialized: referenced inside a per-value subquery, it would otherwise be rebuilt for every value
    -- which template column an Other Features value went to when a person filled the earlier files (the
    -- Seating sheet has a column per feature: Swivel, Pull-out Bed, Arm Style...), most common column first
    select distinct on (cat, attr, val) cat, attr, val, slot
    from (
      select r ->> 'category' as cat, v ->> 'attr' as attr, ci_norm(v ->> 'value') as val, v ->> 'slot' as slot, count(*) as n
      from content_import_batches cib,
           jsonb_array_elements(cib.payload -> 'rows') r,
           jsonb_array_elements(r -> 'values') v
      where cib.kind = 'NEW_TEMPLATE' and cib.status = 'APPLIED' and v ->> 'attr' = 'Other Features'
      group by 1, 2, 3, 4
    ) q
    order by cat, attr, val, n desc
  ), it as (
    select i.model_number, i.input_position,
           i.ai_responses -> 'last_selection_parsed' -> 'attributes' as attrs,
           p.id as pid, p.internal_category, p.internal_item_type, p.description
    from batch_items i
    left join product_info_master p on p.model_number = i.model_number
    where i.batch_id = p_batch_id
      and i.workflow2_status = 'GENERATED'
      and jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes') = 'object'
  ), cat as materialized (   -- materialized: ci_attr_category is slow and would otherwise run again for every row it is joined with
    select it.*,
           coalesce(ci_attr_category((select array_agg(k) from jsonb_object_keys(it.attrs) k)),
                    case when it.internal_category in ('Bedroom', 'Youth') then 'Bedroom/Youth' else it.internal_category end) as category
    from it
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'model', c.model_number, 'found', c.pid is not null,
           'sheet', case when c.internal_category = 'Seating' then 'Seating' else 'Casegood' end,
           'category', c.category,
           'item_type', c.internal_item_type,
           'values', (
             select coalesce(jsonb_agg(jsonb_build_object('attr', v ->> 'attr',
                      'slot', coalesce(sm.slot, v ->> 'slot'), 'value', v ->> 'value') order by v_ord), '[]'::jsonb)
             from jsonb_array_elements(ci_attr_values(ci_seating_capacity_from_description(c.attrs, c.category, c.description), c.category)) with ordinality as t(v, v_ord)
             left join slotmap sm on sm.cat = c.category and sm.attr = 'Other Features' and sm.attr = v ->> 'attr' and sm.val = ci_norm(v ->> 'value')
           )) order by c.input_position nulls last, c.model_number), '[]'::jsonb)
    into prods
  from cat c;

  select coalesce(jsonb_agg(jsonb_build_object(
           'model', i.model_number,
           'status', case when coalesce(i.workflow2_status, '') = 'GENERATED' then 'NO_ATTRIBUTES' else i.workflow2_status end,
           'reason', i.ai_responses -> 'last_selection_parsed' -> 'review_flags' ->> 0
         ) order by i.input_position nulls last, i.model_number), '[]'::jsonb)
    into skipped
  from batch_items i
  where i.batch_id = p_batch_id
    and not (coalesce(i.workflow2_status, '') = 'GENERATED'
             and coalesce(jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes'), '') = 'object');

  -- in the file, but the AI flagged the content plan (facts that disagree): check these values
  select coalesce(jsonb_agg(jsonb_build_object(
           'model', i.model_number,
           'reason', i.ai_responses -> 'last_selection_parsed' -> 'review_flags' ->> 0
         ) order by i.input_position nulls last, i.model_number), '[]'::jsonb)
    into flagged
  from batch_items i
  where i.batch_id = p_batch_id and i.workflow2_status = 'GENERATED'
    and i.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required'
    and jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes') = 'object';

  return jsonb_build_object(
    'kind', 'NEW_TEMPLATE', 'batch_code', b.batch_code, 'products', prods, 'skipped', skipped, 'flagged', flagged,
    'exports', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'attribute', attribute, 'value', value, 'export_value', export_value))
                           from attribute_options where export_value is not null), '[]'::jsonb));
end;
$$;

revoke all on function ci_seating_capacity_from_description(jsonb, text, text) from public, anon, authenticated;
revoke all on function ci_export_generated_template(uuid) from public, anon, authenticated;
grant execute on function ci_seating_capacity_from_description(jsonb, text, text) to service_role;
grant execute on function ci_export_generated_template(uuid) to service_role;
