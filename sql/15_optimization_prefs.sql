-- =============================================================
-- 15_optimization_prefs.sql · 恢复 Optimization Preferences 为独立字段
--
-- 上一版把它并进 system_prompt，理由是「拼装产物和原料不能都存」。
-- 那个理由本身没错，但结论走过头了——正确做法不是合并，而是：
--
--   每块内容各存一列（各自唯一真相），拼装放在【使用时】做，
--   不落库任何拼装结果。
--
--   system_prompt            核心指令        ← 一列
--   optimization_preferences SEO/AEO/转化规则 ← 一列
--   发给模型时才 concat，不存第三份
--
-- 这样既保住了分块编辑，又没有两个真相。
-- =============================================================

alter table prompt_versions
  add column if not exists optimization_preferences text;

comment on column prompt_versions.system_prompt is
  '核心指令。发给模型的 system message = system_prompt + optimization_preferences（使用时拼装，不落库）';
comment on column prompt_versions.optimization_preferences is
  'SEO/AEO/转化策略。独立编辑，发给模型时追加在 system_prompt 之后';


-- -------------------------------------------------------------
-- prompt_publish：多收一个参数
-- -------------------------------------------------------------
drop function if exists prompt_publish(text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text);

create or replace function prompt_publish(
  p_prompt_code             text,
  p_marketplace_code        text,
  p_category_code           text,
  p_system_prompt           text,
  p_optimization_preferences text,
  p_user_template           text,
  p_fact_whitelist          text[],
  p_attribute_whitelist     text[],
  p_required_any_of         text[],
  p_output_schema           jsonb,
  p_model_config            jsonb,
  p_notes                   text default null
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

  -- 卡槽必须都在白名单里，否则会渲染成永远是 "(not provided)" 的死槽位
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

  select coalesce(max(version), 0) + 1 into v_new_version
  from prompt_versions where prompt_code = p_prompt_code;

  insert into prompt_versions (
    prompt_code, version, marketplace_id, marketplace_category_id,
    system_prompt, optimization_preferences, user_template,
    input_schema, output_schema, model_config, status, notes
  ) values (
    p_prompt_code, v_new_version, v_marketplace_id, v_category_id,
    p_system_prompt, nullif(btrim(coalesce(p_optimization_preferences,'')), ''), p_user_template,
    v_input_schema, p_output_schema, p_model_config, 'DRAFT',
    coalesce(p_notes, format('v%s 由 Airtable 发布', v_new_version))
  ) returning id into v_new_id;

  update prompt_versions set status = 'RETIRED', retired_at = now()
  where prompt_code = p_prompt_code and status = 'ACTIVE' and id <> v_new_id;

  update prompt_versions set status = 'ACTIVE', activated_at = now()
  where id = v_new_id;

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
-- prompt_current：分块返回，供 Airtable 分字段回显
-- -------------------------------------------------------------
create or replace function prompt_current(p_prompt_code text default null)
returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'prompt_version_id',        pv.id,
    'prompt_code',              pv.prompt_code,
    'version',                  pv.version,
    'marketplace_code',         m.marketplace_code,
    'category_code',            mc.internal_category_code,
    'system_prompt',            pv.system_prompt,
    'optimization_preferences', pv.optimization_preferences,
    'user_template',            pv.user_template,
    'input_schema',             pv.input_schema,
    'output_schema',            pv.output_schema,
    'model_config',             pv.model_config,
    'status',                   pv.status,
    'activated_at',             pv.activated_at,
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

revoke all on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text)
  from public, anon, authenticated;
grant execute on function prompt_publish(text,text,text,text,text,text,text[],text[],text[],jsonb,jsonb,text)
  to service_role;
revoke all on function prompt_current(text) from public, anon, authenticated;
grant execute on function prompt_current(text) to service_role;
