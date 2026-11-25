-- =============================================================
-- 189_agent_copy_table.sql · review of agent_written_listings (the "Product Copy" table page)
--
-- One-way: these tables point at agent_written_listings only (sql/187), which points at nothing. Nothing in the PIM
-- (batches, batch_items, review_*, reviewed_listings, exports) reads or writes them, and none of these functions touches
-- a PIM table. The PIM may be read by whoever writes the listings; this side never writes back.
--
--   agent_copy_versions   every edit of a cell (the agent's own text is version 1 once a cell is first edited)
--   agent_copy_status     pending / approved / returned per listing (approved changes nothing outside this table)
--   agent_copy_notes      flags and comments per cell
--
-- Fields shown on the page: product_name (= product_title), product_description, feature_bullets (a list).
-- The functions are called by the agent-copy edge function with the service key.
-- =============================================================

create table if not exists agent_copy_versions (
  id          bigserial primary key,
  listing_id  uuid not null references agent_written_listings(id) on delete cascade,
  field       text not null check (field in ('product_name', 'product_description', 'feature_bullets')),
  value       jsonb,
  source      text not null check (source in ('ai', 'human')),   -- 'ai' = what the agent wrote
  note        text,
  created_by  text,
  created_at  timestamptz not null default now()
);
create index if not exists ix_acv_cell on agent_copy_versions (listing_id, field, id desc);

create table if not exists agent_copy_status (
  listing_id  uuid primary key references agent_written_listings(id) on delete cascade,
  status      text not null check (status in ('approved', 'returned')),
  reason      text,
  created_by  text,
  updated_at  timestamptz not null default now()
);

create table if not exists agent_copy_notes (
  id           bigserial primary key,
  listing_id   uuid not null references agent_written_listings(id) on delete cascade,
  field        text not null,
  kind         text not null check (kind in ('flag', 'comment')),
  body         text not null,
  resolved     boolean not null default false,
  resolved_by  text,
  resolved_at  timestamptz,
  created_by   text,
  created_at   timestamptz not null default now()
);
create index if not exists ix_acn_listing on agent_copy_notes (listing_id, field);

alter table agent_copy_versions enable row level security;
alter table agent_copy_status   enable row level security;
alter table agent_copy_notes    enable row level security;
revoke all on agent_copy_versions, agent_copy_status, agent_copy_notes from public, anon, authenticated;
grant all on agent_copy_versions, agent_copy_status, agent_copy_notes to service_role;
grant usage, select on all sequences in schema public to service_role;

-- what the agent wrote, as one json value per field
create or replace function agent_copy_original(p_row agent_written_listings, p_field text)
returns jsonb
language sql
immutable
as $$
  select case p_field
    when 'product_name'        then to_jsonb(p_row.product_title)
    when 'product_description' then to_jsonb(p_row.product_description)
    when 'feature_bullets'     then to_jsonb(p_row.feature_bullets)
  end
$$;

-- ---------- batches: one entry per batch text ('__none__' = rows written without a batch) ----------
create or replace function agent_copy_batches()
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(x order by x ->> 'created_at' desc), '[]'::jsonb)
  from (
    select jsonb_build_object(
             'batch_id',   coalesce(batch, '__none__'),
             'batch_code', coalesce(batch, '(no batch)'),
             'created_by', (array_agg(written_by order by created_at desc) filter (where written_by is not null))[1],
             'item_count', count(*),
             'created_at', max(created_at)) as x
    from agent_written_listings
    group by batch
  ) t
$$;

-- ---------- the table: one json row per listing of a batch ----------
create or replace function agent_copy_rows(p_batch text)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(row_json order by created_at, model_number), '[]'::jsonb)
  from (
    select l.created_at, l.model_number,
           jsonb_build_object(
             'batch_item_id',   l.id,
             'model_number',    l.model_number,
             'written_by',      l.written_by,
             'agent_note',      l.notes,
             'status',          'Generated',
             'review_status',   coalesce(s.status, 'pending'),
             'review_reason',   s.reason,
             'review_by',       s.created_by,
             'photo_url',       l.photo_url,
             'photo_big',       l.photo_url,
             'ai', jsonb_strip_nulls(jsonb_build_object(
                      'product_name', to_jsonb(l.product_title),
                      'product_description', to_jsonb(l.product_description),
                      'feature_bullets', to_jsonb(l.feature_bullets))),
             'cells', coalesce((
                select jsonb_object_agg(v.field, jsonb_build_object(
                         'value', v.value, 'version_id', v.id, 'source', v.source, 'by', v.created_by, 'at', v.created_at))
                from (select distinct on (field) * from agent_copy_versions
                      where listing_id = l.id order by field, id desc) v), '{}'::jsonb),
             'notes', coalesce((
                select jsonb_agg(jsonb_build_object(
                         'id', n.id, 'field', n.field, 'kind', n.kind, 'body', n.body, 'resolved', n.resolved,
                         'resolved_by', n.resolved_by, 'by', n.created_by, 'at', n.created_at) order by n.id)
                from agent_copy_notes n where n.listing_id = l.id), '[]'::jsonb)
           ) as row_json
    from agent_written_listings l
    left join agent_copy_status s on s.listing_id = l.id
    where case when p_batch = '__none__' then l.batch is null else l.batch = p_batch end
  ) x
$$;

-- ---------- edit one cell (the agent's text becomes version 1 the first time) ----------
create or replace function agent_copy_save_cell(
  p_listing uuid, p_field text, p_value jsonb, p_base bigint, p_user text
) returns jsonb
language plpgsql
as $$
declare
  v_latest   bigint;
  v_new      bigint;
  v_row      agent_written_listings;
  v_orig     jsonb;
  v_reopened boolean := false;
begin
  if p_field not in ('product_name', 'product_description', 'feature_bullets') then raise exception 'unknown field %', p_field; end if;
  select * into v_row from agent_written_listings where id = p_listing;
  if not found then raise exception 'unknown listing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_listing::text || '/' || p_field, 0));

  select coalesce(max(id), 0) into v_latest from agent_copy_versions where listing_id = p_listing and field = p_field;
  if p_base is not null and p_base <> v_latest then
    raise exception 'CONFLICT: this cell was changed by someone else — reload and try again';
  end if;

  if v_latest = 0 then
    v_orig := agent_copy_original(v_row, p_field);
    if v_orig is not null and v_orig <> 'null'::jsonb then
      insert into agent_copy_versions (listing_id, field, value, source, created_by) values (p_listing, p_field, v_orig, 'ai', v_row.written_by);
    end if;
  end if;

  insert into agent_copy_versions (listing_id, field, value, source, created_by)
  values (p_listing, p_field, p_value, 'human', p_user) returning id into v_new;

  -- an approved row goes back to pending when its text changes
  if exists (select 1 from agent_copy_status where listing_id = p_listing and status = 'approved') then
    delete from agent_copy_status where listing_id = p_listing;
    v_reopened := true;
  end if;
  return jsonb_build_object('version_id', v_new, 'at', now(), 'reopened', v_reopened);
end
$$;

create or replace function agent_copy_history(p_listing uuid, p_field text)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'value', value, 'source', source, 'note', note, 'by', created_by, 'at', created_at) order by id desc), '[]'::jsonb)
  from agent_copy_versions where listing_id = p_listing and field = p_field
$$;

-- ---------- review status ----------
create or replace function agent_copy_set_status(p_items uuid[], p_status text, p_user text, p_reason text default null)
returns jsonb
language plpgsql
as $$
declare v_done int := 0; v_id uuid;
begin
  if p_status not in ('pending', 'approved', 'returned') then raise exception 'bad status %', p_status; end if;
  foreach v_id in array p_items loop
    if not exists (select 1 from agent_written_listings where id = v_id) then continue; end if;
    if p_status = 'pending' then
      delete from agent_copy_status where listing_id = v_id;
    else
      insert into agent_copy_status (listing_id, status, reason, created_by)
      values (v_id, p_status, case when p_status = 'returned' then nullif(btrim(coalesce(p_reason, '')), '') end, p_user)
      on conflict (listing_id) do update set status = excluded.status, reason = excluded.reason,
        created_by = excluded.created_by, updated_at = now();
    end if;
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('done', v_done, 'skipped', '[]'::jsonb);
end
$$;

-- ---------- notes ----------
create or replace function agent_copy_note_add(p_listing uuid, p_field text, p_kind text, p_body text, p_user text)
returns jsonb
language plpgsql
as $$
declare v_id bigint;
begin
  if p_kind not in ('flag', 'comment') then raise exception 'bad kind %', p_kind; end if;
  if btrim(coalesce(p_body, '')) = '' then raise exception 'a note needs some text'; end if;
  insert into agent_copy_notes (listing_id, field, kind, body, created_by)
  values (p_listing, p_field, p_kind, btrim(p_body), p_user) returning id into v_id;
  return jsonb_build_object('id', v_id);
end
$$;

create or replace function agent_copy_note_resolve(p_id bigint, p_resolved boolean, p_user text)
returns void
language sql
as $$
  update agent_copy_notes
     set resolved = p_resolved, resolved_by = case when p_resolved then p_user end,
         resolved_at = case when p_resolved then now() end
   where id = p_id
$$;

create or replace function agent_copy_note_delete(p_id bigint)
returns void
language sql
as $$ delete from agent_copy_notes where id = p_id $$;

revoke all on function agent_copy_original(agent_written_listings, text), agent_copy_batches(), agent_copy_rows(text),
  agent_copy_save_cell(uuid, text, jsonb, bigint, text), agent_copy_history(uuid, text),
  agent_copy_set_status(uuid[], text, text, text), agent_copy_note_add(uuid, text, text, text, text),
  agent_copy_note_resolve(bigint, boolean, text), agent_copy_note_delete(bigint) from public, anon, authenticated;
grant execute on function agent_copy_original(agent_written_listings, text), agent_copy_batches(), agent_copy_rows(text),
  agent_copy_save_cell(uuid, text, jsonb, bigint, text), agent_copy_history(uuid, text),
  agent_copy_set_status(uuid[], text, text, text), agent_copy_note_add(uuid, text, text, text, text),
  agent_copy_note_resolve(bigint, boolean, text), agent_copy_note_delete(bigint) to service_role;
