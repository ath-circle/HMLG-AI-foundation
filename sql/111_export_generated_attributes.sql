-- =============================================================
-- 111_export_generated_attributes.sql · AI-picked website filter attributes, for export
--
-- The category-specific website-wholesale prompts (scripts/build_wholesale_attribute_prompts.py)
-- make Call 1 also return an `attributes` object: one list per New Template attribute, each value
-- one of the allowed options. Call 1's parsed response is kept in
-- batch_items.ai_responses -> 'last_selection_parsed', so the attributes are there:
--
--   { "attributes": { "style": ["Modern & Contemporary", "Transitional"], "color": ["Gray"],
--                     "upholstery_material": ["Chenille"], "other_features": [...] }, ... }
--
-- This file lets Export Generated Content use them:
--   * New Arrival sheet: each product carries `style` / `color` (columns L-N / O-Q), in the
--     same shape product_attributes.value_json has;
--   * New Template: ci_export_generated_template() returns the product rows the browser fills into
--     the template file the person chose (same shape as ci_export('NEW_TEMPLATE')).
--
-- Read-only. An attribute key that matches no attribute_options attribute is ignored. The attribute
-- export keeps a review_required item that has attributes (what the AI flagged is usually one claim, such
-- as a drawer count, not the attributes) and lists it in `flagged`; an item whose prompt returns no
-- attributes (a Mattress Set, or a batch from before the category prompts) is listed in `skipped`.
-- =============================================================

-- spelling-insensitive comparison (non-breaking space, case, spacing)
create or replace function ci_norm(p text)
returns text language sql immutable as $$
  select lower(btrim(regexp_replace(replace(coalesce(p, ''), chr(160), ' '), '\s+', ' ', 'g')));
$$;

-- "Bed Size" -> bed_size, the key the prompts use
create or replace function ci_attr_key(p_attribute text)
returns text language sql immutable as $$
  select btrim(regexp_replace(lower(coalesce(p_attribute, '')), '[^a-z0-9]+', '_', 'g'), '_');
$$;

-- The template category whose attribute set is exactly these keys (null when none or ambiguous)
create or replace function ci_attr_category(p_keys text[])
returns text language sql stable as $$
  select (array_agg(c.category))[1]
  from (
    select category, array_agg(distinct ci_attr_key(attribute) order by ci_attr_key(attribute)) as ks
    from attribute_options where active group by category
  ) c
  where c.ks = (select coalesce(array_agg(k order by k), '{}') from unnest(p_keys) k)
  having count(*) = 1;
$$;

-- one item's attributes as [{attr, slot, value}] (attr = the template's attribute name)
create or replace function ci_attr_values(p_attrs jsonb, p_category text)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('attr', o.attr, 'slot', s.slot, 'value', s.val) order by o.attr, s.i), '[]'::jsonb)
  from jsonb_each(coalesce(p_attrs, '{}'::jsonb)) as e(k, v)
  join lateral (
    select distinct attribute as attr from attribute_options
    where active and ci_attr_key(attribute) = e.k and (p_category is null or category = p_category)
    limit 1
  ) o on true
  cross join lateral (
    select t.val, t.i,
           case when jsonb_array_length(e.v) > 1 or o.attr in ('Style', 'Color')
                then case when o.attr = 'Other Features' then 'Other ' || t.i else o.attr || '_' || t.i end
                else o.attr end as slot
    from jsonb_array_elements_text(case when jsonb_typeof(e.v) = 'array' then e.v else '[]'::jsonb end) with ordinality as t(val, i)
    where btrim(t.val) <> ''
  ) s;
$$;

-- ---------- New Arrival: style / color on each exported product ----------
-- Replaces the sql/110 version with the same body plus `style` and `color`.
create or replace function ci_export_generated(p_batch_id uuid)
returns jsonb
language plpgsql stable as $$
declare
  b          batches%rowtype;
  models     text[];
  base       jsonb;
  gen        jsonb;
  skipped    jsonb;
  has_groups boolean;
  missing    jsonb := '[]'::jsonb;
begin
  select * into b from batches where id = p_batch_id;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;
  if not exists (select 1 from marketplaces m where m.id = b.marketplace_id and m.marketplace_code = 'website-wholesale') then
    raise exception 'batch % is not a Wholesale batch', b.batch_code;
  end if;

  with src as (
    select i.model_number, i.input_position,
           coalesce(i.ai_responses -> 'last_parsed' ->> 'product_description',
                    i.ai_responses -> 'last_parsed' ->> 'romance_copy') as descr,
           i.ai_responses -> 'last_parsed' -> 'feature_bullets' as bullets,
           i.ai_responses -> 'last_selection_parsed' -> 'attributes' as attrs
    from batch_items i
    where i.batch_id = p_batch_id
      and i.workflow2_status = 'GENERATED'
      and coalesce(i.ai_responses -> 'last_selection_parsed' ->> 'status', '') <> 'review_required'
  )
  select coalesce(array_agg(model_number order by input_position nulls last, model_number), '{}'),
         coalesce(jsonb_object_agg(model_number, jsonb_build_object(
           'descr', descr,
           'attrs', attrs,
           'bullets', case jsonb_typeof(bullets)
                        when 'array'  then bullets
                        when 'string' then (select coalesce(jsonb_agg(to_jsonb(btrim(l))), '[]'::jsonb)
                                            from unnest(string_to_array(bullets #>> '{}', E'\n')) l where btrim(l) <> '')
                        else '[]'::jsonb end)), '{}'::jsonb)
    into models, gen
  from src;

  base := ci_export('NEW_ARRIVAL', models, null);
  has_groups := exists (select 1 from batch_collections where batch_id = p_batch_id);

  base := jsonb_set(base, '{products}', coalesce((
    select jsonb_agg(
             p || jsonb_build_object('product_copy', g -> 'descr', 'selling_features', g -> 'bullets')
               || case when has_groups
                       then jsonb_build_object('collection_copy', (
                              select to_jsonb(c.collection_copy) from batch_collections c
                              where c.batch_id = p_batch_id and c.status = 'GENERATED'
                                and (p ->> 'model') = any (c.members)
                              limit 1))
                       else '{}'::jsonb end
               -- the AI's Style / Color replace the catalog's, but only when the AI gave attributes
               || case when jsonb_typeof(g -> 'attrs') = 'object'
                       then jsonb_build_object(
                              'style', (select coalesce(jsonb_agg(jsonb_build_object('slot', v ->> 'slot', 'value', v ->> 'value')), '[]'::jsonb)
                                         from jsonb_array_elements(ci_attr_values(g -> 'attrs', null)) v where v ->> 'attr' = 'Style'),
                              'color', (select coalesce(jsonb_agg(jsonb_build_object('slot', v ->> 'slot', 'value', v ->> 'value')), '[]'::jsonb)
                                         from jsonb_array_elements(ci_attr_values(g -> 'attrs', null)) v where v ->> 'attr' = 'Color'))
                       else '{}'::jsonb end
             order by o)
    from jsonb_array_elements(base -> 'products') with ordinality as t(p, o)
    cross join lateral (select gen -> (p ->> 'model') as g) x
  ), '[]'::jsonb));

  if has_groups then
    base := jsonb_set(base, '{blocks}', coalesce((
      select jsonb_agg(jsonb_build_object('name', coalesce(c.catalog_name, c.generated_name), 'models', u.ms) order by c.position)
      from batch_collections c
      cross join lateral (
        select to_jsonb(coalesce(array_agg(t.m order by t.o), '{}')) as ms
        from unnest(c.members) with ordinality as t(m, o) where t.m = any (models)
      ) u
      where c.batch_id = p_batch_id and jsonb_array_length(u.ms) > 0
    ), '[]'::jsonb));

    select coalesce(jsonb_agg(jsonb_build_object(
             'name', coalesce(c.catalog_name, c.generated_name), 'models', to_jsonb(c.members),
             'status', c.status, 'error', c.error) order by c.position), '[]'::jsonb)
      into missing
    from batch_collections c
    where c.batch_id = p_batch_id and c.status <> 'GENERATED'
      and exists (select 1 from unnest(c.members) m where m = any (models));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'model', i.model_number,
           'status', case when i.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required' then 'REVIEW_REQUIRED'
                          else i.workflow2_status end,
           'reason', i.ai_responses -> 'last_selection_parsed' -> 'review_flags' ->> 0
         ) order by i.input_position nulls last, i.model_number), '[]'::jsonb)
    into skipped
  from batch_items i
  where i.batch_id = p_batch_id
    and not (i.model_number = any (models));

  return base || jsonb_build_object('batch_code', b.batch_code, 'skipped', skipped, 'collections_missing', missing);
end;
$$;

-- ---------- New Template: the AI's attributes laid out like an imported template ----------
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
           p.id as pid, p.internal_category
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
           'values', (
             select coalesce(jsonb_agg(jsonb_build_object('attr', v ->> 'attr',
                      'slot', coalesce(sm.slot, v ->> 'slot'), 'value', v ->> 'value') order by v_ord), '[]'::jsonb)
             from jsonb_array_elements(ci_attr_values(c.attrs, c.category)) with ordinality as t(v, v_ord)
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

revoke all on function ci_norm(text)                       from public, anon, authenticated;
revoke all on function ci_attr_key(text)                   from public, anon, authenticated;
revoke all on function ci_attr_category(text[])            from public, anon, authenticated;
revoke all on function ci_attr_values(jsonb, text)         from public, anon, authenticated;
revoke all on function ci_export_generated(uuid)           from public, anon, authenticated;
revoke all on function ci_export_generated_template(uuid)  from public, anon, authenticated;
grant execute on function ci_norm(text)                       to service_role;
grant execute on function ci_attr_key(text)                   to service_role;
grant execute on function ci_attr_category(text[])            to service_role;
grant execute on function ci_attr_values(jsonb, text)         to service_role;
grant execute on function ci_export_generated(uuid)           to service_role;
grant execute on function ci_export_generated_template(uuid)  to service_role;
