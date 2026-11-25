-- =============================================================
-- 190_agent_copy_regen.sql · the Product Copy table can regenerate a cell from its notes
--
-- A regenerated cell is a version with source 'regen' (agent_copy_versions only; nothing outside the agent_* tables is touched).
-- agent_copy_save_cell now takes a source and a note.
-- =============================================================
alter table agent_copy_versions drop constraint if exists agent_copy_versions_source_check;
alter table agent_copy_versions add constraint agent_copy_versions_source_check check (source in ('ai', 'human', 'regen'));

drop function if exists agent_copy_save_cell(uuid, text, jsonb, bigint, text);
create or replace function agent_copy_save_cell(
  p_listing uuid, p_field text, p_value jsonb, p_base bigint, p_user text,
  p_source text default 'human', p_note text default null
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
  if p_source not in ('human', 'regen') then raise exception 'bad source %', p_source; end if;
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

  insert into agent_copy_versions (listing_id, field, value, source, note, created_by)
  values (p_listing, p_field, p_value, p_source, p_note, p_user) returning id into v_new;

  if exists (select 1 from agent_copy_status where listing_id = p_listing and status = 'approved') then
    delete from agent_copy_status where listing_id = p_listing;
    v_reopened := true;
  end if;
  return jsonb_build_object('version_id', v_new, 'at', now(), 'reopened', v_reopened);
end
$$;
revoke all on function agent_copy_save_cell(uuid, text, jsonb, bigint, text, text, text) from public, anon, authenticated;
grant execute on function agent_copy_save_cell(uuid, text, jsonb, bigint, text, text, text) to service_role;
