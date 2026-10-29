-- sql/118: Call 0 collection groups follow the model number's first four digits.
--
-- Before: a model with no Collection Name in the catalog was a group of its own, so one family
-- (WS-20261020073418-d2dx: 2510*, and 8548* before the catalog was filled in) was split into dozens
-- of one-model "collections", each named by the AI, and a family's loose models were left
-- outside the catalog-named collection they belong to.
--
-- Now a model's group is, in this order:
--   1. its own catalog Collection Name;
--   2. else the catalog name that the other models of the SAME batch with the same first four digits
--      have (the most common one): 2510WH-4 is "Olson", so 2510WHF-1* joins Olson;
--   3. else every model of the batch with that first four digits is one group (the AI names it):
--      8548GY-2ACCLA4* -> 8548, 23500N-68T -> 2350;
--   4. else (the model number does not start with four digits, e.g. MT-G10ET) a group of its own.
-- A group that gets its name from step 1 or 2 keeps it as catalog_name, so the AI is not asked.
--
-- Safe to call every round: a batch that already has groups is left alone, so deploying this while a
-- batch is running cannot add a second set of groups.

create or replace function wf2_prepare_collections(p_batch_id uuid)
returns int
language plpgsql as $$
declare n int;
begin
  if not exists (
    select 1 from batches b join marketplaces m on m.id = b.marketplace_id
    where b.id = p_batch_id and m.marketplace_code = 'website-wholesale'
  ) then
    return 0;
  end if;

  if exists (select 1 from batch_collections where batch_id = p_batch_id) then
    return 0;
  end if;

  insert into batch_collections (batch_id, position, group_key, catalog_name, members)
  select p_batch_id,
         row_number() over (order by g.first_pos nulls last, g.group_key),
         g.group_key, g.catalog_name, g.members
  from (
    select x.group_key,
           max(x.group_name)                                                       as catalog_name,
           array_agg(x.model_number order by x.input_position nulls last, x.model_number) as members,
           min(x.input_position)                                                   as first_pos
    from (
      select m.model_number, m.input_position, m.own_name, m.prefix,
             coalesce(m.own_name, pn.family_name)                                  as group_name,
             case when coalesce(m.own_name, pn.family_name) is not null then lower(coalesce(m.own_name, pn.family_name))
                  when m.prefix is not null then '#' || m.prefix
                  else '#' || m.model_number end                                   as group_key
      from (
        select bi.model_number, bi.input_position,
               nullif(btrim(p.collection_name), '')                                as own_name,
               substring(bi.model_number from '^[0-9]{4}')                         as prefix
        from batch_items bi
        join product_info_master p on p.model_number = bi.model_number
        where bi.batch_id = p_batch_id
      ) m
      left join lateral (                                                          -- the family's catalog name
        select f.own_name as family_name
        from (
          select nullif(btrim(p2.collection_name), '') as own_name, count(*) as n
          from batch_items bi2
          join product_info_master p2 on p2.model_number = bi2.model_number
          where bi2.batch_id = p_batch_id and m.prefix is not null
            and substring(bi2.model_number from '^[0-9]{4}') = m.prefix
            and nullif(btrim(p2.collection_name), '') is not null
          group by 1
        ) f
        order by f.n desc, f.own_name
        limit 1
      ) pn on m.own_name is null
    ) x
    group by x.group_key
  ) g
  on conflict (batch_id, group_key) do nothing;

  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function wf2_prepare_collections(uuid) from public, anon, authenticated;
grant execute on function wf2_prepare_collections(uuid) to service_role;
