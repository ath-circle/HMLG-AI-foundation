-- sql/119: the AI-copy export keeps a model whose content plan is review_required.
--
-- review_required is the AI's own flag; nothing in the pipeline stops on it and Call 2 still wrote the
-- copy. Leaving those models out dropped MT-G10ET (a Twin XL mattress the AI misread as the split
-- Eastern King) from WS-20261020073418-d2dx's file. They are now in the file, and listed in `flagged`
-- so the page tells the person which ones to check (the attributes export already worked this way).
-- A model with no copy at all is still left out and reported in `skipped`.
--
-- Same function as sql/111's ci_export_generated, minus the review_required filter, plus `flagged`.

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
           i.ai_responses -> 'last_selection_parsed' -> 'attributes' as attrs
    from batch_items i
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

revoke all on function ci_export_generated(uuid) from public, anon, authenticated;
grant execute on function ci_export_generated(uuid) to service_role;
