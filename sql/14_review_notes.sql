-- =============================================================
-- 14 · 映射审核笔记
--
-- 为什么不复用 mapping_rules.notes：最需要留言的恰恰是「还没有规则」
-- 的那些字段（看到缺口先记一句"这个应该用 XX"），那时候根本没有
-- mapping_rules 行可挂。
--
-- 为什么按 (mapping_set_id, field_key, instance) 而不是挂模板版本：
-- 模板几个月改一版，笔记不应该跟着版本作废。字段码是文本、跨版本稳定，
-- 跟 mapping_rules.target_field_key 用同一个理由。
-- =============================================================

create table if not exists mapping_review_notes (
  id                    uuid primary key default gen_random_uuid(),

  mapping_set_id        uuid        not null references mapping_sets(id) on delete cascade,
  target_field_key      text        not null,
  target_field_instance int         not null default 1,

  note                  text        not null,
  status                text        not null default 'OPEN',

  created_by            uuid references app_users(user_id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),

  constraint ck_mrn_status check (status in ('OPEN','RESOLVED'))
);

create index if not exists ix_mrn_lookup
  on mapping_review_notes(mapping_set_id, target_field_key, target_field_instance);
create index if not exists ix_mrn_open
  on mapping_review_notes(mapping_set_id) where status = 'OPEN';

drop trigger if exists trg_mrn_updated on mapping_review_notes;
create trigger trg_mrn_updated
  before update on mapping_review_notes
  for each row execute function set_updated_at();

alter table mapping_review_notes enable row level security;

drop policy if exists mapping_review_notes_read on mapping_review_notes;
create policy mapping_review_notes_read on mapping_review_notes
  for select to anon, authenticated using (true);

drop policy if exists mapping_review_notes_ins on mapping_review_notes;
create policy mapping_review_notes_ins on mapping_review_notes
  for insert to authenticated with check (true);

drop policy if exists mapping_review_notes_upd on mapping_review_notes;
create policy mapping_review_notes_upd on mapping_review_notes
  for update to authenticated using (true) with check (true);

drop policy if exists mapping_review_notes_del on mapping_review_notes;
create policy mapping_review_notes_del on mapping_review_notes
  for delete to authenticated using (true);

grant select on mapping_review_notes to anon;
grant select, insert, update, delete on mapping_review_notes to authenticated;
