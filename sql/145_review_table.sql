-- =============================================================
-- 145_review_table.sql · the in-app review table (replaces reviewing Generation Items in Airtable)
--
-- The AI's own output stays where it is (batch_items.ai_responses -> last_parsed) and is never changed. What a person does
-- on top of it is kept here, one cell = (batch item, field):
--
--   review_cell_versions   every value a cell has had. A person typing over a cell, or "Regenerate" on it, adds a row; the
--                          newest row is the cell's current value. The first edit of a cell also saves the AI's original as
--                          the first row (source 'ai'), so nothing is ever lost and a value can be put back.
--                          source: 'ai' (the original) | 'human' | 'regen'.   meta: for 'regen' the plan, model, rules version.
--   review_cell_notes      what a reviewer says about a cell. kind 'flag' (a short label: needs checking, wrong facts, too
--                          long ...) or 'comment' (a sentence). Open notes are handed to the model when the cell is
--                          regenerated, and are marked resolved by it.
--
-- Saving with a stale view is refused (CONFLICT): the page sends the id of the newest version it knows, and a save only goes
-- through when that is still the newest. Everything is closed to the browser; listing-api (service role) is the only caller.
-- =============================================================

create table if not exists review_cell_versions (
  id            bigserial primary key,
  batch_item_id uuid not null references batch_items(id) on delete cascade,
  field         text not null,
  value         jsonb,
  source        text not null check (source in ('ai', 'human', 'regen')),
  note          text,
  meta          jsonb,
  created_by    text,
  created_at    timestamptz not null default now()
);
create index if not exists ix_rcv_cell on review_cell_versions (batch_item_id, field, id desc);

create table if not exists review_cell_notes (
  id            bigserial primary key,
  batch_item_id uuid not null references batch_items(id) on delete cascade,
  field         text not null,
  kind          text not null check (kind in ('flag', 'comment')),
  body          text not null,
  resolved      boolean not null default false,
  resolved_by   text,
  resolved_at   timestamptz,
  created_by    text,
  created_at    timestamptz not null default now()
);
create index if not exists ix_rcn_item on review_cell_notes (batch_item_id, field);

alter table review_cell_versions enable row level security;
alter table review_cell_notes    enable row level security;
revoke all on review_cell_versions, review_cell_notes from public, anon, authenticated;
grant all on review_cell_versions, review_cell_notes to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ---------- the table: one json row per model of a batch ----------
--   ai     what the model wrote (last_parsed)
--   cells  {field: {value, version_id, source, by, at}} for every cell that has a version (value = what to show)
--   notes  all notes of the item
create or replace function review_rows(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(row_json order by pos), '[]'::jsonb)
  from (
    select coalesce(bi.input_position, 2147483647) as pos,
           jsonb_build_object(
             'batch_item_id', bi.id,
             'model_number',  bi.model_number,
             'marketplace',   m.marketplace_name,
             'marketplace_code', m.marketplace_code,
             'status',        case bi.workflow2_status when 'GENERATED' then 'Generated'
                                                        when 'FAILED' then 'Failed' else 'Waiting' end,
             'category',      bi.internal_category,
             'item_type',     bi.internal_item_type,
             'ai',            coalesce(bi.ai_responses -> 'last_parsed', '{}'::jsonb),
             'cells', coalesce((
                select jsonb_object_agg(v.field, jsonb_build_object(
                         'value', v.value, 'version_id', v.id, 'source', v.source, 'by', v.created_by, 'at', v.created_at))
                from (select distinct on (field) * from review_cell_versions
                      where batch_item_id = bi.id order by field, id desc) v), '{}'::jsonb),
             'notes', coalesce((
                select jsonb_agg(jsonb_build_object(
                         'id', n.id, 'field', n.field, 'kind', n.kind, 'body', n.body, 'resolved', n.resolved,
                         'resolved_by', n.resolved_by, 'by', n.created_by, 'at', n.created_at) order by n.id)
                from review_cell_notes n where n.batch_item_id = bi.id), '[]'::jsonb)
           ) as row_json
    from batch_items bi
    join batches b on b.id = bi.batch_id
    join marketplaces m on m.id = b.marketplace_id
    where bi.batch_id = p_batch_id
  ) x
$$;

-- ---------- a person (or the model) writes a cell ----------
-- p_base = the id of the newest version the caller saw for this cell (0 when it saw none); null skips the check (regenerate).
create or replace function review_save_cell(
  p_item uuid, p_field text, p_value jsonb, p_base bigint, p_user text,
  p_source text default 'human', p_note text default null, p_meta jsonb default null
) returns jsonb
language plpgsql
as $$
declare
  v_latest bigint;
  v_new    bigint;
  v_ai     jsonb;
begin
  if p_source not in ('human', 'regen') then raise exception 'bad source %', p_source; end if;
  if not exists (select 1 from batch_items where id = p_item) then raise exception 'unknown item'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_item::text || '/' || p_field, 0));

  select coalesce(max(id), 0) into v_latest from review_cell_versions where batch_item_id = p_item and field = p_field;
  if p_base is not null and p_base <> v_latest then
    raise exception 'CONFLICT: this cell was changed by someone else — reload and try again';
  end if;

  if v_latest = 0 then
    select ai_responses -> 'last_parsed' -> p_field into v_ai from batch_items where id = p_item;
    if v_ai is not null then
      insert into review_cell_versions (batch_item_id, field, value, source, created_by)
      values (p_item, p_field, v_ai, 'ai', null);
    end if;
  end if;

  insert into review_cell_versions (batch_item_id, field, value, source, note, meta, created_by)
  values (p_item, p_field, p_value, p_source, p_note, p_meta, p_user)
  returning id into v_new;
  return jsonb_build_object('version_id', v_new, 'at', now());
end
$$;

create or replace function review_cell_history(p_item uuid, p_field text)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'value', value, 'source', source, 'note', note, 'by', created_by, 'at', created_at) order by id desc), '[]'::jsonb)
  from review_cell_versions where batch_item_id = p_item and field = p_field
$$;

-- ---------- notes ----------
create or replace function review_note_add(p_item uuid, p_field text, p_kind text, p_body text, p_user text)
returns jsonb
language plpgsql
as $$
declare v_id bigint;
begin
  if p_kind not in ('flag', 'comment') then raise exception 'bad kind %', p_kind; end if;
  if btrim(coalesce(p_body, '')) = '' then raise exception 'a note needs some text'; end if;
  insert into review_cell_notes (batch_item_id, field, kind, body, created_by)
  values (p_item, p_field, p_kind, btrim(p_body), p_user) returning id into v_id;
  return jsonb_build_object('id', v_id);
end
$$;

create or replace function review_note_resolve(p_id bigint, p_resolved boolean, p_user text)
returns void
language sql
as $$
  update review_cell_notes
     set resolved = p_resolved,
         resolved_by = case when p_resolved then p_user end,
         resolved_at = case when p_resolved then now() end
   where id = p_id
$$;

create or replace function review_note_delete(p_id bigint)
returns void
language sql
as $$ delete from review_cell_notes where id = p_id $$;

-- everything one regenerate needs besides the cell's own settings: the batch item's marketplace and model
create or replace function review_item_info(p_item uuid)
returns jsonb
language sql
stable
as $$
  select jsonb_build_object('batch_id', bi.batch_id, 'model_number', bi.model_number, 'marketplace_code', m.marketplace_code,
                            'marketplace_name', m.marketplace_name,
                            'parsed', coalesce(bi.ai_responses -> 'last_parsed', '{}'::jsonb),
                            'plans',  coalesce(bi.ai_responses -> 'last_selection_parsed' -> 'plans', '{}'::jsonb))
  from batch_items bi join batches b on b.id = bi.batch_id join marketplaces m on m.id = b.marketplace_id
  where bi.id = p_item
$$;

revoke all on function review_rows(uuid), review_save_cell(uuid, text, jsonb, bigint, text, text, text, jsonb),
  review_cell_history(uuid, text), review_note_add(uuid, text, text, text, text), review_note_resolve(bigint, boolean, text),
  review_note_delete(bigint), review_item_info(uuid) from public, anon, authenticated;
grant execute on function review_rows(uuid), review_save_cell(uuid, text, jsonb, bigint, text, text, text, jsonb),
  review_cell_history(uuid, text), review_note_add(uuid, text, text, text, text), review_note_resolve(bigint, boolean, text),
  review_note_delete(bigint), review_item_info(uuid) to service_role;
