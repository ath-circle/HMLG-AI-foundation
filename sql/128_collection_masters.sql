-- =============================================================
-- 128_collection_masters.sql · the model master(s) of a collection, for the Collection Names table
--
-- collection_masters(names) -> collection_name, masters: the distinct first 4 digits of the model numbers
-- in that internal collection (up to 5), as the "internal model master" column of the results table shows.
-- =============================================================

create or replace function collection_masters(p_names text[])
returns table (collection_name text, masters text[])
language sql
stable
as $$
  select m.collection_name,
         (array_agg(distinct substring(m.model_number from '^[0-9]{4}')) filter (where m.model_number ~ '^[0-9]{4}'))[1:5]
  from product_info_master m
  where m.collection_name = any(p_names)
  group by m.collection_name
$$;

revoke all on function collection_masters(text[]) from public, anon, authenticated;
grant execute on function collection_masters(text[]) to service_role;
