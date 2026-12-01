-- =============================================================
-- 191_review_audit_log.sql · nothing in the review tables is lost any more (append-only log + one timeline view)
--
-- The review tables keep only the latest state in places: a status is overwritten, a note can be deleted, an approved copy
-- (reviewed_listings) is replaced on the next approval. Triggers now copy every such change into review_audit_log, so the
-- old values stay. Applies to both copy tables:
--   Copy Table      review_item_status, review_cell_notes, reviewed_listings, review_cell_versions (deletes only)
--   Product Copy    agent_copy_status, agent_copy_notes
-- Edits (review_cell_versions / agent_copy_versions) were already append-only.
--
-- To look something up (an agent or a person in SQL):
--   select * from review_timeline where model_number = '1198BP-1' order by at;
--   select * from review_timeline where batch = 'WS-...' and kind in ('status', 'note', 'note_deleted') order by at;
-- kind: edit | note | status | approved_copy | note_deleted | status_cleared | log (raw audit row)
-- The actor of a delete is only known when the caller sets it (set_config('review.actor', name, true)); the Product Copy
-- functions do; for the Copy Table it is empty on deletes until listing-api passes it.
-- =============================================================

create table if not exists review_audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  system      text not null check (system in ('copy', 'agent')),
  tbl         text not null,
  op          text not null,
  item_id     uuid,
  model_number text,
  batch       text,
  field       text,
  actor       text,
  old_row     jsonb,
  new_row     jsonb
);
create index if not exists ix_ral_model on review_audit_log (model_number, at);
create index if not exists ix_ral_batch on review_audit_log (batch, at);
create index if not exists ix_ral_item on review_audit_log (item_id, at);
alter table review_audit_log enable row level security;
revoke all on review_audit_log from public, anon, authenticated;
grant all on review_audit_log to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function review_audit()
returns trigger
language plpgsql
as $$
declare
  o jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  v_sys text := case when tg_table_name like 'agent_copy_%' then 'agent' else 'copy' end;
  v_item uuid;
  v_model text; v_batch text; v_actor text;
begin
  if v_sys = 'agent' then
    v_item := (r ->> 'listing_id')::uuid;
    select l.model_number, l.batch into v_model, v_batch from agent_written_listings l where l.id = v_item;
  elsif tg_table_name = 'reviewed_listings' then
    v_item := (r ->> 'batch_item_id')::uuid; v_model := r ->> 'model_number'; v_batch := r ->> 'batch_code';
  else
    v_item := (r ->> 'batch_item_id')::uuid;
    select bi.model_number, b.batch_code into v_model, v_batch
      from batch_items bi left join batches b on b.id = bi.batch_id where bi.id = v_item;
  end if;
  v_actor := coalesce(nullif(current_setting('review.actor', true), ''),
                      case when tg_op = 'DELETE' then null
                           else coalesce(n ->> 'resolved_by', n ->> 'created_by') end);
  insert into review_audit_log (system, tbl, op, item_id, model_number, batch, field, actor, old_row, new_row)
  values (v_sys, tg_table_name, tg_op, v_item, v_model, v_batch, r ->> 'field', v_actor, o, n);
  return null;
end
$$;

drop trigger if exists review_audit_t on review_item_status;
create trigger review_audit_t after insert or update or delete on review_item_status for each row execute function review_audit();
drop trigger if exists review_audit_t on review_cell_notes;
create trigger review_audit_t after insert or update or delete on review_cell_notes for each row execute function review_audit();
drop trigger if exists review_audit_t on reviewed_listings;
create trigger review_audit_t after update or delete on reviewed_listings for each row execute function review_audit();
drop trigger if exists review_audit_t on review_cell_versions;
create trigger review_audit_t after delete on review_cell_versions for each row execute function review_audit();
drop trigger if exists review_audit_t on agent_copy_status;
create trigger review_audit_t after insert or update or delete on agent_copy_status for each row execute function review_audit();
drop trigger if exists review_audit_t on agent_copy_notes;
create trigger review_audit_t after insert or update or delete on agent_copy_notes for each row execute function review_audit();

-- the actor of a note delete, when the caller passes it
drop function if exists agent_copy_note_delete(bigint);
create or replace function agent_copy_note_delete(p_id bigint, p_user text default null)
returns void
language plpgsql
as $$
begin
  perform set_config('review.actor', coalesce(p_user, ''), true);
  delete from agent_copy_notes where id = p_id;
end
$$;
revoke all on function agent_copy_note_delete(bigint, text) from public, anon, authenticated;
grant execute on function agent_copy_note_delete(bigint, text) to service_role;

-- ---------- one timeline per model, for both copy tables ----------
create or replace view review_timeline as
  select v.created_at as at, 'copy'::text as system, 'edit'::text as kind, bi.model_number, b.batch_code as batch, v.field,
         v.created_by as actor, jsonb_build_object('source', v.source, 'value', v.value, 'note', v.note) as detail, v.batch_item_id as item_id
    from review_cell_versions v join batch_items bi on bi.id = v.batch_item_id left join batches b on b.id = bi.batch_id
  union all
  select n.created_at, 'copy', 'note', bi.model_number, b.batch_code, n.field, n.created_by,
         jsonb_build_object('kind', n.kind, 'body', n.body, 'resolved', n.resolved, 'resolved_by', n.resolved_by, 'resolved_at', n.resolved_at), n.batch_item_id
    from review_cell_notes n join batch_items bi on bi.id = n.batch_item_id left join batches b on b.id = bi.batch_id
  union all
  select v.created_at, 'agent', 'edit', l.model_number, l.batch, v.field, v.created_by,
         jsonb_build_object('source', v.source, 'value', v.value, 'note', v.note), v.listing_id
    from agent_copy_versions v join agent_written_listings l on l.id = v.listing_id
  union all
  select n.created_at, 'agent', 'note', l.model_number, l.batch, n.field, n.created_by,
         jsonb_build_object('kind', n.kind, 'body', n.body, 'resolved', n.resolved, 'resolved_by', n.resolved_by, 'resolved_at', n.resolved_at), n.listing_id
    from agent_copy_notes n join agent_written_listings l on l.id = n.listing_id
  union all
  -- every status change, note deletion and replaced approval: the log has the old and the new row
  select a.at, a.system,
         case when a.tbl in ('review_item_status', 'agent_copy_status') then (case when a.op = 'DELETE' then 'status_cleared' else 'status' end)
              when a.tbl in ('review_cell_notes', 'agent_copy_notes') then (case when a.op = 'DELETE' then 'note_deleted' else 'log' end)
              when a.tbl = 'reviewed_listings' then 'approved_copy'
              else 'log' end,
         a.model_number, a.batch, a.field, a.actor,
         jsonb_build_object('table', a.tbl, 'op', a.op, 'old', a.old_row, 'new', a.new_row), a.item_id
    from review_audit_log a
   where not (a.tbl in ('review_cell_notes', 'agent_copy_notes') and a.op <> 'DELETE');
revoke all on review_timeline from public, anon, authenticated;
grant select on review_timeline to service_role;

-- a status change / clear knows who did it: the two set_status functions put their user into review.actor first thing
do $$
declare f regprocedure; def text;
begin
  for f in select p.oid::regprocedure from pg_proc p
           where p.proname in ('review_set_status', 'agent_copy_set_status') and p.pronamespace = 'public'::regnamespace loop
    def := pg_get_functiondef(f);
    if def not like '%review.actor%' then
      -- the first "begin" that starts a line at column 0 is the function body's
      def := replace(def, chr(10) || 'begin' || chr(10),
                     chr(10) || 'begin' || chr(10) || '  perform set_config(''review.actor'', coalesce(p_user, ''''), true);' || chr(10));
      execute def;
    end if;
  end loop;
end $$;
