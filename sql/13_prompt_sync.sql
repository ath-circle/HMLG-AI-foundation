-- =============================================================
-- 13_prompt_sync.sql · Airtable Prompt Manager ↔ Supabase prompt_versions
--
-- 契约：Airtable 是编辑界面，Supabase 是版本真相。
--   Airtable 只显示「当前激活版本」，历史全部在 Supabase。
--   在 Airtable 改内容 → 勾 Publish → 这里建新版本并激活。
--   回滚 → 填版本号 + 勾 Rollback → 这里切 status 并把内容同步回 Airtable。
--
-- 为什么 system_prompt 在 SQL 里拼装而不是调用方拼：
--   将来可能有多个入口（Airtable / 脚本 / 别的界面），拼装规则必须只有一份，
--   否则同一份模块内容经不同入口发布会得到不同的 system_prompt。
--   prompt_modules 保留模块原文，供回显给 Airtable 编辑。
-- =============================================================

-- 模块化原文。system_prompt 是拼装产物（真正发给模型的），
-- prompt_modules 是拆开的可编辑单元（回显给 Airtable 的）。
alter table prompt_versions
  add column if not exists prompt_modules jsonb not null default '{}'::jsonb;

comment on column prompt_versions.prompt_modules is
  'Airtable 可编辑的模块原文 {instruction, optimization_preferences, few_shots}；system_prompt 由这些拼装而成';


-- -------------------------------------------------------------
-- 1) prompt_publish
--    从 Airtable 的编辑内容发布一个新版本并激活。
--    旧版本转 RETIRED（不删），指向旧版本的映射规则改指向新版本。
-- -------------------------------------------------------------
create or replace function prompt_publish(
  p_prompt_code          text,
  p_marketplace_code     text,
  p_category_code        text,      -- internal_category_code；null = 适用全部类目
  p_modules              jsonb,     -- {instruction, optimization_preferences, few_shots}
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
  v_task_code      text;
  v_new_version    int;
  v_new_id         uuid;
  v_system_prompt  text;
  v_input_schema   jsonb;
  v_repointed      int := 0;
  v_slots          text[];
  v_missing        text[];
begin
  select id into v_marketplace_id from marketplaces where marketplace_code = p_marketplace_code;
  if v_marketplace_id is null then
    raise exception 'marketplace 不存在: %', p_marketplace_code;
  end if;

  if p_category_code is not null then
    select id into v_category_id
    from marketplace_categories
    where marketplace_id = v_marketplace_id and internal_category_code = p_category_code and active;
  end if;

  -- 拼装 system_prompt：模块按固定顺序，空模块跳过
  v_system_prompt := concat_ws(E'\n\n',
    nullif(btrim(coalesce(p_modules->>'instruction', '')), ''),
    nullif(btrim(coalesce(p_modules->>'optimization_preferences', '')), ''),
    nullif(btrim(coalesce(p_modules->>'few_shots', '')), '')
  );
  if v_system_prompt is null or btrim(v_system_prompt) = '' then
    raise exception 'instruction 不能为空——拼装后的 system_prompt 是空的';
  end if;

  v_input_schema := jsonb_build_object(
    'fact_whitelist',      to_jsonb(coalesce(p_fact_whitelist, '{}')),
    'attribute_whitelist', to_jsonb(coalesce(p_attribute_whitelist, '{}')),
    'required_any_of',     to_jsonb(coalesce(p_required_any_of, '{}'))
  );

  -- ★ 一致性校验：user_template 里出现的卡槽，必须都在白名单里。
  --   否则会渲染出永远是 "(not provided)" 的死槽位——
  --   product_style 那个坑（全库 0 条有值却一直在发）就是这么来的。
  select array_agg(distinct m[1]) into v_slots
  from regexp_matches(coalesce(p_user_template, ''), '\{(\w+)\}', 'g') m;

  if v_slots is not null then
    select array_agg(s) into v_missing
    from unnest(v_slots) s
    where s <> 'attributes'
      and not (s = any(coalesce(p_fact_whitelist, '{}')));

    if v_missing is not null and array_length(v_missing, 1) > 0 then
      raise exception 'user_template 里的卡槽不在事实白名单里: %。要么加进白名单，要么从模板删掉。',
        array_to_string(v_missing, ', ');
    end if;
  end if;

  -- 同 prompt_code 下的下一个版本号
  select coalesce(max(version), 0) + 1 into v_new_version
  from prompt_versions where prompt_code = p_prompt_code;

  -- task_code 沿用同 prompt_code 的既有值，首次发布则默认
  select task_code into v_task_code
  from prompt_versions where prompt_code = p_prompt_code order by version desc limit 1;
  v_task_code := coalesce(v_task_code, 'LISTING_CONTENT');

  insert into prompt_versions (
    prompt_code, version, task_code, marketplace_id, marketplace_category_id,
    system_prompt, user_template, prompt_modules,
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_task_code, v_marketplace_id, v_category_id,
    v_system_prompt, p_user_template, coalesce(p_modules, '{}'::jsonb),
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s: 由 Airtable 发布', v_new_version))
  ) returning id into v_new_id;

  -- 退休同 prompt_code 的旧 ACTIVE 版本（status 是守卫允许改的字段）
  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_new_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_new_id;

  -- 把指向本 prompt_code 任意历史版本的映射规则改指向新版本。
  -- 按 prompt_code 限定作用域——不能无差别更新所有 GENERATED 规则，
  -- 否则将来多个 prompt 共存时会互相踩。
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
    'slots',             coalesce(to_jsonb(v_slots), '[]'::jsonb)
  );
end;
$$;


-- -------------------------------------------------------------
-- 2) prompt_rollback
--    切回某个历史版本。内容不复制、不新建版本——回滚就是改 status。
-- -------------------------------------------------------------
create or replace function prompt_rollback(
  p_prompt_code text,
  p_version     int
) returns jsonb
language plpgsql
as $$
declare
  v_target_id uuid;
  v_repointed int := 0;
begin
  select id into v_target_id
  from prompt_versions where prompt_code = p_prompt_code and version = p_version;
  if v_target_id is null then
    raise exception '找不到 % 的 v%', p_prompt_code, p_version;
  end if;

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_target_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_target_id and status <> 'ACTIVE';

  update mapping_rules mr set prompt_version_id = v_target_id, updated_at = now()
  where mr.active
    and mr.prompt_version_id in (
      select id from prompt_versions where prompt_code = p_prompt_code
    );
  get diagnostics v_repointed = row_count;

  return jsonb_build_object(
    'prompt_version_id', v_target_id,
    'version',           p_version,
    'rules_repointed',   v_repointed
  );
end;
$$;


-- -------------------------------------------------------------
-- 3) prompt_current
--    取当前激活版本的完整内容，供回显到 Airtable。
--    p_prompt_code 为 null 时返回所有 prompt 的当前版本。
-- -------------------------------------------------------------
create or replace function prompt_current(p_prompt_code text default null)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_version_id',   pv.id,
    'prompt_code',         pv.prompt_code,
    'version',             pv.version,
    'task_code',           pv.task_code,
    'marketplace_code',    m.marketplace_code,
    'category_code',       mc.internal_category_code,
    'modules',             pv.prompt_modules,
    'system_prompt',       pv.system_prompt,
    'user_template',       pv.user_template,
    'input_schema',        pv.input_schema,
    'output_schema',       pv.output_schema,
    'model_config',        pv.model_config,
    'status',              pv.status,
    'activated_at',        pv.activated_at,
    'available_versions',  (
      select jsonb_agg(v.version order by v.version)
      from prompt_versions v where v.prompt_code = pv.prompt_code
    ),
    'rules_using',         (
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


-- -------------------------------------------------------------
-- 4) 权限：写数据的函数只给 service_role
-- -------------------------------------------------------------
revoke all on function prompt_publish(text,text,text,jsonb,text,text[],text[],text[],jsonb,jsonb,text)
  from public, anon, authenticated;
revoke all on function prompt_rollback(text,int) from public, anon, authenticated;
revoke all on function prompt_current(text)      from public, anon, authenticated;

grant execute on function prompt_publish(text,text,text,jsonb,text,text[],text[],text[],jsonb,jsonb,text)
  to service_role;
grant execute on function prompt_rollback(text,int) to service_role;
grant execute on function prompt_current(text)      to service_role;
