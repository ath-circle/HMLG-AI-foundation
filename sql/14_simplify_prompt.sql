-- =============================================================
-- 14_simplify_prompt.sql · 精简 prompt_versions 与发布流程
--
-- 去掉四个不产生价值的列：
--   task_code       只有一个取值，prompt_code 已经能唯一标识，纯冗余
--   qa_config       建表时预留，从没用过
--   created_by      从没写入过（这条链路没有 app_users 上下文）
--   prompt_modules  和 system_prompt 重复——后者由前者拼装而来，
--                   存两份就有两个真相。改成 Airtable 直接编辑整段
--                   system_prompt，没有拼装步骤就没有拼装歧义。
--
-- 同时去掉 Airtable 侧的回滚入口（DB 函数保留，作为恢复手段）。
-- =============================================================

-- 旧签名带 p_modules，参数变了必须先删
drop function if exists prompt_publish(text,text,text,jsonb,text,text[],text[],text[],jsonb,jsonb,text);

alter table prompt_versions drop column if exists prompt_modules;
alter table prompt_versions drop column if exists qa_config;
alter table prompt_versions drop column if exists created_by;
alter table prompt_versions drop column if exists task_code;


-- -------------------------------------------------------------
-- prompt_publish（精简版）
-- system_prompt 直接由调用方给出，不再有模块拼装
-- -------------------------------------------------------------
create or replace function prompt_publish(
  p_prompt_code          text,
  p_marketplace_code     text,
  p_category_code        text,      -- internal_category_code；null = 适用全部类目
  p_system_prompt        text,
  p_user_template        text,
  p_fact_whitelist       text[],
  p_attribute_whitelist  text[],
  p_required_any_of      text[],
  p_output_schema        jsonb,
  p_model_config         jsonb,
  p_notes                text default null
) returns jsonb
language plpgsql
as $$
declare
  v_marketplace_id uuid;
  v_category_id    uuid;
  v_new_version    int;
  v_new_id         uuid;
  v_input_schema   jsonb;
  v_repointed      int := 0;
  v_slots          text[];
  v_missing        text[];
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'marketplace 不存在: %', p_marketplace_code;
  end if;

  if p_system_prompt is null or btrim(p_system_prompt) = '' then
    raise exception 'System Prompt 不能为空';
  end if;

  if p_category_code is not null then
    select id into v_category_id
    from marketplace_categories
    where marketplace_id = v_marketplace_id and internal_category_code = p_category_code and active;
  end if;

  v_input_schema := jsonb_build_object(
    'fact_whitelist',      to_jsonb(coalesce(p_fact_whitelist, '{}')),
    'attribute_whitelist', to_jsonb(coalesce(p_attribute_whitelist, '{}')),
    'required_any_of',     to_jsonb(coalesce(p_required_any_of, '{}'))
  );

  -- 一致性校验：user_template 里出现的卡槽必须都在白名单里，
  -- 否则会渲染成永远是 "(not provided)" 的死槽位
  select array_agg(distinct m[1]) into v_slots
  from regexp_matches(coalesce(p_user_template, ''), '\{(\w+)\}', 'g') m;

  if v_slots is not null then
    select array_agg(s) into v_missing
    from unnest(v_slots) s
    where s <> 'attributes'
      and not (s = any(coalesce(p_fact_whitelist, '{}')));

    if v_missing is not null and array_length(v_missing, 1) > 0 then
      raise exception 'User Template 里的卡槽不在 Fact Whitelist 里: %。要么加进白名单，要么从模板删掉。',
        array_to_string(v_missing, ', ');
    end if;
  end if;

  -- 反向校验：白名单里列了但模板没用到的字段，属于白配——
  -- 不阻止发布，但要让人知道
  select coalesce(max(version), 0) + 1 into v_new_version
  from prompt_versions where prompt_code = p_prompt_code;

  insert into prompt_versions (
    prompt_code, version, marketplace_id, marketplace_category_id,
    system_prompt, user_template,
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, p_user_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s 由 Airtable 发布', v_new_version))
  ) returning id into v_new_id;

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_new_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_new_id;

  -- 按 prompt_code 限定作用域重新指向，不能无差别更新所有 GENERATED 规则
  update mapping_rules mr set prompt_version_id = v_new_id, updated_at = now()
  where mr.active
    and mr.prompt_version_id in (
      select id from prompt_versions where prompt_code = p_prompt_code
    );
  get diagnostics v_repointed = row_count;

  return jsonb_build_object(
    'prompt_version_id', v_new_id,
    'version',           v_new_version,
    'rules_repointed',   v_repointed,
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb),
    'unused_whitelist',  coalesce((
      select to_jsonb(array_agg(w))
      from unnest(coalesce(p_fact_whitelist, '{}')) w
      where not (w = any(coalesce(v_slots, '{}')))
    ), '[]'::jsonb)
  );
end;
$$;


-- -------------------------------------------------------------
-- prompt_current（去掉 task_code / modules）
-- -------------------------------------------------------------
create or replace function prompt_current(p_prompt_code text default null)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_version_id',  pv.id,
    'prompt_code',        pv.prompt_code,
    'version',            pv.version,
    'marketplace_code',   m.marketplace_code,
    'category_code',      mc.internal_category_code,
    'system_prompt',      pv.system_prompt,
    'user_template',      pv.user_template,
    'input_schema',       pv.input_schema,
    'output_schema',      pv.output_schema,
    'model_config',       pv.model_config,
    'status',             pv.status,
    'activated_at',       pv.activated_at,
    'available_versions', (
      select jsonb_agg(v.version order by v.version)
      from prompt_versions v where v.prompt_code = pv.prompt_code
    ),
    'rules_using', (
      select count(*) from mapping_rules mr
      where mr.active and mr.prompt_version_id = pv.id
    )
  )), '[]'::jsonb)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  left join marketplace_categories mc on mc.id = pv.marketplace_category_id
  where pv.status = 'ACTIVE'
    and (p_prompt_code is null or pv.prompt_code = p_prompt_code);
$$;


revoke all on function prompt_publish(text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text)
  from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text)
  to service_role;
revoke all on function prompt_current(text) from public, anon, authenticated;
grant execute on function prompt_current(text) to service_role;
