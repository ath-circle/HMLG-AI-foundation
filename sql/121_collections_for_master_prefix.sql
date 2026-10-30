-- =============================================================
-- 121_collections_for_master_prefix.sql · Collection Names upload: the internal key may be the model master
--
-- The upload can now say its first column holds the model master (the first 4 digits of the model number)
-- instead of the internal collection name. wf_collections_for_prefixes() turns each 4-digit prefix into the
-- collection name the catalog carries for it: the collection of the most recently imported model that starts
-- with those digits (older prefixes that were shared by two collections resolve to the newer one).
-- A prefix the catalog does not have simply comes back without a row.
-- =============================================================

create or replace function wf_collections_for_prefixes(p_prefixes text[])
returns table (prefix text, collection_name text)
language sql
stable
as $$
  select distinct on (x.p) x.p, m.collection_name
  from unnest(p_prefixes) as x(p)
  join product_info_master m
    on m.model_number like x.p || '%'
   and m.collection_name is not null and btrim(m.collection_name) <> ''
  where x.p ~ '^[0-9]{4}$'
  order by x.p, m.created_at desc
$$;

revoke all on function wf_collections_for_prefixes(text[]) from public, anon, authenticated;
grant execute on function wf_collections_for_prefixes(text[]) to service_role;
