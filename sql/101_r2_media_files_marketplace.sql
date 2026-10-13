-- =============================================================
-- 101 · r2_media_files 加 marketplace 列
--
-- r2-upload 现在要选平台（目前只有 walmart），并且文件必须放在以平台小写名命名的
-- 根文件夹里（如 "walmart/…"），避免大家在桶的根目录各建各的文件夹。
-- 这一列记这次上传选的平台；之前传的测试行是 null。
-- =============================================================

alter table r2_media_files add column if not exists marketplace text;
create index if not exists ix_r2mf_marketplace on r2_media_files (marketplace, model_number);

comment on column r2_media_files.marketplace is
  '上传时选的平台，小写（如 walmart）。r2_key 的第一层文件夹必须等于它。';
