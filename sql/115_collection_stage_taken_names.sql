-- sql/115: every collection name a Call 0 (Wholesale collection stage) name must not repeat.
--
-- Read-only. The names already in use anywhere:
--   * the catalog's collection names (product_info_master)
--   * every confirmed marketplace collection name (collection_marketplace_names.final_name), the
--     same names the Collection Names tool of listing generation avoids
--   * the collection names already saved from imported New Arrival files (collection_copy)
--   * names the AI chose for a collection with no catalog name in any batch, so two batches
--     do not hand out the same invented name
-- A DB function, not a table read: PostgREST stops at 1000 rows (see sql/81).

create or replace function collection_stage_taken_names()
returns setof text
language sql stable as $$
  select distinct btrim(n) from (
    select collection_name as n from product_info_master
    union all select final_name from collection_marketplace_names
    union all select collection_name from collection_copy
    union all select generated_name from batch_collections where coalesce(catalog_name, '') = ''
  ) t
  where n is not null and btrim(n) <> '';
$$;

revoke all on function collection_stage_taken_names() from public, anon, authenticated;
grant execute on function collection_stage_taken_names() to service_role;
