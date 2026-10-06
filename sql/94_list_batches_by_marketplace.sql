-- =============================================================
-- 94_list_batches_by_marketplace.sql · wf2_list_batches can scope to one marketplace
--
-- The Wholesale Generator page (web/wholesale-generator.html) is a separate
-- front end over the same listing-api, for the one marketplace
-- "website-wholesale". Its "Resume a batch" lookup and Payload Viewer picker
-- must only ever see that marketplace's batches, so the filter has to happen
-- here, before the limit — filtering the newest N batches in the browser would
-- come back empty as soon as other marketplaces had run N batches since.
--
-- Signature changes (new optional p_marketplace_code), so the old one is
-- dropped first: leaving both would make a call with only p_limit ambiguous.
-- A caller that passes only p_limit (the Listing Generator, until redeployed)
-- gets exactly what it got before.
-- =============================================================

drop function if exists wf2_list_batches(int);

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
