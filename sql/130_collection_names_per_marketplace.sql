-- =============================================================
-- 130_collection_names_per_marketplace.sql · the same marketplace name may repeat across marketplaces
--
-- Rule: a marketplace's collection name must not equal an INTERNAL collection name, and must be unique
-- WITHIN its marketplace. The same name on two different marketplaces is fine.
--
-- collection_marketplace_names_for(mp) returns the confirmed names of one marketplace (the old
-- collection_marketplace_names_all() returned every marketplace's, which made a repeat across
-- marketplaces look like a clash). collection_name_holders() gets an optional marketplace so its
-- "who holds it" answer only lists that marketplace.
-- =============================================================

create or replace function collection_marketplace_names_for(p_marketplace_id uuid)
returns table (collection_name text, final_name text)
language sql
stable
as $$
  select collection_name, final_name
  from collection_marketplace_names
  where final_name is not null and marketplace_id = p_marketplace_id;
$$;

drop function if exists collection_name_holders(text);

create or replace function collection_name_holders(p_name text, p_marketplace_id uuid default null)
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
        and (p_marketplace_id is null or c.marketplace_id = p_marketplace_id)
    ), '[]'::jsonb)
  )
$$;

revoke all on function collection_marketplace_names_for(uuid), collection_name_holders(text, uuid) from public, anon, authenticated;
grant execute on function collection_marketplace_names_for(uuid), collection_name_holders(text, uuid) to service_role;
