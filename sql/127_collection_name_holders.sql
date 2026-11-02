-- =============================================================
-- 127_collection_name_holders.sql · who already holds a collection name
--
-- A collection name must be unique across every marketplace and must not equal any internal collection name.
-- When a candidate clashes, the message should say WHERE: collection_name_holders(name) returns, as jsonb,
--   internal    - the internal collection(s) with that exact name, with their model masters
--   marketplace - the confirmed marketplace names equal to it: marketplace, collection, model masters
-- "Model master" = the first 4 digits of the model numbers in that collection (up to 5 are listed).
-- =============================================================

create or replace function collection_name_holders(p_name text)
returns jsonb
language sql
stable
as $$
  with masters as (
    select collection_name, array_agg(distinct substring(model_number from '^[0-9]{4}')) filter (where model_number ~ '^[0-9]{4}') m
    from product_info_master
    where collection_name is not null
    group by 1
  )
  select jsonb_build_object(
    'internal', coalesce((
      select jsonb_agg(jsonb_build_object('collection', x.collection_name, 'masters', to_jsonb(coalesce(x.m[1:5], '{}'::text[]))))
      from masters x where lower(btrim(x.collection_name)) = lower(btrim(p_name))
    ), '[]'::jsonb),
    'marketplace', coalesce((
      select jsonb_agg(jsonb_build_object('marketplace', mk.marketplace_name, 'collection', c.collection_name,
                                          'masters', to_jsonb(coalesce(ms.m[1:5], '{}'::text[]))))
      from collection_marketplace_names c
      join marketplaces mk on mk.id = c.marketplace_id
      left join masters ms on ms.collection_name = c.collection_name
      where lower(btrim(coalesce(c.final_name, ''))) = lower(btrim(p_name))
    ), '[]'::jsonb)
  )
$$;

revoke all on function collection_name_holders(text) from public, anon, authenticated;
grant execute on function collection_name_holders(text) to service_role;
