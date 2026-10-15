-- =============================================================
-- 114_color_variant_followers.sql · models that differ only by color reuse one copy
--
-- When one batch holds two or more models that are the same product in different
-- colors (1111BLK-1 / 1111GRY-1), only the first one (alphabetically smallest model)
-- is generated the normal way (Call 1 + Call 2). The others, the "followers", wait
-- for it, then get ONE adaptation call: the approved copy of the first model plus
-- the follower's own facts -> the same copy with the color-dependent wording changed.
-- Wholesale also gets its picked color attribute re-picked for the follower's color.
--
-- Who counts as a follower (wf2_link_color_followers). All must hold, against the
-- primary of the cluster:
--   * same variant_group_key (sql/73: same collection + same setup size, >= 2 colors)
--   * same category, item type, mapping set and template (so the same prompt applies)
--   * a different, non-empty fabric_color
--   * model numbers differ in ONE short region (<= 5 chars), i.e. 9734BK-1 / 9734CH-1,
--     2220-4 / 2220DBR-4; not 8548*6SC15ACLA / 8548BE*6SC15ACLA2 (a second edit)
--   * same description and same fabric_type
--   * same features once each product's own color words are removed from them
--     (otherwise a leather/fabric pair, which the catalog also files as "color
--     variants", would get the wrong material in its copy)
-- Anything that fails a rule is simply generated on its own, as before.
--
-- A follower whose primary FAILS or comes back review_required is released
-- (wf2_release_followers) and generated on its own, so a bad primary never drags
-- the others down.
-- =============================================================

alter table batch_items
  add column if not exists follows_item_id uuid references batch_items(id) on delete set null;

create index if not exists batch_items_follows_idx on batch_items (follows_item_id) where follows_item_id is not null;

-- Model numbers differ in one short region: strip the common prefix and suffix, what is
-- left on each side is the color code (or nothing).
create or replace function _model_color_edit_ok(a text, b text)
returns boolean
language plpgsql
immutable
as $$
declare
  x text := lower(coalesce(a, ''));
  y text := lower(coalesce(b, ''));
  lx int := length(x);
  ly int := length(y);
  pre int := 0;
  suf int := 0;
begin
  if x = '' or y = '' or x = y then return false; end if;
  while pre < least(lx, ly) and substr(x, pre + 1, 1) = substr(y, pre + 1, 1) loop pre := pre + 1; end loop;
  while suf < least(lx, ly) - pre and substr(x, lx - suf, 1) = substr(y, ly - suf, 1) loop suf := suf + 1; end loop;
  return (lx - pre - suf) <= 5 and (ly - pre - suf) <= 5;
end;
$$;

-- Features with the product's own color words taken out, sorted, so two color variants
-- compare equal when only the color wording differs.
create or replace function _features_without_color(f text[], c text)
returns text
language sql
immutable
as $$
  select coalesce((
    select string_agg(x, '|' order by x) from (
      select regexp_replace(
               lower(btrim(e)),
               (select coalesce(nullif(string_agg(t, '|'), ''), '(?!)')
                  from regexp_split_to_table(lower(coalesce(c, '')), '[^a-z]+') t
                 where length(t) >= 3),
               '', 'g') as x
      from unnest(coalesce(f, '{}')) e
    ) q), '')
$$;

create or replace function wf2_link_color_followers(p_batch_id uuid)
returns jsonb
language plpgsql
as $$
declare
  r        record;
  v_n      int;
  v_total  int := 0;
  v_groups int := 0;
begin
  for r in
    select bi.id
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and p.variant_group_key is not null
      and nullif(btrim(coalesce(p.fabric_color, '')), '') is not null
    order by bi.model_number
  loop
    -- already claimed as somebody's follower
    if exists (select 1 from batch_items x where x.id = r.id and x.follows_item_id is not null) then
      continue;
    end if;

    update batch_items f
       set follows_item_id = r.id
      from product_info_master fp, batch_items pbi, product_info_master pp
     where f.batch_id = p_batch_id
       and f.id <> r.id
       and f.workflow2_status = 'PENDING'
       and f.follows_item_id is null
       and pbi.id = r.id
       and fp.id = f.product_id
       and pp.id = pbi.product_id
       and fp.variant_group_key = pp.variant_group_key
       and f.internal_category  is not distinct from pbi.internal_category
       and f.internal_item_type is not distinct from pbi.internal_item_type
       and f.mapping_set_id     is not distinct from pbi.mapping_set_id
       and f.template_version_id is not distinct from pbi.template_version_id
       and nullif(btrim(coalesce(fp.fabric_color, '')), '') is not null
       and lower(btrim(fp.fabric_color)) <> lower(btrim(pp.fabric_color))
       and _model_color_edit_ok(f.model_number, pbi.model_number)
       and lower(btrim(coalesce(fp.description, ''))) = lower(btrim(coalesce(pp.description, '')))
       and lower(btrim(coalesce(fp.fabric_type, ''))) = lower(btrim(coalesce(pp.fabric_type, '')))
       and _features_without_color(fp.features, fp.fabric_color)
         = _features_without_color(pp.features, pp.fabric_color);
    get diagnostics v_n = row_count;
    if v_n > 0 then
      v_total := v_total + v_n;
      v_groups := v_groups + 1;
    end if;
  end loop;

  return jsonb_build_object('groups', v_groups, 'followers', v_total);
end;
$$;

-- A follower goes back to the normal path when its primary cannot serve as the source.
create or replace function wf2_release_followers(p_batch_id uuid)
returns integer
language plpgsql
as $$
declare
  v_n int;
begin
  update batch_items f
     set follows_item_id = null,
         ai_responses = coalesce(f.ai_responses, '{}'::jsonb)
                        || jsonb_build_object('follow_released', pr.model_number),
         updated_at = now()
    from batch_items pr
   where f.batch_id = p_batch_id
     and f.workflow2_status = 'PENDING'
     and pr.id = f.follows_item_id
     and (
           pr.workflow2_status not in ('PENDING', 'GENERATED')
        or (pr.workflow2_status = 'GENERATED'
            and pr.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required')
     );
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- One follower back to the normal path (its adaptation call failed).
create or replace function wf2_unlink_follower(p_batch_item_id uuid, p_reason text default null)
returns void
language sql
as $$
  update batch_items
     set follows_item_id = null,
         ai_responses = coalesce(ai_responses, '{}'::jsonb)
                        || jsonb_build_object('follow_released', coalesce(p_reason, 'adaptation failed')),
         updated_at = now()
   where id = p_batch_item_id;
$$;

-- What the follower's result was built from (shown in the Payload Viewer / item detail).
create or replace function wf2_note_follower(p_batch_item_id uuid, p_info jsonb)
returns void
language sql
as $$
  update batch_items
     set ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_build_object('adapted_from', p_info),
         updated_at = now()
   where id = p_batch_item_id;
$$;

revoke all on function wf2_link_color_followers(uuid), wf2_release_followers(uuid),
  wf2_unlink_follower(uuid, text), wf2_note_follower(uuid, jsonb) from public, anon, authenticated;
grant execute on function wf2_link_color_followers(uuid), wf2_release_followers(uuid),
  wf2_unlink_follower(uuid, text), wf2_note_follower(uuid, jsonb) to service_role;

-- -------------------------------------------------------------
-- wf2_next_items: new p_followers flag (default false = today's behavior, minus the
-- followers that wait for their primary) and a 'follows' block on follower rows.
-- -------------------------------------------------------------
drop function if exists wf2_next_items(uuid, integer);

CREATE OR REPLACE FUNCTION public.wf2_next_items(p_batch_id uuid, p_limit integer DEFAULT 5, p_followers boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_result jsonb;
  v_marketplace_code text;
  v_marketplace_id   uuid;
begin
  select m.id, m.marketplace_code into v_marketplace_id, v_marketplace_code
  from batches b join marketplaces m on m.id = b.marketplace_id
  where b.id = p_batch_id;

  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id,
           bi.template_version_id, bi.selection_result,
           bi.follows_item_id,
           p.internal_category, p.internal_item_type, p.collection_name
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
      -- Normal pass: everything that is not waiting on another model. Follower pass:
      -- only the color-variant followers whose primary has already been generated.
      and (
        (not p_followers and bi.follows_item_id is null)
        or (p_followers and bi.follows_item_id is not null and exists (
              select 1 from batch_items pr
              where pr.id = bi.follows_item_id and pr.workflow2_status = 'GENERATED'))
      )
    order by bi.created_at
    limit p_limit
  ),
  -- The marketplace-specific collection name Call 1 should use, resolved
  -- once per item against this batch's own marketplace. Only a confirmed
  -- (final_name) row counts as a real name - see the header note above.
  mkt_coll as (
    select pk.id as item_id,
           coalesce(cmn.final_name, '【collection name placeholder】') as marketplace_collection_name
    from picked pk
    left join collection_marketplace_names cmn
           on cmn.collection_name = pk.collection_name
          and cmn.marketplace_id = v_marketplace_id
          and cmn.final_name is not null
  ),
  rules as (
    select pk.id as item_id,
           r.rule_id, r.target_sheet, r.target_field_key, r.target_field_instance,
           r.output_path, r.prompt_version_id,
           mf.id as marketplace_field_id, mf.display_name
    from picked pk
    cross join lateral effective_mapping_rules(pk.mapping_set_id) r
    left join marketplace_fields mf
           on mf.template_version_id = pk.template_version_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  ),
  chosen as (
    select pk.id as item_id,
           coalesce(
             resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'WRITE'),
             (select rr.prompt_version_id from rules rr where rr.item_id = pk.id and rr.prompt_version_id is not null limit 1)
           ) as write_prompt_version_id,
           resolve_prompt_version(v_marketplace_code, pk.internal_category, pk.internal_item_type, 'SELECT')
             as select_prompt_version_id
    from picked pk
  ),
  write_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           pv.validation_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.write_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  select_prompt as (
    select ch.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config,
           prompt_scope_label(pv.id) as scope_label
    from chosen ch
    join prompt_versions pv on pv.id = ch.select_prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  write_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(
                     to_jsonb(v) || jsonb_build_object('marketplace_collection_name', to_jsonb(mc.marketplace_collection_name))
                   ) e
              where e.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(wp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join write_prompt wp on wp.item_id = pk.id
    left join mkt_coll mc on mc.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  ),
  -- Deliberately separate from write_facts, not a union: the SELECT
  -- prompt's own whitelist is the sole gate on what raw Product Truth the
  -- Content Planner sees.
  select_facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(
                     to_jsonb(v) || jsonb_build_object('marketplace_collection_name', to_jsonb(mc.marketplace_collection_name))
                   ) e
              where e.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(sp.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join select_prompt sp on sp.item_id = pk.id
    left join mkt_coll mc on mc.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'category',        pk.internal_category,
           'selection_result', pk.selection_result,
           'item_type',       pk.internal_item_type,
           'write_prompt', jsonb_build_object(
             'prompt_version_id', wp.prompt_version_id,
             'prompt_code',       wp.prompt_code,
             'version',           wp.version,
             'system_prompt',     wp.system_prompt,
             'user_template',     wp.user_template,
             'input_schema',      wp.input_schema,
             'output_schema',     wp.output_schema,
             'model_config',      wp.model_config,
             'validation_config', coalesce(wp.validation_config, '{}'::jsonb),
             'applies_to',        wp.scope_label
           ),
           'select_prompt', case when sp.prompt_version_id is null then null else jsonb_build_object(
             'prompt_version_id', sp.prompt_version_id,
             'prompt_code',       sp.prompt_code,
             'version',           sp.version,
             'system_prompt',     sp.system_prompt,
             'user_template',     sp.user_template,
             'input_schema',      sp.input_schema,
             'output_schema',     sp.output_schema,
             'model_config',      sp.model_config,
             'applies_to',        sp.scope_label
           ) end,
           'follows', case when pk.follows_item_id is null then null else (
             select jsonb_build_object(
                      'model_number', pr.model_number,
                      'color',        pp.fabric_color,
                      'own_color',    own.fabric_color,
                      'copy',         pr.ai_responses -> 'last_parsed',
                      'plan',         pr.ai_responses -> 'last_selection_parsed',
                      'plan_prompt_version_id', pr.selection_prompt_version_id)
             from batch_items pr
             join product_info_master pp  on pp.id  = pr.product_id
             join product_info_master own on own.id = pk.product_id
             where pr.id = pk.follows_item_id) end,
           'facts',      wf.fact_payload,
           'attributes', wf.attribute_payload,
           'select_facts',      coalesce(sf.fact_payload, '{}'::jsonb),
           'select_attributes', coalesce(sf.attribute_payload, '{}'::jsonb),
           'image_url', (
             select a.source_url
             from product_assets a
             where a.product_id = pk.product_id
               and a.status = 'ACTIVE'
               and a.source_url is not null
             order by
               case
                 when lower(split_part(a.source_url, '/', -1))
                      = lower(pk.model_number) || '.jpg'            then 1
                 when lower(a.source_url) like '%\_nobg\_front%'    then 2
                 when lower(a.source_url) like '%\_front%'          then 3
                 when lower(a.source_url) like '%swatch%'           then 90
                 when split_part(a.source_url, '/', -1) ~ '^[0-9a-f]{20,}\.'  then 95
                 else 50
               end,
               a.sequence_no
             limit 1
           ),
           -- A key only counts as "has a fact" when its value is non-null
           -- and not one of the empty placeholders a NOT NULL DEFAULT
           -- column can produce ('[]' / '{}' / '""') - see header note.
           'has_required_facts', coalesce((
             select bool_or(
               ((wf.fact_payload -> req) is not null
                 and wf.fact_payload -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
               or
               ((wf.attribute_payload -> req) is not null
                 and wf.attribute_payload -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
             )
             from jsonb_array_elements_text(
                    coalesce(wp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ), true),
           'select_has_required_facts', case when sp.prompt_version_id is null then null else coalesce((
             select bool_or(
               (((coalesce(sf.fact_payload, '{}'::jsonb)) -> req) is not null
                 and (coalesce(sf.fact_payload, '{}'::jsonb)) -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
               or
               (((coalesce(sf.attribute_payload, '{}'::jsonb)) -> req) is not null
                 and (coalesce(sf.attribute_payload, '{}'::jsonb)) -> req not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb))
             )
             from jsonb_array_elements_text(
                    coalesce(sp.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ), true) end,
           'rules', (
             select jsonb_agg(jsonb_build_object(
                      'rule_id',              rr.rule_id,
                      'output_path',          rr.output_path,
                      'target_sheet',         rr.target_sheet,
                      'target_field_key',     rr.target_field_key,
                      'target_field_instance',rr.target_field_instance,
                      'marketplace_field_id', rr.marketplace_field_id,
                      'display_name',         rr.display_name
                    ) order by rr.target_field_instance)
             from rules rr where rr.item_id = pk.id
           )
         ))
  into v_result
  from picked pk
  join write_prompt wp on wp.item_id = pk.id
  join write_facts  wf on wf.item_id = pk.id
  left join select_prompt sp on sp.item_id = pk.id
  left join select_facts  sf on sf.item_id = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$function$;

revoke all on function wf2_next_items(uuid, integer, boolean) from public, anon, authenticated;
grant execute on function wf2_next_items(uuid, integer, boolean) to service_role;

-- wf2_batch_status / wf2_item_detail: expose the follow relationship
CREATE OR REPLACE FUNCTION public.wf2_batch_status(p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  select jsonb_build_object(
    'batch_id',   b.id,
    'batch_code', b.batch_code,
    'status',     b.status,
    'stage',      b.current_stage,
    'total',      (select count(*) from batch_items i where i.batch_id = b.id),
    'generated',  (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'GENERATED'),
    'failed',     (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'FAILED'),
    'pending',    (select count(*) from batch_items i where i.batch_id = b.id and i.workflow2_status = 'PENDING'),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'model_number', i.model_number,
        'status',       i.workflow2_status,
        'selection',    i.selection_result,
        'follows',      (select pr.model_number from batch_items pr where pr.id = i.follows_item_id),
        'adapted_from', i.ai_responses -> 'adapted_from' ->> 'model_number',
        'product_name', (
          select v.export_text
          from batch_field_values v
          join marketplace_fields f on f.id = v.marketplace_field_id
          where v.batch_item_id = i.id and f.field_key = 'core::productName'
          limit 1
        ),
        'note', case
          when i.product_info_status = 'MISSING'
            then 'Not in the product catalog'
          when i.ai_responses->>'fail_reason' = 'NO_MAPPING_FOR_CATEGORY'
            then 'No prompt yet for ' || coalesce(i.internal_category || ' | ' || i.internal_item_type, 'this category')
          when i.workflow2_status = 'FAILED'  then 'Generation failed'
          when i.workflow2_status = 'PENDING' and i.follows_item_id is not null
            then 'Waiting for ' || (select pr.model_number from batch_items pr where pr.id = i.follows_item_id)
          when i.workflow2_status = 'PENDING' then 'Waiting'
          when i.workflow2_status = 'GENERATED' and i.ai_responses -> 'adapted_from' is not null
            then 'Color variant of ' || (i.ai_responses -> 'adapted_from' ->> 'model_number') || ' (copy adapted)'
          else null
        end
      ) order by i.created_at)
      from batch_items i where i.batch_id = b.id
    ), '[]'::jsonb)
  )
  from batches b
  where b.id = p_batch_id;
$function$;

CREATE OR REPLACE FUNCTION public.wf2_item_detail(p_batch_id uuid, p_model_number text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  select jsonb_build_object(
    'batch_item_id',     bi.id,
    'batch_code',        b.batch_code,
    'model_number',      bi.model_number,
    'status',            bi.workflow2_status,
    'selection_result',  bi.selection_result,
    'category',          bi.internal_category,
    'item_type',         bi.internal_item_type,
    'prompt_code',       bi.prompt_code,
    'prompt_version',    bi.prompt_version,
    'sent_system_prompt', bi.ai_responses->>'sent_system_prompt',
    'sent_user_message',  bi.ai_responses->>'sent_user_message',
    'model_config',        bi.ai_responses->'last_model_config',
    'raw_response',        bi.ai_responses->>'last_raw',
    'parsed_response',     bi.ai_responses->'last_parsed',
    'called_at',            bi.ai_responses->>'last_called_at',
    'selection_prompt_code',        bi.selection_prompt_code,
    'selection_prompt_version',     bi.selection_prompt_version,
    'selection_sent_system_prompt', bi.ai_responses->>'last_selection_sent_system',
    'selection_sent_user_message',  bi.ai_responses->>'last_selection_sent_user',
    'selection_model_config',       bi.ai_responses->'last_selection_model_config',
    'selection_raw_response',       bi.ai_responses->>'last_selection_raw',
    'selection_parsed_response',    bi.ai_responses->'last_selection_parsed',
    'adapted_from',                 bi.ai_responses->'adapted_from',
    'field_values', coalesce((
      select jsonb_agg(jsonb_build_object(
        'field_key',    mf.field_key,
        'instance',     v.field_instance,
        'system_value', v.system_value,
        'final_value',  v.export_text,
        'overridden',   v.override_value is not null
      ) order by mf.field_key, v.field_instance)
      from batch_field_values v
      join marketplace_fields mf on mf.id = v.marketplace_field_id
      where v.batch_item_id = bi.id
    ), '[]'::jsonb)
  )
  from batch_items bi
  join batches b on b.id = bi.batch_id
  where bi.batch_id = p_batch_id and bi.model_number = p_model_number
  limit 1;
$function$;
