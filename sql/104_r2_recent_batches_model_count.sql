-- =============================================================
-- 104 · r2_recent_batches：型号数按拆开后的型号算
--
-- 文件名里用空格隔开多个型号（"6063-47RD 6063BRS.jpg"）时，算作每个型号各传了
-- 一份。model_count 改成数 model_numbers 展开后的不同型号，而不是整个名字。
-- =============================================================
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
         (select count(distinct m) from r2_media_files f2, unnest(coalesce(f2.model_numbers, array[f2.model_number])) m where f2.batch_id = b.id) as model_count,
         count(*) as file_count
  from r2_upload_batches b
  join r2_media_files f on f.batch_id = b.id
  group by b.id
  order by b.id desc
  limit greatest(least(p_limit, 100), 1)
$$;
