-- =============================================================
-- 51_batch_items_prompt_tracking.sql · batch_items records which prompt
-- version actually produced its content, unconditionally
--
-- Before this, the only place prompt_version_id landed was
-- batch_field_values.prompt_version_id — and that table only gets rows
-- when effective_mapping_rules() finds something, i.e. only when a
-- mapping_set + template_version already exist for that marketplace +
-- category. Today that's WFAIR_ACCENT_CHAIR alone. Every other generation
-- (which is most of them) left no stored link at all between "this content"
-- and "the prompt version that wrote it" — the only way to reconstruct it
-- was cross-referencing ai_responses.last_called_at against
-- prompt_versions.activated_at/retired_at windows, which works but isn't a
-- real join and breaks down under back-to-back republishes.
--
-- This is foundational for any future "which prompt version, on which
-- product, drove which sales" analysis (sales data itself isn't tracked
-- here yet — this only closes the prompt-attribution half of that gap).
-- Once a batch_item is generated without this recorded, the link is gone
-- for good, so this should land before more volume gets generated.
--
-- Denormalizes prompt_code + version alongside the prompt_version_id FK
-- (per request) rather than relying on a join alone — a snapshot that
-- reads directly off batch_items without touching prompt_versions.
-- =============================================================

alter table batch_items
  add column if not exists prompt_version_id uuid references prompt_versions(id),
  add column if not exists prompt_code text,
  add column if not exists prompt_version integer;

comment on column batch_items.prompt_version_id is
  'FK to the exact prompt_versions row that produced this item''s last generated content. Set unconditionally by wf2_write_result(), independent of whether mapping_rules exist for this marketplace/category.';
comment on column batch_items.prompt_code is
  'Denormalized snapshot of prompt_versions.prompt_code at generation time, so this survives being read without a join.';
comment on column batch_items.prompt_version is
  'Denormalized snapshot of prompt_versions.version at generation time.';

-- Old 5-arg signature is replaced outright, not overloaded — a 6th
-- parameter changes the signature Postgres identifies the function by, so
-- CREATE OR REPLACE alone would leave the old 5-arg version callable
-- alongside this one. Drop it explicitly so there is exactly one
-- wf2_write_result from here on; both call sites (listing-api,
-- scripts/test_wf2_generate.ps1) are updated in the same change to always
-- pass the new argument.
drop function if exists wf2_write_result(uuid, text, jsonb, text, text);

create or replace function wf2_write_result(
  p_batch_item_id uuid,
  p_raw_text text,
  p_parsed jsonb,
  p_sent_system text default null,
  p_sent_user text default null,
  p_prompt_version_id uuid default null
) returns integer
language plpgsql
as $$
declare
  v_written      int := 0;
  v_item         record;
  v_rule         record;
  v_value        jsonb;
  v_text         text;
  v_path         text;
  v_key          text;
  v_idx          int;
  v_prompt_code  text;
  v_prompt_ver   int;
begin
  select bi.*, bi.mapping_set_id as ms_id, bi.template_version_id as tv_id
    into v_item
  from batch_items bi where bi.id = p_batch_item_id;
  if not found then
    raise exception 'batch_item not found: %', p_batch_item_id;
  end if;

  if p_prompt_version_id is not null then
    select prompt_code, version into v_prompt_code, v_prompt_ver
    from prompt_versions where id = p_prompt_version_id;
  end if;

  update batch_items set
    ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'last_raw',           p_raw_text,
      'last_parsed',        p_parsed,
      'last_called_at',     now(),
      'sent_system_prompt', p_sent_system,
      'sent_user_message',  p_sent_user
    )),
    prompt_version_id = coalesce(p_prompt_version_id, batch_items.prompt_version_id),
    prompt_code       = coalesce(v_prompt_code,        batch_items.prompt_code),
    prompt_version    = coalesce(v_prompt_ver,          batch_items.prompt_version),
    workflow2_status = case when p_parsed is null then 'FAILED' else 'GENERATED' end,
    updated_at = now()
  where id = p_batch_item_id;

  if p_parsed is null then
    return 0;
  end if;

  for v_rule in
    select r.rule_id, r.output_path, r.target_sheet,
           r.target_field_key, r.target_field_instance,
           r.prompt_version_id,
           mf.id as marketplace_field_id
    from effective_mapping_rules(v_item.ms_id) r
    left join marketplace_fields mf
           on mf.template_version_id = v_item.tv_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  loop
    if v_rule.marketplace_field_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'MAPPING_TARGET_NOT_IN_TEMPLATE', 'WARNING',
              format('Mapping target %s[%s] does not exist in this template.',
                     v_rule.target_field_key, v_rule.target_field_instance));
      continue;
    end if;

    v_path := v_rule.output_path;
    if v_path is null then continue; end if;
    v_path := regexp_replace(v_path, '^\$\.', '');

    if v_path ~ '\[\d+\]$' then
      v_key := regexp_replace(v_path, '\[\d+\]$', '');
      v_idx := (regexp_match(v_path, '\[(\d+)\]$'))[1]::int;
      v_value := p_parsed -> v_key -> v_idx;
    else
      v_key := v_path;
      v_value := p_parsed -> v_key;
    end if;

    if v_value is null or v_value = 'null'::jsonb then
      continue;
    end if;

    v_text := case jsonb_typeof(v_value)
                when 'string' then v_value #>> '{}'
                when 'array'  then (
                  select string_agg(
                           case when jsonb_typeof(e) = 'string' then e #>> '{}' else e::text end,
                           E'\n\n'
                         )
                  from jsonb_array_elements(v_value) e
                )
                when 'null'   then null
                else v_value #>> '{}'
              end;

    if v_text is null or btrim(v_text) = '' then
      continue;
    end if;

    insert into batch_field_values (
      batch_item_id, marketplace_field_id, mapping_rule_id,
      sheet_key, row_index, field_instance, value_type,
      prompt_version_id, system_value, final_value, export_text, qa_status
    ) values (
      p_batch_item_id, v_rule.marketplace_field_id, v_rule.rule_id,
      coalesce(v_rule.target_sheet, 'PRIMARY'), 1, v_rule.target_field_instance, 'TEXT',
      v_rule.prompt_version_id, v_value, to_jsonb(v_text), v_text, 'PASS'
    )
    on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id)
    do update set
      system_value      = excluded.system_value,
      final_value        = case when batch_field_values.override_value is not null
                               then batch_field_values.final_value
                               else excluded.final_value end,
      export_text        = case when batch_field_values.override_value is not null
                               then batch_field_values.export_text
                               else excluded.export_text end,
      mapping_rule_id    = excluded.mapping_rule_id,
      prompt_version_id  = excluded.prompt_version_id,
      updated_at         = now();

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;

grant execute on function wf2_write_result(uuid, text, jsonb, text, text, uuid) to service_role;
