-- =============================================================
-- 100 · r2_media_files：直接上传到 Cloudflare R2 的照片记录
--
-- r2-upload edge function 检查文件路径（必须能对上 product_info_master 里已有的
-- model_number）后发 R2 预签名上传地址，浏览器直传；传完调 "done" 动作，
-- 函数向 R2 确认文件真的在、大小一致，再把这一行写进来。
-- 一个 r2_key（桶里的完整路径）一行，重复上传同一路径整行覆盖（对应 R2 里覆盖同名文件）。
--
-- 只有 edge function（service_role）读写，跟 dropbox_media_links 一样。
-- =============================================================

create table if not exists r2_media_files (
  id             bigint generated always as identity primary key,
  r2_key         text        not null,          -- 桶里的完整路径，如 "大folder/xx/9515/9515_1.jpg"
  model_number   text        not null,          -- 对上的内部型号（product_info_master.model_number）
  file_name      text        not null,
  size_bytes     bigint      not null,
  content_type   text        not null default 'image/jpeg',
  uploaded_by    uuid,                          -- auth.users.id
  uploaded_at    timestamptz not null default now(),
  constraint uk_r2mf_key unique (r2_key)
);

create index if not exists ix_r2mf_model on r2_media_files (model_number, file_name);
create index if not exists ix_r2mf_uploaded on r2_media_files (uploaded_at desc);

alter table r2_media_files enable row level security;
revoke all on r2_media_files from public, anon, authenticated;
grant all on r2_media_files to service_role;

comment on table r2_media_files is
  'r2-upload 函数写入：已经传到 R2 的照片。一个 r2_key 一行，model_number 是路径里对上的内部型号。公开链接 = R2_PUBLIC_BASE + "/" + r2_key（函数读取时拼，不存）。';
