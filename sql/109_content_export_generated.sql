-- =============================================================
-- 109_content_export_generated.sql · Export Generated Content
--
-- The Export Generated Content tab can lay out what the AI wrote for a
-- Wholesale (website-wholesale) batch as a New Arrival sheet, so a person can
-- check and edit the wording and bring it back through Content Import:
--
--   product_description -> column J (Product Marketing Copy)
--   feature_bullets     -> column K (Selling Features & Benefits, one per line)
--   everything else (description, prices, collection name and copy, style /
--   color) comes from the catalog exactly as the ordinary New Arrival export.
--
-- Only copy that can be used is exported. An item the AI marked
-- review_required (Call 1: facts disagree, nothing to write) is stored as
-- GENERATED too, but its "copy" is placeholder text ("Should not generate: ..."),
-- so it is left out and listed with its review flag instead. Items that
-- failed or were never generated are listed the same way.
--
-- Read-only. Nothing here writes to products or batches.
-- =============================================================

-- the Wholesale batches the tab offers, newest first
create or replace function ci_generated_batches()
returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(z.x order by z.created_at desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
             'id', b.id, 'batch_code', b.batch_code, 'created_at', b.created_at, 'items', b.item_count,
             'usable', count(*) filter (where i.workflow2_status = 'GENERATED'
                                          and coalesce(i.ai_responses -> 'last_selection_parsed' ->> 'status', '') <> 'review_required'),
             'review', count(*) filter (where i.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required')
           ) as x, b.created_at
    from batches b
    join marketplaces m on m.id = b.marketplace_id and m.marketplace_code = 'website-wholesale'
    left join batch_items i on i.batch_id = b.id
    group by b.id
    order by b.created_at desc
    limit 40
  ) z;
$$;

create or replace function ci_export_generated(p_batch_id uuid)
returns jsonb
language plpgsql stable as $$
declare
  b        batches%rowtype;
  models   text[];
  base     jsonb;
  gen      jsonb;
  skipped  jsonb;
begin
  select * into b from batches where id = p_batch_id;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;
  if not exists (select 1 from marketplaces m where m.id = b.marketplace_id and m.marketplace_code = 'website-wholesale') then
    raise exception 'batch % is not a Wholesale batch', b.batch_code;
  end if;

  -- usable copy per model, in the order the models were entered
  with src as (
    select i.model_number, i.input_position,
           coalesce(i.ai_responses -> 'last_parsed' ->> 'product_description',
                    i.ai_responses -> 'last_parsed' ->> 'romance_copy') as descr,
           i.ai_responses -> 'last_parsed' -> 'feature_bullets' as bullets
    from batch_items i
    where i.batch_id = p_batch_id
      and i.workflow2_status = 'GENERATED'
      and coalesce(i.ai_responses -> 'last_selection_parsed' ->> 'status', '') <> 'review_required'
  )
  select coalesce(array_agg(model_number order by input_position nulls last, model_number), '{}'),
         coalesce(jsonb_object_agg(model_number, jsonb_build_object(
           'descr', descr,
           'bullets', case jsonb_typeof(bullets)
                        when 'array'  then bullets
                        when 'string' then (select coalesce(jsonb_agg(to_jsonb(btrim(l))), '[]'::jsonb)
                                            from unnest(string_to_array(bullets #>> '{}', E'\n')) l where btrim(l) <> '')
                        else '[]'::jsonb end)), '{}'::jsonb)
    into models, gen
  from src;

  -- the rest of the sheet is the catalog's, same as the ordinary export
  base := ci_export('NEW_ARRIVAL', models, null);

  base := jsonb_set(base, '{products}', coalesce((
    select jsonb_agg(
             p || jsonb_build_object('product_copy', g -> 'descr', 'selling_features', g -> 'bullets')
             order by o)
    from jsonb_array_elements(base -> 'products') with ordinality as t(p, o)
    cross join lateral (select gen -> (p ->> 'model') as g) x
  ), '[]'::jsonb));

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

  return base || jsonb_build_object('batch_code', b.batch_code, 'skipped', skipped);
end;
$$;

revoke all on function ci_generated_batches() from public, anon, authenticated;
revoke all on function ci_export_generated(uuid) from public, anon, authenticated;
grant execute on function ci_generated_batches() to service_role;
grant execute on function ci_export_generated(uuid) to service_role;
