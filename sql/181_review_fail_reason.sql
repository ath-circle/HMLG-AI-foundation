-- =============================================================
-- 181_review_fail_reason.sql · a failed model says why, in a few words
--
-- review_rows (sql/149) already gave a note for a few failures; the most common ones (a field that could not be written: its facts are empty,
-- no photo, an answer that could not be read) were all "Generation failed". review_fail_reason(item) now reads the stored text and returns
--   {code, note}   code: no_product | no_prompt | no_facts | no_plan | no_photo | bad_answer | ai_error | field_error | skipped | failed
--                  note: the short English detail (a field error carries the field: "feature_bullets: required facts are empty")
-- The page turns the code into a plain sentence in the user's language and keeps the note as the tooltip.
-- review_rows returns it as `fail` (and still as `note`, as before).
-- =============================================================

create or replace function review_fail_reason(bi batch_items)
returns jsonb
language plpgsql
stable
as $$
declare
  raw text := coalesce(bi.ai_responses ->> 'last_raw', '');
  det text;
  m   text[];
begin
  if bi.product_info_status = 'MISSING' then
    return jsonb_build_object('code', 'no_product', 'note', 'Not in the product catalog');
  end if;
  if bi.ai_responses ->> 'fail_reason' = 'NO_MAPPING_FOR_CATEGORY' then
    return jsonb_build_object('code', 'no_prompt',
      'note', 'No prompt for ' || coalesce(bi.internal_category || ' | ' || bi.internal_item_type, 'this category'));
  end if;
  if raw like 'SKIPPED:%' then
    det := btrim(substring(raw from 'SKIPPED:\s*(.*)$'));
    return jsonb_build_object('code',
      case when det ilike '%required product facts%' or det ilike '%facts%empty%' then 'no_facts'
           when det ilike '%content plan%' then 'no_plan'
           else 'skipped' end, 'note', det);
  end if;
  -- written field by field: every field that failed has a "### <field>" section followed by "ERROR: <why>"
  m := regexp_match(raw, E'### ([A-Za-z0-9_]+)\nERROR: ([^\n]*)');
  if m is not null then
    return jsonb_build_object('code',
      case when m[2] ilike '%facts%empty%' then 'no_facts'
           when m[2] ilike '%photo%' then 'no_photo'
           when m[2] ilike '%could not be read%' then 'bad_answer'
           else 'field_error' end,
      'note', m[1] || ': ' || left(m[2], 160));
  end if;
  if raw ilike 'Error:%' then
    return jsonb_build_object('code', 'ai_error', 'note', left(regexp_replace(raw, E'\\s+', ' ', 'g'), 160));
  end if;
  -- older failures kept only a timestamp: nothing says why
  return jsonb_build_object('code', case when coalesce(bi.ai_responses, '{}'::jsonb) - 'surfaced_at' = '{}'::jsonb then 'unknown' else 'failed' end,
                            'note', case when coalesce(bi.ai_responses, '{}'::jsonb) - 'surfaced_at' = '{}'::jsonb then 'No reason was recorded' else 'Generation failed' end);
end
$$;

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
             'fail',          case when bi.workflow2_status = 'FAILED' then review_fail_reason(bi) end,
             'note',          case
                                when bi.workflow2_status = 'FAILED' then review_fail_reason(bi) ->> 'note'
                                when bi.workflow2_status = 'GENERATED' and bi.ai_responses -> 'adapted_from' is not null
                                  then 'Color variant of ' || (bi.ai_responses -> 'adapted_from' ->> 'model_number')
                                else null end,
             'review_status', coalesce(rs.status, 'pending'),
             'review_reason', rs.reason,
             'review_by',     rs.created_by,
             'photo_key',     r2_photo_key(bi.model_number),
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

revoke all on function review_fail_reason(batch_items), review_rows(uuid) from public, anon, authenticated;
grant execute on function review_fail_reason(batch_items), review_rows(uuid) to service_role;
