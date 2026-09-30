-- =============================================================
-- 86 · dropbox_media_links 补开 RLS
--
-- sql/75 建表时漏了 enable row level security —— Supabase 安全顾问
-- 报了 "Table publicly accessible"（rls_disabled_in_public）。唯一读写
-- 这张表的是 dropbox-export edge function，本来就用 service_role key
-- （不受 RLS 影响），anon/authenticated 从没碰过这张表，所以直接照抄
-- 77 号文件 collection_marketplace_names 的写法，收紧访问即可。
-- =============================================================

alter table dropbox_media_links enable row level security;
revoke all on dropbox_media_links from public, anon, authenticated;
grant all on dropbox_media_links to service_role;
