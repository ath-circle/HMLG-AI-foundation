-- =============================================================
-- 09 · 视图 · 并发保护 · 配置校验函数
-- =============================================================


-- =============================================================
-- 视图
-- =============================================================

-- -------------------------------------------------------------
-- v_product_upc · 把多平台条码压平给 VBA
-- VBA 看到的还是「一行一个型号、一列一个平台」，和现在的 Excel 习惯一致
-- -------------------------------------------------------------
create or replace view v_product_upc as
select
  p.id as product_id,
  p.model_number,
  max(case when m.marketplace_code is null      then i.identifier_value end) as upc_hmlg,
  max(case when m.marketplace_code = 'OVSTK'    then i.identifier_value end) as upc_ovstk,
  max(case when m.marketplace_code = 'AMZLEX'   then i.identifier_value end) as upc_amzlex,
  max(case when m.marketplace_code = 'WMDV'     then i.identifier_value end) as upc_wmdv,
  max(case when m.marketplace_code = 'WFAIR'    then i.identifier_value end) as upc_wfair
from product_info_master p
left join product_identifiers i
       on i.product_id = p.id and i.identifier_type = 'UPC' and i.active
left join marketplaces m on m.id = i.marketplace_id
group by p.id, p.model_number;


-- -------------------------------------------------------------
-- ★ v_product_for_ai · 组装提示词时唯一可以读的产品视图
-- 不含 internal_only_info。物理上取不到，不靠「记得别传」。
-- -------------------------------------------------------------
create or replace view v_product_for_ai as
select
  id, model_number, description, long_description,
  internal_category_code, mbs_type, sellable_standalone, variant_group_key,
  collection_name, product_style, product_type,
  setup_size_raw, carton_dimension_raw, cbf, gross_weight, net_weight,
  pieces_per_carton, case_pack,
  features,
  fabric_color, fabric_content, fabric_cleaning_code, fabric_type,
  country_of_origin,
  additional_product_info,     -- 可给 AI 的补充上下文
  data_version
  -- 刻意不含：internal_only_info / unit_price / promo_price / oversea_direct_price
  --           / factory_item_no / port_of_origin
from product_info_master;

comment on view v_product_for_ai is
  '组装 AI prompt 的 RPC 只允许读这个视图。
   样本文件里真实存在面料单价（RMB/METER）、供应商名、工厂报价，
   一旦被写进商品描述就是事故。';


-- -------------------------------------------------------------
-- v_product_facts · 主档列 + 属性行合并成一个扁平结果
-- Workflow 2 组装事实包时用它，一次查询拿全
-- -------------------------------------------------------------
create or replace view v_product_facts as
select
  p.id as product_id,
  p.model_number,
  coalesce(
    jsonb_object_agg(
      cf.field_code,
      jsonb_strip_nulls(jsonb_build_object(
        'v',    coalesce(a.value_text, a.value_number::text, a.value_boolean::text),
        'n',    a.value_number,
        'u',    a.unit,
        'conf', a.confidence
      ))
    ) filter (where cf.field_code is not null),
    '{}'::jsonb
  ) as attributes
from product_info_master p
left join product_attributes a on a.product_id = p.id
left join canonical_fields  cf on cf.id = a.canonical_field_id and cf.active
group by p.id, p.model_number;


-- -------------------------------------------------------------
-- v_effective_mapping · 通用映射 + 分类映射，子覆盖父
-- 实测 Wayfair：61 条通用 + 每个分类 54–106 条专属
-- -------------------------------------------------------------
create or replace function effective_mapping_rules(p_mapping_set_id uuid)
returns table (
  rule_id uuid,
  from_set_id uuid,
  inherited boolean,
  target_sheet text,
  target_field_key text,
  target_field_instance int,
  source_type text,
  source_refs jsonb,
  transform_code text,
  transform_config jsonb,
  static_value text,
  prompt_version_id uuid,
  output_path text,
  expand_config jsonb,
  on_missing text,
  fallback_config jsonb,
  apply_condition jsonb,
  sequence_no int
)
language sql
stable
as $$
  with recursive chain as (
    select id, parent_mapping_set_id, 0 as depth
    from mapping_sets where id = p_mapping_set_id
    union all
    select ms.id, ms.parent_mapping_set_id, c.depth + 1
    from mapping_sets ms join chain c on ms.id = c.parent_mapping_set_id
  ),
  ranked as (
    select r.*, c.depth,
           row_number() over (
             partition by r.target_sheet, r.target_field_key, r.target_field_instance
             order by c.depth asc          -- depth 0 = 子集，优先级最高
           ) as rn
    from mapping_rules r
    join chain c on c.id = r.mapping_set_id
    where r.active
  )
  select id, mapping_set_id, depth > 0,
         target_sheet, target_field_key, target_field_instance,
         source_type, source_refs, transform_code, transform_config, static_value,
         prompt_version_id, output_path, expand_config,
         on_missing, fallback_config, apply_condition, sequence_no
  from ranked where rn = 1
  order by sequence_no, target_sheet, target_field_key, target_field_instance;
$$;

comment on function effective_mapping_rules is
  '沿 parent 链向上收集规则，同一个 target 时子覆盖父。
   传入分类映射集的 id，返回该分类实际生效的完整规则列表。';


-- =============================================================
-- 并发保护
-- =============================================================

-- -------------------------------------------------------------
-- 认领一个 batch_item（软锁，15 分钟自动过期）
-- -------------------------------------------------------------
create or replace function claim_batch_item(p_item_id uuid)
returns boolean
language plpgsql
security invoker
as $$
declare
  v_ok boolean;
begin
  update batch_items
     set locked_by = auth.uid(), locked_at = now()
   where id = p_item_id
     and (locked_by is null
          or locked_by = auth.uid()
          or locked_at < now() - interval '15 minutes')
  returning true into v_ok;
  return coalesce(v_ok, false);
end;
$$;

create or replace function release_batch_item(p_item_id uuid)
returns void
language sql
security invoker
as $$
  update batch_items set locked_by = null, locked_at = null
   where id = p_item_id and locked_by = auth.uid();
$$;


-- -------------------------------------------------------------
-- 字段级乐观锁：提交时带上读到的 updated_at，不匹配就拒绝
-- -------------------------------------------------------------
create or replace function submit_field_override(
  p_value_id      uuid,
  p_expected_ts   timestamptz,
  p_override      jsonb,
  p_export_text   text,
  p_decision      text default 'OVERRIDE'
) returns boolean
language plpgsql
security invoker
as $$
declare
  v_ok boolean;
begin
  update batch_field_values
     set override_value = p_override,
         final_value    = p_override,
         export_text    = p_export_text,
         user_decision  = p_decision,
         reviewed_by    = auth.uid(),
         reviewed_at    = now()
   where id = p_value_id
     and updated_at = p_expected_ts        -- 版本没变才允许写
  returning true into v_ok;

  if not coalesce(v_ok, false) then
    raise exception '这条记录已被其他人修改，请刷新后重试 (id=%)', p_value_id
      using errcode = 'serialization_failure';
  end if;
  return true;
end;
$$;


-- =============================================================
-- 配置校验 · 激活一个 mapping_set 之前必须全部通过
-- 这三件事在跑批时才发现就晚了
-- =============================================================
create or replace function validate_mapping_set(p_mapping_set_id uuid)
returns table (check_name text, severity text, detail text)
language sql
stable
as $$
  -- ① source_refs 里引用的内部字段必须存在且启用
  select 'SOURCE_REF_NOT_FOUND'::text,
         'BLOCKING'::text,
         format('规则 %s(%s) 引用了不存在的内部字段：%s',
                r.target_field_key, r.target_field_instance, ref)
  from mapping_rules r
  cross join lateral jsonb_array_elements_text(r.source_refs) as ref
  where r.mapping_set_id = p_mapping_set_id
    and r.source_type in ('CANONICAL','GENERATED')
    and not exists (
      select 1 from canonical_fields cf where cf.field_code = ref and cf.active)

  union all
  -- ② AI 规则的 output_path 必须能在 prompt 的 output_schema 里找到
  -- 用 jsonb_exists() 而不是 ? 运算符：某些客户端会把 ? 当成参数占位符
  select 'OUTPUT_PATH_MISMATCH', 'BLOCKING',
         format('规则 %s 的 output_path=%s 在 prompt %s 的 output_schema 里不存在',
                r.target_field_key, r.output_path, p.prompt_code)
  from mapping_rules r
  join prompt_versions p on p.id = r.prompt_version_id
  where r.mapping_set_id = p_mapping_set_id
    and r.source_type = 'GENERATED'
    and r.output_path is not null
    and p.output_schema <> '{}'::jsonb
    and not jsonb_exists(
          coalesce(p.output_schema -> 'properties', '{}'::jsonb),
          split_part(ltrim(r.output_path, '$.'), '[', 1))

  union all
  -- ③ value_mappings 的目标值必须在该字段的 allowed_values 里
  -- 只对当前启用的模板版本校验，否则历史版本会产生重复告警
  select distinct 'TARGET_VALUE_NOT_ALLOWED', 'BLOCKING',
         format('字段 %s 的映射目标值 "%s" 不在平台合法值列表内',
                v.target_field_key, v.target_value)
  from value_mappings v
  join mapping_sets ms on ms.id = v.mapping_set_id
  join template_versions tv
       on tv.marketplace_id = ms.marketplace_id
      and tv.status = 'ACTIVE'
      and (ms.marketplace_category_id is null
           or tv.marketplace_category_id is not distinct from ms.marketplace_category_id)
  join marketplace_fields mf
       on mf.template_version_id = tv.id
      and mf.field_key = v.target_field_key
      and mf.active
      and mf.allowed_values is not null
      and jsonb_array_length(mf.allowed_values) > 0
  where v.mapping_set_id = p_mapping_set_id
    and v.active
    and v.match_type <> 'FALLBACK'
    and not jsonb_exists(mf.allowed_values, v.target_value)

  union all
  -- ④ 目标模板的 MANDATORY 字段有没有漏了映射
  select 'MANDATORY_FIELD_UNMAPPED', 'WARNING',
         format('平台必填字段 %s (%s) 还没有映射规则', mf.field_key, mf.display_name)
  from mapping_sets ms
  join marketplace_fields mf
       on mf.marketplace_id = ms.marketplace_id
      and (ms.marketplace_category_id is null
           or mf.marketplace_category_id is not distinct from ms.marketplace_category_id)
  where ms.id = p_mapping_set_id
    and mf.requirement_level = 'MANDATORY'
    and mf.active
    and not exists (
      select 1 from effective_mapping_rules(p_mapping_set_id) er
      where er.target_field_key = mf.field_key
        and er.target_field_instance = mf.field_instance);
$$;

comment on function validate_mapping_set is
  '激活一个 mapping_set 之前跑这个函数，返回空 = 可以激活。
   ①②③ 是 BLOCKING，④ 是 WARNING（有些必填字段可能靠模板默认值）。';


-- -------------------------------------------------------------
-- 接新平台第一件事：数据缺口差集
-- 「该平台的必填字段里，有哪些我们还没有对应的内部字段」
-- 在动手写 mapping 之前就把缺口暴露出来
-- -------------------------------------------------------------
create or replace function missing_facts_for_template(p_template_version_id uuid)
returns table (field_key text, display_name text, requirement_level text, help_text text)
language sql
stable
as $$
  select mf.field_key, mf.display_name, mf.requirement_level, left(mf.help_text, 200)
  from marketplace_fields mf
  where mf.template_version_id = p_template_version_id
    and mf.requirement_level in ('MANDATORY','RECOMMENDED')
    and mf.active
    and not exists (
      select 1
      from mapping_rules r
      join mapping_sets ms on ms.id = r.mapping_set_id
      where ms.marketplace_id = mf.marketplace_id
        and ms.status = 'ACTIVE'
        and r.target_field_key = mf.field_key
        and r.target_field_instance = mf.field_instance)
  order by
    case mf.requirement_level when 'MANDATORY' then 1 else 2 end,
    mf.column_index;
$$;
