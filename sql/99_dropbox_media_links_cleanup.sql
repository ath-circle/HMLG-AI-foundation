-- =============================================================
-- 99 · dropbox_media_links 每周清理：删掉最近一次导出已超过 30 天的行
--
-- 这张表只是导出时的临时存储，链接导出后已经另有备份，所以不用一直留着。
-- 每周日 03:00 UTC 跑一次，删除 coalesce(last_run, updated_at) 早于 30 天前的行。
-- 用 last_run（最近一次导出时间）判断，所以重新导出过的 SKU 会重新计时；
-- 没有 last_run 的旧行（sql/98 之前迁过来的）退回用 updated_at。
--
-- 需要 pg_cron 扩展（Supabase：Database → Extensions → pg_cron，或下面这行）。
-- 想改保留天数，改 dml_cleanup() 里的 interval；想停掉：
--   select cron.unschedule('dropbox-media-links-cleanup');
-- =============================================================

create extension if not exists pg_cron;

create or replace function dml_cleanup(p_keep interval default interval '30 days')
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  delete from dropbox_media_links
  where coalesce(last_run, updated_at) < now() - p_keep;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function dml_cleanup(interval) from public, anon, authenticated;
grant execute on function dml_cleanup(interval) to service_role;

-- 重复运行本文件时先去掉旧任务，避免出现两个同名任务。
do $$
begin
  perform cron.unschedule('dropbox-media-links-cleanup')
  where exists (select 1 from cron.job where jobname = 'dropbox-media-links-cleanup');
end $$;

select cron.schedule(
  'dropbox-media-links-cleanup',
  '0 3 * * 0',
  $$select dml_cleanup()$$
);
