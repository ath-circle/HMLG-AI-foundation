-- sql/124: the whole collection gets the same Style 1-3.
--
-- The AI picks Style per model, so models of one collection could come out with different styles (the New Arrival sheet's
-- Style#1-3 and the New Template's Style_1-3). The two AI exports now give every model of a collection the same styles:
-- each style the models listed is scored (first = 3 points, second = 2, third = 1), the best-scoring ones are kept, as many
-- as the most any model of the collection listed (at least 1, at most 3). A model the AI gave no style gets the collection's.
-- Models of one collection but of different template categories (a sofa and a table) are voted apart, since their style
-- choices are different lists; Bedroom and Youth count as one list. Models that are in no collection group are left as they are.
--
-- Both exports take p_same_style (default true); the Export tab's checkbox sends false to get the AI's own per-model styles.

create or replace function ci_collection_styles(p_batch_id uuid)
returns table (model_number text, styles jsonb)
language sql stable as $$
  with mem as (
    select i.model_number, c.id as gid,
           case when p.internal_category in ('Bedroom', 'Youth') then 'Bedroom/Youth' else coalesce(p.internal_category, '') end as bucket,
           case when jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes' -> 'style') = 'array'
                then i.ai_responses -> 'last_selection_parsed' -> 'attributes' -> 'style' else '[]'::jsonb end as st
    from batch_items i
    join batch_collections c on c.batch_id = i.batch_id and i.model_number = any (c.members)
    left join product_info_master p on p.model_number = i.model_number
    where i.batch_id = p_batch_id and i.workflow2_status = 'GENERATED'
      and jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes') = 'object'
  ), votes as (
    select gid, bucket, val, score, best,
           row_number() over (partition by gid, bucket order by score desc, best, val) as rk
    from (
      select m.gid, m.bucket, t.val, sum(4 - t.ord)::int as score, min(t.ord) as best
      from mem m cross join lateral jsonb_array_elements_text(m.st) with ordinality as t(val, ord)
      where btrim(t.val) <> '' and t.ord <= 3
      group by 1, 2, 3
    ) s
  ), width as (
    select gid, bucket, least(3, greatest(1, max(jsonb_array_length(st)))) as n from mem group by 1, 2
  ), picked as (
    select v.gid, v.bucket, jsonb_agg(v.val order by v.rk) as styles
    from votes v join width w on w.gid = v.gid and w.bucket = v.bucket
    where v.rk <= w.n
    group by 1, 2
  )
  select m.model_number, p.styles
  from mem m join picked p on p.gid = m.gid and p.bucket = m.bucket;
$$;

drop function if exists ci_export_generated(uuid);
drop function if exists ci_export_generated_template(uuid);

create or replace function ci_export_generated(p_batch_id uuid, p_same_style boolean default true)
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
  flagged    jsonb;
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
           case when p_same_style and cs.styles is not null
                and jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes') = 'object'
                then (i.ai_responses -> 'last_selection_parsed' -> 'attributes') || jsonb_build_object('style', cs.styles)
                else i.ai_responses -> 'last_selection_parsed' -> 'attributes' end as attrs
    from batch_items i
    left join ci_collection_styles(p_batch_id) cs on cs.model_number = i.model_number
    where i.batch_id = p_batch_id
      and i.workflow2_status = 'GENERATED'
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

  -- in the file, but the AI marked the content plan review_required: check these models
  select coalesce(jsonb_agg(jsonb_build_object(
           'model', i.model_number,
           'reason', i.ai_responses -> 'last_selection_parsed' -> 'review_flags' ->> 0
         ) order by i.input_position nulls last, i.model_number), '[]'::jsonb)
    into flagged
  from batch_items i
  where i.batch_id = p_batch_id and i.workflow2_status = 'GENERATED'
    and i.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required';

  return base || jsonb_build_object('batch_code', b.batch_code, 'skipped', skipped, 'flagged', flagged, 'collections_missing', missing);
end;
$$;

create or replace function ci_export_generated_template(p_batch_id uuid, p_same_style boolean default true)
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
           case when p_same_style and cs.styles is not null
                and jsonb_typeof(i.ai_responses -> 'last_selection_parsed' -> 'attributes') = 'object'
                then (i.ai_responses -> 'last_selection_parsed' -> 'attributes') || jsonb_build_object('style', cs.styles)
                else i.ai_responses -> 'last_selection_parsed' -> 'attributes' end as attrs,
           p.id as pid, p.internal_category, p.internal_item_type, p.description
    from batch_items i
    left join product_info_master p on p.model_number = i.model_number
    left join ci_collection_styles(p_batch_id) cs on cs.model_number = i.model_number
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

revoke all on function ci_collection_styles(uuid) from public, anon, authenticated;
revoke all on function ci_export_generated(uuid, boolean) from public, anon, authenticated;
revoke all on function ci_export_generated_template(uuid, boolean) from public, anon, authenticated;
grant execute on function ci_collection_styles(uuid) to service_role;
grant execute on function ci_export_generated(uuid, boolean) to service_role;
grant execute on function ci_export_generated_template(uuid, boolean) to service_role;
