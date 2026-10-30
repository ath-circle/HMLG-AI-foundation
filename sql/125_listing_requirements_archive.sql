-- sql/125: Listing Requirements - archive instead of delete.
--
-- A sheet is archived (archived_at set) instead of deleted; a daily job deletes sheets that have been archived
-- for more than 30 days. Until then the owner (or an admin) can restore it by clearing archived_at.
--
-- The browser can no longer DELETE rows at all (the grant is revoked); only listing_req_purge_archived() does,
-- and it only touches rows archived more than 30 days ago.

alter table listing_requirements add column if not exists archived_at timestamptz;

create index if not exists ix_listing_requirements_archived on listing_requirements (archived_at)
  where archived_at is not null;

drop policy if exists listing_requirements_delete on listing_requirements;
revoke delete on listing_requirements from authenticated;

create or replace function listing_req_purge_archived(p_days int default 30)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  delete from listing_requirements
  where archived_at is not null and archived_at < now() - make_interval(days => p_days);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function listing_req_purge_archived(int) from public, anon, authenticated;
grant execute on function listing_req_purge_archived(int) to service_role;

-- Daily at 03:30. Same pattern as sql/99: drop the old job first so re-running this file does not make two.
do $$
begin
  perform cron.unschedule('listing-requirements-purge-archived')
  where exists (select 1 from cron.job where jobname = 'listing-requirements-purge-archived');
end $$;

select cron.schedule(
  'listing-requirements-purge-archived',
  '30 3 * * *',
  $$select listing_req_purge_archived()$$
);
