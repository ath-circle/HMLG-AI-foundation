-- =============================================================
-- 12_workflow2.sql · Workflow 2（AI 生成）的服务端函数
--
-- 设计原则：DB 逻辑留在 DB 里，Edge Function 只做 HTTP 编排。
-- 这样带来三个好处：
--   1. 事实白名单过滤在 SQL 里完成，additional_product_info.pi_extra
--      那类内部制造数据结构上不可能泄漏给 LLM（不靠调用方自觉）
--   2. 这些函数可以用现成的 PowerShell 工具直接测，不用先部署 Edge Function
--   3. Edge Function 只需 3 个 RPC 调用，没有多余往返
--
-- 三个函数对应生成流程的三个阶段：
--   wf2_prepare_batch  建批次 + 建条目 + 解析类目/模板/映射集
--   wf2_next_items     取待生成条目（含白名单事实 + prompt + 规则）
--   wf2_write_result   把一次 LLM 返回按 output_path 扇出成多行字段值
-- =============================================================

-- -------------------------------------------------------------
-- 0) 新增来源类型 MANUAL_INPUT
--    batch_items.source_record_id 是 NOT NULL——这套 schema 要求每个批次条目
--    都能追溯到一条源记录、再追溯到一个源文件。Airtable 里手工粘贴型号
--    同样是一次真实的输入事件，应该如实登记，而不是把约束放宽绕过去。
-- -------------------------------------------------------------
alter table source_files drop constraint if exists ck_source_files_type;
alter table source_files add constraint ck_source_files_type
  check (source_type = any (array[
    'WEBSITE_EXPORT','CATALOG_MODEL','CATALOG_MASTER',
    'PRODUCT_INFO','NEW_ARRIVAL','MARKETPLACE_TEMPLATE',
    'MANUAL_INPUT'
  ]));


-- -------------------------------------------------------------
-- 1) wf2_prepare_batch
--    从 Airtable 传来的型号清单建批次。幂等：同 batch_code 重复调用不会重复建条目。
-- -------------------------------------------------------------
create or replace function wf2_prepare_batch(
  p_batch_code       text,
  p_marketplace_code text,
  p_model_numbers    text[]
) returns uuid
language plpgsql
as $$
declare
  v_marketplace_id   uuid;
  v_batch_id         uuid;
  v_source_file_id   uuid;
begin
  select id into v_marketplace_id
  from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'marketplace 不存在: %', p_marketplace_code;
  end if;

  -- 把这次「Airtable 粘贴型号」登记成一个源文件，保住溯源链完整。
  -- file_hash 用 batch_code，天然幂等。
  insert into source_files (source_type, file_name, file_hash, status, metadata)
  values ('MANUAL_INPUT', p_batch_code, p_batch_code, 'PARSED',
          jsonb_build_object('origin', 'AIRTABLE', 'batch_code', p_batch_code))
  on conflict (file_hash) do update set updated_at = now()
  returning id into v_source_file_id;

  -- 批次本身幂等
  insert into batches (batch_code, batch_type, marketplace_id, status, current_stage, config_snapshot)
  values (p_batch_code, 'NEW_LISTING', v_marketplace_id, 'IN_PROGRESS', 'WF2_GENERATE',
          jsonb_build_object('source', 'AIRTABLE'))
  on conflict (batch_code) do update set
    current_stage = 'WF2_GENERATE',
    status        = 'IN_PROGRESS',
    updated_at    = now()
  returning id into v_batch_id;

  -- 条目：只插入这个批次里还没有的型号。
  -- 注意不能靠 uk_bi 去重——它是 (batch_id, source_record_id)，
  -- 而 Airtable 手工粘贴的型号没有 source_record，该列为 NULL，
  -- 而 Postgres 的唯一约束不约束多个 NULL。所以显式 not exists。
  with new_models as (
    select distinct mn.model_number
    from unnest(p_model_numbers) as mn(model_number)
    where mn.model_number is not null and btrim(mn.model_number) <> ''
      and not exists (
        select 1 from batch_items bi
        where bi.batch_id = v_batch_id and bi.model_number = mn.model_number
      )
  ),
  ins_records as (
    insert into source_records (source_file_id, model_number, record_type, raw_payload)
    select v_source_file_id, nm.model_number, 'MANUAL_MODEL_INPUT',
           jsonb_build_object('model_number', nm.model_number, 'entered_via', 'AIRTABLE')
    from new_models nm
    returning id, model_number
  )
  insert into batch_items (
    batch_id, source_record_id, model_number, product_id, product_data_version,
    item_role, internal_category_code, marketplace_category_id,
    template_version_id, mapping_set_id,
    product_info_status, attribute_status,
    workflow1_status, workflow2_status
  )
  select
    v_batch_id,
    ir.id,
    ir.model_number,
    p.id,
    p.data_version,
    p.mbs_type,
    p.internal_category_code,
    mc.id,
    tv.id,
    -- Specific Category > All：优先取挂在该类目下的映射集，
    -- 没有就退回 marketplace_category_id 为 NULL 的通用集
    coalesce(ms_cat.id, ms_all.id),
    case when p.id is not null then 'FOUND' else 'MISSING' end,
    case when exists (select 1 from product_attributes a where a.product_id = p.id)
         then 'FOUND' else 'MISSING' end,
    'VALIDATED',
    -- Situation 2：型号在 product_info_master 里不存在，直接判失败，绝不发给 LLM
    case when p.id is null then 'FAILED' else 'PENDING' end
  from ins_records ir
  left join product_info_master p
         on p.model_number = ir.model_number
  left join marketplace_categories mc
         on mc.marketplace_id = v_marketplace_id
        and mc.internal_category_code = p.internal_category_code
        and mc.active
  left join template_versions tv
         on tv.marketplace_id = v_marketplace_id
        and tv.status = 'ACTIVE'
  left join mapping_sets ms_cat
         on ms_cat.marketplace_id = v_marketplace_id
        and ms_cat.marketplace_category_id = mc.id
        and ms_cat.status = 'ACTIVE'
  left join mapping_sets ms_all
         on ms_all.marketplace_id = v_marketplace_id
        and ms_all.marketplace_category_id is null
        and ms_all.status = 'ACTIVE';

  update batches set
    item_count  = (select count(*) from batch_items where batch_id = v_batch_id),
    error_count = (select count(*) from batch_items
                   where batch_id = v_batch_id and workflow2_status = 'FAILED'),
    updated_at  = now()
  where id = v_batch_id;

  return v_batch_id;
end;
$$;


-- -------------------------------------------------------------
-- 2) wf2_next_items
--    取出待生成条目。每条返回：白名单事实 + prompt + 该条目要填的字段规则。
--    p_limit 让调用方分批推进——Edge Function 有墙钟上限，
--    一次调用不可能串行跑完几十个 LLM 请求。
-- -------------------------------------------------------------
create or replace function wf2_next_items(
  p_batch_id uuid,
  p_limit    int default 5
) returns jsonb
language plpgsql
stable
as $$
declare
  v_result jsonb;
begin
  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id, bi.template_version_id
    from batch_items bi
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ),
  -- 该条目所有 AI 生成规则（含从父映射集继承来的）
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
  -- 每个条目用到的 prompt（正常情况下同批规则共享同一个）
  prompt as (
    select distinct on (rr.item_id)
           rr.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           -- ★ 拼装在这里做，不落库。system_prompt 与 optimization_preferences
           --   各自是一列、各自唯一真相；发给模型的整段在使用时才合成，
           --   所以不存在「改了原料忘了更新拼装产物」这种不一致。
           --   走 assemble_system_message() 而不是就地 concat——
           --   Airtable 的 Live Info 预览调的是同一个函数，
           --   只有一份实现，预览才不会和真发的内容漂移。
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config
    from rules rr
    join prompt_versions pv on pv.id = rr.prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  -- ★ 事实白名单：只有 input_schema.fact_whitelist 里列出的键会被取出。
  --   additional_product_info / internal_only_info 一律不在名单内，
  --   所以 pi_extra 里的 weight_capacity_seat=4LBS、fabric_content=1
  --   这类已知错误值在结构上就到不了模型面前。
  facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join prompt pr on pr.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'prompt', jsonb_build_object(
             'prompt_version_id', pr.prompt_version_id,
             'prompt_code',       pr.prompt_code,
             'version',           pr.version,
             'system_prompt',     pr.system_prompt,
             'user_template',     pr.user_template,
             'output_schema',     pr.output_schema,
             'model_config',      pr.model_config
           ),
           'facts',      f.fact_payload,
           'attributes', f.attribute_payload,
           -- Situation 3：required_any_of 里的字段全为空 => 信息不足，不该发给 LLM
           'has_required_facts', (
             select bool_or(f.fact_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(pr.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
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
  join prompt pr on pr.item_id = pk.id
  join facts  f  on f.item_id  = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;


-- -------------------------------------------------------------
-- 3) wf2_write_result
--    把一次 LLM 调用的结果，按每条规则的 output_path 扇出成多行 batch_field_values。
--    这是「一次调用保证定位一致」和「字段粒度可复核/可覆盖」两者兼得的落点。
--    p_parsed 为 null 表示解析失败（重试后仍失败）。
-- -------------------------------------------------------------
create or replace function wf2_write_result(
  p_batch_item_id uuid,
  p_raw_text      text,
  p_parsed        jsonb
) returns int
language plpgsql
as $$
declare
  v_written  int := 0;
  v_item     record;
  v_rule     record;
  v_value    jsonb;
  v_text     text;
  v_path     text;
  v_key      text;
  v_idx      int;
begin
  select bi.*, bi.mapping_set_id as ms_id, bi.template_version_id as tv_id
    into v_item
  from batch_items bi where bi.id = p_batch_item_id;
  if not found then
    raise exception 'batch_item 不存在: %', p_batch_item_id;
  end if;

  -- 原始输出永远留档，哪怕解析失败——出问题时这是唯一能复盘的东西
  update batch_items set
    ai_responses = coalesce(ai_responses, '{}'::jsonb) || jsonb_build_object(
      'last_raw',       p_raw_text,
      'last_parsed',    p_parsed,
      'last_called_at', now()
    ),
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
    -- marketplace_field_id 是 NOT NULL；映射规则指向了模板里不存在的字段时
    -- 直接跳过并留痕，而不是让整条写入失败
    if v_rule.marketplace_field_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'MAPPING_TARGET_NOT_IN_TEMPLATE', 'WARNING',
              format('规则目标 %s[%s] 在当前模板里找不到对应字段',
                     v_rule.target_field_key, v_rule.target_field_instance));
      continue;
    end if;

    -- 解析 output_path：支持 $.key 和 $.key[n] 两种形态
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

    -- 模型返回的形态不保证稳定：同一个 romance_copy 字段，
    -- 有的产品返回字符串，有的返回段落数组（json_object 模式只保证
    -- 是合法 JSON，不强制 output_schema）。这里必须把所有形态都
    -- 收敛成可导出的纯文本，否则会把 ["...","..."] 这样的 JSON
    -- 字面量原样写进 export_text —— 不报错，但导出的表格是坏的。
    v_text := case jsonb_typeof(v_value)
                when 'string' then v_value #>> '{}'
                when 'array'  then (
                  -- 数组按段落/条目拼接；元素本身是字符串就取原文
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
      -- system_value 保留模型返回的原始形态（可能是数组）作为溯源，
      -- final_value 存归一化后的文本，与 export_text 保持一致
      v_rule.prompt_version_id, v_value, to_jsonb(v_text), v_text, 'PASS'
    )
    on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id)
    do update set
      -- 重跑生成时刷新 AI 值，但绝不覆盖人工改过的内容：
      -- final_value 只在没有 override 时跟着 system_value 走
      system_value      = excluded.system_value,
      final_value       = case when batch_field_values.override_value is not null
                               then batch_field_values.final_value
                               else excluded.final_value end,
      export_text       = case when batch_field_values.override_value is not null
                               then batch_field_values.export_text
                               else excluded.export_text end,
      mapping_rule_id   = excluded.mapping_rule_id,
      prompt_version_id = excluded.prompt_version_id,
      updated_at        = now();

    v_written := v_written + 1;
  end loop;

  return v_written;
end;
$$;


-- -------------------------------------------------------------
-- 4) 权限：只给 service_role。这几个函数会写业务数据，
--    anon / authenticated 一律不给。
-- -------------------------------------------------------------
revoke all on function wf2_prepare_batch(text, text, text[]) from public, anon, authenticated;
revoke all on function wf2_next_items(uuid, int)             from public, anon, authenticated;
revoke all on function wf2_write_result(uuid, text, jsonb)   from public, anon, authenticated;

grant execute on function wf2_prepare_batch(text, text, text[]) to service_role;
grant execute on function wf2_next_items(uuid, int)             to service_role;
grant execute on function wf2_write_result(uuid, text, jsonb)   to service_role;
