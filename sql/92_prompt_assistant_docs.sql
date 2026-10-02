-- =============================================================
-- 92_prompt_assistant_docs.sql · Storage for the Prompt Assistant tool
-- (web/prompt-assistant/, Edge Function prompt-assistant)
--
-- The tool lets a person build a prompt out of cells, shared blocks and
-- variables (limits, field lists...) and pushes the EXPANDED plain text to
-- Airtable's Prompt Manager. Airtable only ever holds the expanded text, so
-- the tool's own source - the cells, the ⟦variables⟧, the shared blocks and
-- the groups of prompts that share them - has to live somewhere else. This
-- is that place: one small table, nothing else.
--
-- What it is NOT: nothing at generation time reads it. sync-prompts,
-- prompt_publish_pair(), prompt_versions, listing-api are all unchanged and
-- never see a ⟦variable⟧; they keep reading Airtable's expanded text.
--
-- One row per document:
--   kind 'prompt'  key = the tool's own id for one Prompt Manager row; body
--                  holds its cells / schemas / limit values and the Airtable
--                  record id it is paired with (body->>'airtableId')
--   kind 'block'   a shared block (text used by many prompts)
--   kind 'group'   a user-defined group of prompts a block can be scoped to
--
-- `rev` is optimistic concurrency: a save quotes the rev it started from and
-- is refused (reported back as a conflict, with the current copy) when
-- someone else saved in between. Nothing is silently overwritten.
--
-- Only the Edge Function touches this table (service_role). RLS is on with
-- no policies and every other role is revoked, same stance as the other
-- tables that hold prompt content.
-- =============================================================

create table if not exists prompt_assistant_docs (
  kind        text        not null check (kind in ('prompt', 'block', 'group')),
  key         text        not null,
  rev         integer     not null default 1 check (rev >= 1),
  body        jsonb       not null,
  updated_by  uuid        references app_users(user_id) on delete set null,
  updated_at  timestamptz not null default now(),
  primary key (kind, key)
);

-- Two people importing the same Airtable row at the same moment must not end
-- up with two documents for it: the second save loses (reported as a
-- 'duplicate' conflict) and that person reloads.
create unique index if not exists prompt_assistant_docs_airtable_id
  on prompt_assistant_docs ((body ->> 'airtableId'))
  where kind = 'prompt' and body ->> 'airtableId' is not null;

alter table prompt_assistant_docs enable row level security;
revoke all on prompt_assistant_docs from public, anon, authenticated;
grant all on prompt_assistant_docs to service_role;

-- -------------------------------------------------------------
-- assistant_save_docs(p_docs, p_user)
--
-- p_docs: [{ "kind": "prompt", "key": "...", "baseRev": 3, "body": {...} }, ...]
--         baseRev 0 = "I am creating this".
-- Each document is saved on its own (one stale document does not stop the
-- others). Returns
--   { "saved":     [{ kind, key, rev }],
--     "conflicts": [{ kind, key, reason, rev, body, updatedBy, updatedAt }] }
-- reason: 'rev' (someone saved a newer copy), 'deleted' (it was deleted
-- after I loaded it), 'exists' (I tried to create one that already exists),
-- 'duplicate' (another document already represents that Airtable row).
-- -------------------------------------------------------------
create or replace function assistant_save_docs(p_docs jsonb, p_user uuid default null)
returns jsonb
language plpgsql
as $$
declare
  d        jsonb;
  v_kind   text;
  v_key    text;
  v_base   integer;
  v_body   jsonb;
  v_row    prompt_assistant_docs%rowtype;
  v_rev    integer;
  v_saved  jsonb := '[]'::jsonb;
  v_conf   jsonb := '[]'::jsonb;
begin
  if p_docs is null or jsonb_typeof(p_docs) <> 'array' then
    raise exception 'p_docs must be a JSON array';
  end if;

  for d in select * from jsonb_array_elements(p_docs) loop
    v_kind := d ->> 'kind';
    v_key  := d ->> 'key';
    v_base := coalesce((d ->> 'baseRev')::integer, 0);
    v_body := d -> 'body';

    if v_kind not in ('prompt', 'block', 'group') or coalesce(v_key, '') = '' or v_body is null
       or jsonb_typeof(v_body) <> 'object' then
      raise exception 'bad document: %', left(d::text, 200);
    end if;

    begin
      select * into v_row from prompt_assistant_docs where kind = v_kind and key = v_key for update;

      if not found then
        if v_base <> 0 then
          v_conf := v_conf || jsonb_build_object('kind', v_kind, 'key', v_key, 'reason', 'deleted');
        else
          insert into prompt_assistant_docs (kind, key, rev, body, updated_by)
          values (v_kind, v_key, 1, v_body, p_user)
          returning rev into v_rev;
          v_saved := v_saved || jsonb_build_object('kind', v_kind, 'key', v_key, 'rev', v_rev);
        end if;
      elsif v_row.rev <> v_base then
        v_conf := v_conf || jsonb_build_object(
          'kind', v_kind, 'key', v_key,
          'reason', case when v_base = 0 then 'exists' else 'rev' end,
          'rev', v_row.rev, 'body', v_row.body,
          'updatedBy', (select display_name from app_users where user_id = v_row.updated_by),
          'updatedAt', v_row.updated_at);
      else
        update prompt_assistant_docs
           set rev = rev + 1, body = v_body, updated_by = p_user, updated_at = now()
         where kind = v_kind and key = v_key
         returning rev into v_rev;
        v_saved := v_saved || jsonb_build_object('kind', v_kind, 'key', v_key, 'rev', v_rev);
      end if;
    exception when unique_violation then
      v_conf := v_conf || jsonb_build_object('kind', v_kind, 'key', v_key, 'reason', 'duplicate');
    end;
  end loop;

  return jsonb_build_object('saved', v_saved, 'conflicts', v_conf);
end;
$$;

revoke all on function assistant_save_docs(jsonb, uuid) from public, anon, authenticated;
grant execute on function assistant_save_docs(jsonb, uuid) to service_role;

-- -------------------------------------------------------------
-- assistant_delete_doc(p_kind, p_key, p_base_rev)
-- Deletes one document if nobody saved it since the caller loaded it.
-- Returns { "deleted": true } or { "deleted": false, "reason": "rev"|"missing", "rev": n }.
-- -------------------------------------------------------------
create or replace function assistant_delete_doc(p_kind text, p_key text, p_base_rev integer)
returns jsonb
language plpgsql
as $$
declare
  v_row prompt_assistant_docs%rowtype;
begin
  select * into v_row from prompt_assistant_docs where kind = p_kind and key = p_key for update;
  if not found then
    return jsonb_build_object('deleted', false, 'reason', 'missing');
  end if;
  if v_row.rev <> p_base_rev then
    return jsonb_build_object('deleted', false, 'reason', 'rev', 'rev', v_row.rev);
  end if;
  delete from prompt_assistant_docs where kind = p_kind and key = p_key;
  return jsonb_build_object('deleted', true);
end;
$$;

revoke all on function assistant_delete_doc(text, text, integer) from public, anon, authenticated;
grant execute on function assistant_delete_doc(text, text, integer) to service_role;
