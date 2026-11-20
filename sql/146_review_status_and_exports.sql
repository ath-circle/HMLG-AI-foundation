-- =============================================================
-- 146_review_status_and_exports.sql · review status per item, and exports that read what the reviewers changed
--
-- 1. review_item_status   one row per item that is not simply "pending": 'approved' or 'returned' (with a reason).
--                         No row = pending (waiting for review).
-- 2. review_copy(item, parsed)   the item's copy as it stands now: the AI's last_parsed with every cell a person edited or
--                         regenerated (review_cell_versions, sql/145) laid over it. Everything that exports copy reads it.
-- 3. review_set_status    Approve puts the current copy into reviewed_listings (airtable_record_id 'rv:<item id>'), the table the
--                         template export / field evaluation already read for "the reviewed copy" (sql/15, 62), so those need
--                         no change. Return or Reset (back to pending) takes that row out again. Rows that came from Airtable
--                         (real record ids) are never touched.
--                         Editing or regenerating a cell of an approved item sets it back to pending: the approved copy would
--                         otherwise differ from what the table shows.
-- 4. Exports: wf2_batch_results ("Download results") and ci_export_generated (Wholesale New Arrival copy) now read review_copy;
--             the results rows also carry review_status.
-- =============================================================

create table if not exists review_item_status (
  batch_item_id uuid primary key references batch_items(id) on delete cascade,
  status        text not null check (status in ('approved', 'returned')),
  reason        text,
  created_by    text,
  updated_at    timestamptz not null default now()
);
alter table review_item_status enable row level security;
revoke all on review_item_status from public, anon, authenticated;
grant all on review_item_status to service_role;

-- ---------- the copy as it stands ----------
create or replace function review_copy(p_item uuid, p_parsed jsonb)
returns jsonb
language sql
stable
as $$
  select coalesce(p_parsed, '{}'::jsonb) || coalesce((
    select jsonb_object_agg(v.field, v.value)
    from (select distinct on (field) field, value from review_cell_versions
          where batch_item_id = p_item order by field, id desc) v
    where v.value is not null), '{}'::jsonb)
$$;

-- ---------- the table rows, now with the review status ----------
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
             'review_status', coalesce(rs.status, 'pending'),
             'review_reason', rs.reason,
             'review_by',     rs.created_by,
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
    left join review_item_status rs on rs.batch_item_id = bi.id
    where bi.batch_id = p_batch_id
  ) x
$$;

-- ---------- saving a cell: an approved item goes back to pending ----------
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
  v_reopened boolean := false;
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

  if exists (select 1 from review_item_status where batch_item_id = p_item and status = 'approved') then
    delete from review_item_status where batch_item_id = p_item;
    delete from reviewed_listings where airtable_record_id = 'rv:' || p_item::text;
    v_reopened := true;
  end if;
  return jsonb_build_object('version_id', v_new, 'at', now(), 'reopened', v_reopened);
end
$$;

-- ---------- approve / return / reset ----------
-- p_status: 'approved' | 'returned' | 'pending'. Items that are not GENERATED cannot be approved (they have no copy);
-- they come back in `skipped`.
create or replace function review_set_status(p_items uuid[], p_status text, p_user text, p_reason text default null)
returns jsonb
language plpgsql
as $$
declare
  r        record;
  v_parsed jsonb;
  v_done   int := 0;
  v_skip   jsonb := '[]'::jsonb;
begin
  if p_status not in ('pending', 'approved', 'returned') then raise exception 'bad status %', p_status; end if;
  for r in
    select bi.id, bi.model_number, bi.workflow2_status, bi.ai_responses -> 'last_parsed' as parsed, b.batch_code, m.marketplace_name
    from batch_items bi join batches b on b.id = bi.batch_id join marketplaces m on m.id = b.marketplace_id
    where bi.id = any (p_items)
  loop
    if p_status = 'approved' then
      if r.workflow2_status <> 'GENERATED' then v_skip := v_skip || to_jsonb(r.model_number); continue; end if;
      v_parsed := review_copy(r.id, r.parsed);
      insert into reviewed_listings (airtable_record_id, batch_item_id, batch_code, model_number, marketplace, created_by,
                                     product_name, item_highlight, product_description, feature_bullets, status, prompt_used)
      values ('rv:' || r.id::text, r.id, r.batch_code, r.model_number, r.marketplace_name, p_user,
              v_parsed ->> 'product_name', v_parsed ->> 'item_highlight',
              coalesce(v_parsed ->> 'product_description', v_parsed ->> 'romance_copy'),
              case jsonb_typeof(v_parsed -> 'feature_bullets')
                when 'array' then (select string_agg(x, E'\n') from jsonb_array_elements_text(v_parsed -> 'feature_bullets') x)
                else v_parsed ->> 'feature_bullets' end,
              'Reviewed', 'review table')
      on conflict (airtable_record_id) do update set
        batch_item_id = excluded.batch_item_id, batch_code = excluded.batch_code, model_number = excluded.model_number,
        marketplace = excluded.marketplace, created_by = excluded.created_by, product_name = excluded.product_name,
        item_highlight = excluded.item_highlight, product_description = excluded.product_description,
        feature_bullets = excluded.feature_bullets, status = excluded.status, prompt_used = excluded.prompt_used,
        reviewed_at = now(), updated_at = now();
    else
      delete from reviewed_listings where airtable_record_id = 'rv:' || r.id::text;
    end if;

    if p_status = 'pending' then
      delete from review_item_status where batch_item_id = r.id;
    else
      insert into review_item_status (batch_item_id, status, reason, created_by)
      values (r.id, p_status, case when p_status = 'returned' then nullif(btrim(coalesce(p_reason, '')), '') end, p_user)
      on conflict (batch_item_id) do update set status = excluded.status, reason = excluded.reason,
        created_by = excluded.created_by, updated_at = now();
    end if;
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('done', v_done, 'skipped', v_skip);
end
$$;

-- ---------- "Download results": the edited copy + the review status ----------
create or replace function wf2_batch_results(p_batch_id uuid)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(row_json order by pos), '[]'::jsonb)
  from (
    select coalesce(bi.input_position, 2147483647) as pos,
           jsonb_build_object(
             'model_number', bi.model_number,
             'marketplace',  m.marketplace_name,
             'status',       case bi.workflow2_status when 'GENERATED' then 'Generated'
                                                       when 'FAILED' then 'Failed' else 'Waiting' end,
             'review_status', coalesce(rs.status, 'pending'),
             'notes',        case
                               when bi.workflow2_status = 'GENERATED' and bi.ai_responses -> 'adapted_from' is not null
                                 then 'Color variant of ' || (bi.ai_responses -> 'adapted_from' ->> 'model_number') || ' (copy adapted)'
                               when bi.workflow2_status = 'FAILED' then
                                 case
                                   when bi.product_info_status = 'MISSING' then 'Not in the product catalog'
                                   when bi.ai_responses ->> 'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
                                     then 'No prompt for ' || coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category')
                                   when bi.ai_responses ->> 'last_raw' like 'SKIPPED:%'
                                     then btrim(substring(bi.ai_responses ->> 'last_raw' from 'SKIPPED:\s*(.*)$'))
                                   else 'Generation failed'
                                 end
                               when bi.workflow2_status = 'PENDING' then 'Waiting'
                               else null end,
             'category',     bi.internal_category,
             'item_type',    bi.internal_item_type,
             'product_name', review_copy(bi.id, bi.ai_responses -> 'last_parsed') ->> 'product_name',
             'item_highlight', review_copy(bi.id, bi.ai_responses -> 'last_parsed') ->> 'item_highlight',
             'product_description', coalesce(review_copy(bi.id, bi.ai_responses -> 'last_parsed') ->> 'product_description',
                                             review_copy(bi.id, bi.ai_responses -> 'last_parsed') ->> 'romance_copy'),
             'feature_bullets', coalesce(review_copy(bi.id, bi.ai_responses -> 'last_parsed') -> 'feature_bullets', '[]'::jsonb),
             'prompt_used',  case when bi.prompt_code is null then null
                                  else bi.prompt_code || ' v' || coalesce(bi.prompt_version::text, '?') end,
             'call1_status', bi.ai_responses -> 'last_selection_parsed' ->> 'status',
             'review_flags', bi.ai_responses -> 'last_selection_parsed' -> 'review_flags',
             'attributes',   bi.ai_responses -> 'last_selection_parsed' -> 'attributes',
             'collection_name', (select coalesce(nullif(c.catalog_name, ''), c.generated_name)
                                 from batch_collections c
                                 where c.batch_id = bi.batch_id and bi.model_number = any (c.members) limit 1),
             'collection_copy', (select c.collection_copy
                                 from batch_collections c
                                 where c.batch_id = bi.batch_id and bi.model_number = any (c.members) limit 1)
           ) as row_json
    from batch_items bi
    join batches b on b.id = bi.batch_id
    join marketplaces m on m.id = b.marketplace_id
    left join review_item_status rs on rs.batch_item_id = bi.id
    where bi.batch_id = p_batch_id
  ) x
$$;

-- ---------- Wholesale New Arrival export: copy from review_copy ----------
-- Patches the live function text instead of copying its 120 lines; only runs while it does not read review_copy yet.
do $$
declare d text;
begin
  select pg_get_functiondef('ci_export_generated(uuid, boolean)'::regprocedure) into d;
  if d not like '%review_copy(%' then
    d := replace(d, 'i.ai_responses -> ''last_parsed''', 'review_copy(i.id, i.ai_responses -> ''last_parsed'')');
    if d not like '%review_copy(%' then raise exception 'ci_export_generated: could not patch'; end if;
    execute d;
  end if;
end $$;

revoke all on function review_copy(uuid, jsonb), review_rows(uuid), review_set_status(uuid[], text, text, text),
  review_save_cell(uuid, text, jsonb, bigint, text, text, text, jsonb), wf2_batch_results(uuid) from public, anon, authenticated;
grant execute on function review_copy(uuid, jsonb), review_rows(uuid), review_set_status(uuid[], text, text, text),
  review_save_cell(uuid, text, jsonb, bigint, text, text, text, jsonb), wf2_batch_results(uuid) to service_role;
