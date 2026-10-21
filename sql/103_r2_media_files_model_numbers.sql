-- =============================================================
-- 103 · r2_media_files.model_numbers
--
-- 视频 / 封面图 / 装配说明的文件名里可以写多个型号，用空格隔开
-- （如 "8429-1 8429-2 8429-3.mp4"），表示这几个型号共用同一个素材。
-- model_number 仍是整个名字（给列表显示用），model_numbers 是拆开后的型号数组，
-- 导出时每个型号都会拿到这个文件的链接。
-- =============================================================

alter table r2_media_files add column if not exists model_numbers text[];
update r2_media_files set model_numbers = array[model_number] where model_numbers is null;
create index if not exists ix_r2mf_model_numbers on r2_media_files using gin (model_numbers);

comment on column r2_media_files.model_numbers is
  '这个文件对应的所有型号。文件名里用空格隔开多个型号时有多个，否则只有一个。';
