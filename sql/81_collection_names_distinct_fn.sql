-- =============================================================
-- 81_collection_names_distinct_fn.sql · Fix a silent 1000-row cap
--
-- allInternalCollectionNames() in listing-api fetched every internal
-- collection name via a plain PostgREST table query
-- (product_info_master?select=collection_name&collection_name=not.is.null)
-- to dedupe client-side, since PostgREST has no server-side DISTINCT on a
-- table endpoint. That query silently truncates to this project's default
-- db-max-rows (1000) - confirmed via Content-Range: 0-999/5173 on a real
-- request. With 5173 products, ~80% of collection names never made it into
-- the map, so a real collision (the AI handing back some OTHER collection's
-- actual internal name) went undetected whenever that name happened to
-- fall outside the first 1000 rows - exactly the check this feature exists
-- to enforce.
--
-- Fix: a small SQL function using a real DISTINCT, called once via the
-- existing rpc() helper instead of a capped table scan.
-- =============================================================

create or replace function collection_names_distinct()
returns setof text
language sql
stable
as $$
  select distinct collection_name
  from product_info_master
  where collection_name is not null and btrim(collection_name) <> '';
$$;

revoke all on function collection_names_distinct() from public, anon, authenticated;
grant execute on function collection_names_distinct() to service_role;

-- Same cap, same fix, for the other half of the uniqueness check
-- (allMarketplaceNames() in listing-api): collection_marketplace_names is
-- small today, but it is exactly the kind of table that grows past 1000
-- rows over ordinary use, and a plain table query would then start
-- silently dropping rows the same way product_info_master's did.
create or replace function collection_marketplace_names_all()
returns table(collection_name text, generated_name text, final_name text)
language sql
stable
as $$
  select collection_name, generated_name, final_name
  from collection_marketplace_names;
$$;

revoke all on function collection_marketplace_names_all() from public, anon, authenticated;
grant execute on function collection_marketplace_names_all() to service_role;
