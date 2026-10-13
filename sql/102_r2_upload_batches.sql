-- =============================================================
-- 102 · r2_upload_batches：每次文件夹上传算一个 batch
--
-- r2-upload 页面的「导出链接」tab 要能按 batch 导出：最近 10 个 batch，
-- 每个有编号、平台、上传时间、上传人、型号数量。
--   - 点上传时函数先建一个 batch（编号 = id），之后这次上传写进
--     r2_media_files 的每一行都带 batch_id；失败重试沿用同一个 batch。
--   - 同一个 r2_key 再传一次会覆盖旧文件，batch_id 也跟着改成新的那次。
--   - uploaded_by_email 直接存邮箱：列表要显示「谁上传的」，不想每次去查 auth。
-- 只有 edge function（service_role）读写。
-- =============================================================

create table if not exists r2_upload_batches (
  id                 bigint generated always as identity primary key,
  marketplace        text        not null,
  uploaded_by        uuid,
  uploaded_by_email  text,
  created_at         timestamptz not null default now()
);

alter table r2_media_files
  add column if not exists batch_id bigint references r2_upload_batches(id) on delete set null;
create index if not exists ix_r2mf_batch on r2_media_files (batch_id);
create index if not exists ix_r2mb_created on r2_upload_batches (created_at desc);

alter table r2_upload_batches enable row level security;
revoke all on r2_upload_batches from public, anon, authenticated;
grant all on r2_upload_batches to service_role;

-- 最近的 batch + 每个 batch 的型号数、文件数。一个文件都没记录成功的 batch（中途放弃）不列。
create or replace function r2_recent_batches(p_limit integer default 10)
returns table (
  id bigint, marketplace text, created_at timestamptz, uploaded_by_email text,
  model_count bigint, file_count bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select b.id, b.marketplace, b.created_at, b.uploaded_by_email,
         count(distinct f.model_number) as model_count,
         count(*) as file_count
  from r2_upload_batches b
  join r2_media_files f on f.batch_id = b.id
  group by b.id
  order by b.id desc
  limit greatest(least(p_limit, 100), 1)
$$;

revoke all on function r2_recent_batches(integer) from public, anon, authenticated;
grant execute on function r2_recent_batches(integer) to service_role;

comment on table r2_upload_batches is
  'r2-upload 的一次文件夹上传。id 就是页面上显示的 batch number；r2_media_files.batch_id 指向它。';
