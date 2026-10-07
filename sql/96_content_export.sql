-- =============================================================
-- 96_content_export.sql · what the Content Import tab's Export reads
--
-- ci_export() returns, for a list of model numbers (pasted) or for the models of
-- one staged/applied import batch (in that file's own order), everything needed
-- to write a New Arrival sheet or fill a New Template:
--
--   NEW_ARRIVAL   per model: description, prices, setup size, collection name,
--                 collection copy (the newest one covering the model), product
--                 copy (long_description), selling features, style / color;
--                 plus the collection blocks. A batch keeps the file's blocks;
--                 a pasted list is grouped by collection_name.
--   NEW_TEMPLATE  per model: the template sheet (Casegood / Seating), the block
--                 category, and every filter_* value with the slot it came from;
--                 plus the options whose dropdown spelling differs from the plain
--                 one (the non-breaking space in "Eastern King").
--
-- Read-only. The browser lays it out into the template the person picked.
-- =============================================================

create or replace function ci_export(
  p_kind     text,
  p_models   text[] default null,
  p_batch_id uuid   default null
) returns jsonb
language plpgsql stable as $$
declare
  b        content_import_batches%rowtype;
  models   text[];
  blocks   jsonb := '[]'::jsonb;
  prods    jsonb;
begin
  if p_kind not in ('NEW_ARRIVAL', 'NEW_TEMPLATE') then raise exception 'unknown kind: %', p_kind; end if;

  if p_batch_id is not null then
    select * into b from content_import_batches where id = p_batch_id;
    if not found then raise exception 'batch not found: %', p_batch_id; end if;
    if b.kind <> p_kind then raise exception 'batch % is a %, not a %', p_batch_id, b.kind, p_kind; end if;

    if p_kind = 'NEW_ARRIVAL' then
      -- members in file order; a model listed in two blocks keeps its first place
      select coalesce(array_agg(m order by o), '{}') into models from (
        select mem.m, min(bl.bi * 100000 + mem.mi) as o
        from jsonb_array_elements(b.payload -> 'blocks') with ordinality as bl(blk, bi),
             jsonb_array_elements_text(bl.blk -> 'members') with ordinality as mem(m, mi)
        group by mem.m
      ) z;
      blocks := coalesce((
        select jsonb_agg(jsonb_build_object('name', bl.blk ->> 'collection_name', 'models', bl.blk -> 'members') order by bl.bi)
        from jsonb_array_elements(b.payload -> 'blocks') with ordinality as bl(blk, bi)), '[]'::jsonb);
    else
      select coalesce(array_agg(r.elem ->> 'model' order by r.ord), '{}') into models
      from jsonb_array_elements(b.payload -> 'rows') with ordinality as r(elem, ord);
    end if;
  else
    -- a pasted list: de-duplicated, order kept
    select coalesce(array_agg(m order by o), '{}') into models from (
      select t.m, min(t.o) as o from unnest(coalesce(p_models, '{}'::text[])) with ordinality as t(m, o)
      where btrim(t.m) <> '' group by t.m) z;
  end if;

  if p_kind = 'NEW_ARRIVAL' then
    select coalesce(jsonb_agg(jsonb_build_object(
        'model', t.m, 'found', p.id is not null,
        'description', p.description, 'unit_price', p.unit_price, 'promo_price', p.promo_price,
        'setup_size', p.setup_size_raw, 'collection_name', p.collection_name,
        'collection_copy', v.collection_marketing_copy, 'product_copy', p.long_description,
        'selling_features', to_jsonb(p.selling_features),
        'style', (select pa.value_json from product_attributes pa join canonical_fields cf on cf.id = pa.canonical_field_id
                   where pa.product_id = p.id and cf.field_code = 'filter_style'),
        'color', (select pa.value_json from product_attributes pa join canonical_fields cf on cf.id = pa.canonical_field_id
                   where pa.product_id = p.id and cf.field_code = 'filter_color')
      ) order by t.o), '[]'::jsonb) into prods
    from unnest(models) with ordinality as t(m, o)
    left join product_info_master p on p.model_number = t.m
    left join v_product_for_ai v on v.id = p.id;

    if p_batch_id is null then
      blocks := coalesce((
        select jsonb_agg(jsonb_build_object('name', g.name, 'models', to_jsonb(g.ms)) order by g.first_o)
        from (
          select p.collection_name as name, array_agg(t.m order by t.o) as ms, min(t.o) as first_o
          from unnest(models) with ordinality as t(m, o)
          left join product_info_master p on p.model_number = t.m
          group by coalesce(p.collection_name, '#' || t.m), p.collection_name
        ) g), '[]'::jsonb);
    end if;

    return jsonb_build_object('kind', p_kind, 'products', prods, 'blocks', blocks);
  end if;

  with prow as (
    select r.elem ->> 'model' as model, r.elem ->> 'sheet' as sheet, r.elem ->> 'category' as category
    from jsonb_array_elements(coalesce(b.payload -> 'rows', '[]'::jsonb)) as r(elem)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'model', t.m, 'found', p.id is not null,
      'sheet', coalesce(pr.sheet, case when p.internal_category = 'Seating' then 'Seating' else 'Casegood' end),
      'category', coalesce(pr.category, case when p.internal_category in ('Bedroom', 'Youth') then 'Bedroom/Youth' else p.internal_category end),
      'values', coalesce((
        select jsonb_agg(jsonb_build_object('attr', replace(cf.display_name, 'Filter · ', ''), 'slot', e.x ->> 'slot', 'value', e.x ->> 'value')
                         order by cf.field_code, e.ord)
        from product_attributes pa
        join canonical_fields cf on cf.id = pa.canonical_field_id and cf.field_code like 'filter\_%',
             jsonb_array_elements(pa.value_json) with ordinality as e(x, ord)
        where pa.product_id = p.id), '[]'::jsonb)
    ) order by t.o), '[]'::jsonb) into prods
  from unnest(models) with ordinality as t(m, o)
  left join product_info_master p on p.model_number = t.m
  left join prow pr on pr.model = t.m;

  return jsonb_build_object(
    'kind', p_kind, 'products', prods,
    'exports', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'attribute', attribute, 'value', value, 'export_value', export_value))
                           from attribute_options where export_value is not null), '[]'::jsonb));
end;
$$;

revoke all on function ci_export(text, text[], uuid) from public, anon, authenticated;
grant execute on function ci_export(text, text[], uuid) to service_role;
