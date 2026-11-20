-- =============================================================
-- 148_batch_creator.sql · who started a batch
--
-- batches.created_by (a uuid) has never been filled in: the generator pages send the signed-in person's display name, and until
-- now only Airtable's Generation Items kept it. batches.created_by_name keeps that name on the batch itself, so a page can
-- filter batches by "created by". listing-api's start action writes it for every new batch.
--
-- Backfill: batches whose items were mirrored (generation_items.created_by, sql/123) take the name from there. Older batches stay
-- blank (shown as "unknown"): nothing in Supabase says who started them.
-- wf2_list_batches now returns it as created_by.
-- =============================================================

alter table batches add column if not exists created_by_name text;

update batches b
   set created_by_name = x.name
  from (select i.batch_id, mode() within group (order by g.created_by) as name
        from generation_items g join batch_items i on i.id = g.batch_item_id
        where nullif(btrim(g.created_by), '') is not null
        group by i.batch_id) x
 where x.batch_id = b.id and b.created_by_name is null;

create or replace function wf2_list_batches(
  p_limit            int  default 20,
  p_marketplace_code text default null
) returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'batch_id', b.id, 'batch_code', b.batch_code,
    'created_at', b.created_at, 'status', b.status,
    'marketplace_code', b.marketplace_code,
    'created_by', nullif(btrim(coalesce(b.created_by_name, '')), ''),
    'item_count', (select count(*) from batch_items i where i.batch_id = b.id)
  ) order by b.created_at desc), '[]'::jsonb)
  from (
    select bt.*, m.marketplace_code
    from batches bt
    join marketplaces m on m.id = bt.marketplace_id
    where p_marketplace_code is null or m.marketplace_code = p_marketplace_code
    order by bt.created_at desc
    limit p_limit
  ) b;
$$;

revoke all on function wf2_list_batches(int, text) from public, anon, authenticated;
grant execute on function wf2_list_batches(int, text) to service_role;
