-- =============================================================
-- 16_prompt_preview.sql · Live Info 改成「最终发给 AI 的内容」预览
--
-- 核心约束：预览必须和真正发出去的一模一样，否则 Live Info 就是假的。
-- 所以把拼装抽成 assemble_system_message()，
-- 让 wf2_next_items（真发）和 prompt_current（预览）调同一个函数。
-- 只要有一份实现，两者就不可能漂移。
--
-- 预览里的卡槽保持 {slot_name} 未填充形态——因为每个型号填进去的值不同，
-- 卡槽名本身才是这一版 prompt 的稳定内容。
-- =============================================================

create or replace function assemble_system_message(
  p_system_prompt           text,
  p_optimization_preferences text
) returns text
language sql
immutable
as $$
  select concat_ws(E'\n\n',
    nullif(btrim(coalesce(p_system_prompt, '')), ''),
    nullif(btrim(coalesce(p_optimization_preferences, '')), '')
  );
$$;

comment on function assemble_system_message(text, text) is
  '把 system_prompt 与 optimization_preferences 拼成发给模型的 system message。'
  '真实生成（wf2_next_items）与预览（prompt_current）必须都走这里，保证预览不说谎。';


-- -------------------------------------------------------------
-- prompt_current：加 assembled_preview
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
    ),
    -- ★ 最终发给 AI 的完整内容。卡槽保持未填充。
    'assembled_preview', concat(
      '========== SYSTEM MESSAGE ==========', E'\n',
      assemble_system_message(pv.system_prompt, pv.optimization_preferences), E'\n\n',
      '========== USER MESSAGE ==========', E'\n',
      '（每次生成时 {卡槽} 会替换成该型号的真实数据）', E'\n\n',
      coalesce(pv.user_template, '(空)'), E'\n\n',
      '========== RESPONSE FORMAT ==========', E'\n',
      'OpenAI ', coalesce(pv.model_config->>'response_format', '?'),
      ' 严格模式，返回结构由下面的 schema 强制校验：', E'\n',
      jsonb_pretty(coalesce(pv.output_schema, '{}'::jsonb))
    )
  )), '[]'::jsonb)
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  left join marketplace_categories mc on mc.id = pv.marketplace_category_id
  where pv.status = 'ACTIVE'
    and (p_prompt_code is null or pv.prompt_code = p_prompt_code);
$$;

revoke all on function prompt_current(text) from public, anon, authenticated;
grant execute on function prompt_current(text) to service_role;
revoke all on function assemble_system_message(text,text) from public, anon, authenticated;
grant execute on function assemble_system_message(text,text) to service_role;
