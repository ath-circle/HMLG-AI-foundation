-- =============================================================
-- 15 · 单条映射规则求值（导出与页面预览共用同一个函数）
--
-- 为什么要把求值抽出来：字段对照页要给每条规则显示「例子」。如果预览
-- 另写一套逻辑，迟早会和真正导出算出不一样的结果，人看着例子是对的，
-- 导出却是错的。所以 _mapping_eval_rule 是唯一的求值实现，
-- wf2_generate_field_values 和页面预览都调它。
--
-- 支持的取值方式（刻意收窄，只保留能用简单参数说清楚的）：
--   STATIC     固定值                         static_value
--   CANONICAL  从产品资料取值，再选一种处理：
--     PASSTHROUGH    原样照填
--     REGEX_EXTRACT  取出第 N 个数字            {"nth":1}
--     ARITHMETIC     取第 N 个数字后 ×÷+−       {"nth":1,"op":"*","operand":2.5,"decimals":2}
--     UNIT_CONVERT   取第 N 个数字后换算单位     {"nth":1,"from":"cm","to":"in","decimals":1}
--     LOOKUP         按对照表翻译成平台允许的值  （value_mappings）
--     TEXT_TEMPLATE  把几个字段拼成一句         {"template":"{collection_name} {fabric_color}"}
--   GENERATED  已审核的 AI 文案（reviewed_listings）  output_path
--   ASSET      第 N 张产品图                    source_config {"nth":1}
--   RELATION   套装组件                          {"mode":"count"|"list"}
--
-- 返回 {"value": 结果, "facts": 用到的原始值, "error": 代码, "detail": 补充}
-- 页面据此用当前语言拼出「原始值 → 公式 → 结果」，函数本身不返回任何人话。
-- =============================================================


-- 取文本里第 N 个数字（支持小数和负号）
create or replace function _nth_number(p_text text, p_n int)
returns numeric
language sql
immutable
as $$
  select (x.m[1])::numeric
  from regexp_matches(coalesce(p_text, ''), '(-?[0-9]+(?:\.[0-9]+)?)', 'g') with ordinality as x(m, i)
  where x.i = greatest(coalesce(p_n, 1), 1);
$$;


-- 单位到基准单位的系数：长度统一到 inch，重量统一到 lb
create or replace function _unit_to_base(p_unit text, out dim text, out factor numeric)
language sql
immutable
as $$
  select v.dim, v.factor
  from (values
    ('in', 'length', 1.0::numeric),
    ('cm', 'length', 1 / 2.54),
    ('mm', 'length', 1 / 25.4),
    ('ft', 'length', 12.0),
    ('m',  'length', 100 / 2.54),
    ('lb', 'weight', 1.0),
    ('kg', 'weight', 2.20462262185),
    ('oz', 'weight', 1 / 16.0),
    ('g',  'weight', 0.00220462262185)
  ) as v(u, dim, factor)
  where v.u = lower(btrim(p_unit));
$$;


-- 数字转文本：给了小数位就四舍五入到那一位，没给就去掉末尾多余的 0
create or replace function _fmt_num(p_n numeric, p_decimals int)
returns text
language sql
immutable
as $$
  select case
           when p_n is null then null
           when p_decimals is null then trim_scale(p_n)::text
           else round(p_n, greatest(p_decimals, 0))::text
         end;
$$;


-- 某产品某个内部字段的值（主档列或属性行，按 canonical_fields 登记的位置取）
create or replace function _product_fact(p_product_id uuid, p_field_code text)
returns text
language sql
stable
as $$
  select case cf.storage_type
           when 'MASTER_COLUMN' then
             (select to_jsonb(p) ->> cf.storage_ref from product_info_master p where p.id = p_product_id)
           else
             (select coalesce(a.value_text, a.value_number::text, a.value_boolean::text)
                from product_attributes a
               where a.product_id = p_product_id and a.canonical_field_id = cf.id
               limit 1)
         end
  from canonical_fields cf
  where cf.field_code = p_field_code;
$$;


-- 文案挂在哪个平台上：子平台（HD_ITEM_CREATE 等）用母平台的审核文案（sql/67）
create or replace function _listing_marketplace(p_marketplace_id uuid)
returns uuid
language sql
stable
as $$
  select coalesce(m.parent_marketplace_id, m.id) from marketplaces m where m.id = p_marketplace_id;
$$;


-- -------------------------------------------------------------
-- 求值主体
-- -------------------------------------------------------------
create or replace function _mapping_eval_rule(
  p_product_id     uuid,
  p_mapping_set_id uuid,
  p_rule           jsonb,
  p_batch_item_id  uuid default null
) returns jsonb
language plpgsql
stable
as $$
declare
  v_src_type text  := p_rule->>'source_type';
  v_tr       text  := coalesce(nullif(p_rule->>'transform_code', ''), 'PASSTHROUGH');
  v_cfg      jsonb := coalesce(p_rule->'transform_config', '{}'::jsonb);
  v_scfg     jsonb := coalesce(p_rule->'source_config', '{}'::jsonb);
  v_refs     jsonb := coalesce(p_rule->'source_refs', '[]'::jsonb);
  v_facts    jsonb := '{}'::jsonb;
  v_ref      text;
  v_src      text;
  v_val      text;
  v_num      numeric;
  v_operand  numeric;
  v_n        int;
  v_dec      int;
  v_from     record;
  v_to       record;
  v_chain    uuid[];
  v_mp       uuid;
  v_listing  jsonb;
  v_path     text;
  v_col      text;
  v_vals     jsonb;
  v_skip     int;
  v_max      int;
begin
  -- ===== 固定值 =====
  if v_src_type = 'STATIC' then
    if nullif(p_rule->>'static_value', '') is null then
      return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'static_value');
    end if;
    return jsonb_build_object('value', p_rule->>'static_value', 'facts', v_facts);
  end if;

  -- ===== 产品图片 =====
  if v_src_type = 'ASSET' then
    if p_rule->'expand_config' is not null and jsonb_typeof(p_rule->'expand_config') = 'object' then
      -- 子 sheet 逐行展开：从第 skip+1 张开始，最多 max 张
      v_skip := coalesce((p_rule->'expand_config'->>'skip')::int, 0);
      v_max  := coalesce((p_rule->'expand_config'->>'max')::int, 20);
      select coalesce(jsonb_agg(x.source_url order by x.sequence_no), '[]'::jsonb) into v_vals
        from (select pa.source_url, pa.sequence_no from product_assets pa
               where pa.product_id = p_product_id
                 and pa.asset_type = coalesce(v_scfg->>'asset_type', 'PRODUCT')
                 and pa.status = 'ACTIVE'
               order by pa.sequence_no offset v_skip limit v_max) x;
      if jsonb_array_length(v_vals) = 0 then
        return jsonb_build_object('error', 'NO_IMAGE', 'facts', jsonb_build_object('start', v_skip + 1));
      end if;
      return jsonb_build_object('value', v_vals->>0, 'values', v_vals,
                                'facts', jsonb_build_object('start', v_skip + 1, 'rows', jsonb_array_length(v_vals)));
    end if;

    v_n := greatest(coalesce((v_scfg->>'nth')::int, 1), 1);
    select pa.source_url into v_val
      from product_assets pa
     where pa.product_id = p_product_id
       and pa.asset_type = coalesce(v_scfg->>'asset_type', 'PRODUCT')
       and pa.status = 'ACTIVE'
     order by pa.sequence_no
     offset v_n - 1 limit 1;
    v_facts := jsonb_build_object('nth', v_n);
    if v_val is null then
      return jsonb_build_object('error', 'NO_IMAGE', 'facts', v_facts);
    end if;
    return jsonb_build_object('value', v_val, 'facts', v_facts);
  end if;

  -- ===== 套装组件 =====
  if v_src_type = 'RELATION' then
    if coalesce(v_cfg->>'mode', 'count') = 'count' then
      select sum(r.quantity) into v_num
        from product_relations r
       where r.parent_product_id = p_product_id and r.active;
      if v_num is null then
        -- 不是套装：它自己就是 1 件
        return jsonb_build_object('value', '1', 'facts', jsonb_build_object('single', true));
      end if;
      return jsonb_build_object('value', _fmt_num(v_num, null),
                                'facts', jsonb_build_object('components', (
                                  select count(*) from product_relations r
                                   where r.parent_product_id = p_product_id and r.active)));
    else
      select string_agg(c.model_number
                        || case when r.quantity is not null and r.quantity <> 1
                                then ' x' || _fmt_num(r.quantity, null) else '' end,
                        ', ' order by r.sequence_no nulls last, c.model_number)
        into v_val
        from product_relations r
        join product_info_master c on c.id = r.child_product_id
       where r.parent_product_id = p_product_id and r.active;
      if v_val is null then
        return jsonb_build_object('error', 'NO_COMPONENTS');
      end if;
      return jsonb_build_object('value', v_val, 'facts', v_facts);
    end if;
  end if;

  -- ===== 已审核的 AI 文案 =====
  if v_src_type = 'GENERATED' then
    if p_batch_item_id is not null then
      select to_jsonb(rl) into v_listing
        from reviewed_listings rl
       where rl.batch_item_id = p_batch_item_id
       order by rl.reviewed_at desc nulls last
       limit 1;
    else
      -- 预览没有批次：取这个产品在该平台最近一次审核过的文案
      -- （子平台用母平台的文案，比如 HD_ITEM_CREATE 用 HD 的）
      select _listing_marketplace(ms.marketplace_id) into v_mp from mapping_sets ms where ms.id = p_mapping_set_id;
      select to_jsonb(rl) into v_listing
        from reviewed_listings rl
        join batch_items bi on bi.id = rl.batch_item_id
        join batches b on b.id = bi.batch_id
       where bi.product_id = p_product_id and b.marketplace_id = v_mp
       order by rl.reviewed_at desc nulls last
       limit 1;
    end if;
    if v_listing is null then
      return jsonb_build_object('error', 'NO_LISTING');
    end if;
    v_path := ltrim(coalesce(p_rule->>'output_path', ''), '$.');
    if v_path = '' then
      return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'output_path');
    end if;
    if v_path ~ '\[\d+\]$' then
      v_col := split_part(v_path, '[', 1);
      v_n   := (regexp_match(v_path, '\[(\d+)\]'))[1]::int;
      -- feature_bullets 是换行分隔的整块文本，按槽位拆
      v_val := (string_to_array(v_listing->>v_col, chr(10)))[v_n + 1];
    else
      v_val := v_listing->>v_path;
    end if;
    v_val := nullif(btrim(coalesce(v_val, '')), '');
    v_facts := jsonb_build_object('listing_field', v_path, 'listing_id', v_listing->>'id');
    if v_val is null then
      return jsonb_build_object('error', 'NO_SOURCE_VALUE', 'facts', v_facts);
    end if;
    return jsonb_build_object('value', v_val, 'facts', v_facts);
  end if;

  if v_src_type <> 'CANONICAL' then
    return jsonb_build_object('error', 'UNSUPPORTED', 'detail', v_src_type);
  end if;

  -- ===== 从产品资料取值 =====

  -- 拼接：模板里 {字段码} 逐个替换
  if v_tr = 'TEXT_TEMPLATE' then
    v_val := v_cfg->>'template';
    if nullif(btrim(coalesce(v_val, '')), '') is null then
      return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'template');
    end if;
    for v_ref in
      select distinct m[1] from regexp_matches(v_val, '\{([a-z0-9_]+)\}', 'g') as m
    loop
      v_src := _product_fact(p_product_id, v_ref);
      v_facts := v_facts || jsonb_build_object(v_ref, v_src);
      v_val := replace(v_val, '{' || v_ref || '}', coalesce(v_src, ''));
    end loop;
    v_val := nullif(btrim(regexp_replace(v_val, '\s+', ' ', 'g')), '');
    if v_val is null then
      return jsonb_build_object('error', 'NO_SOURCE_VALUE', 'facts', v_facts);
    end if;
    return jsonb_build_object('value', v_val, 'facts', v_facts);
  end if;

  v_ref := v_refs->>0;
  if nullif(v_ref, '') is null then
    return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'source_field');
  end if;
  v_src := _product_fact(p_product_id, v_ref);
  v_facts := jsonb_build_object(v_ref, v_src);
  if nullif(btrim(coalesce(v_src, '')), '') is null then
    return jsonb_build_object('error', 'NO_SOURCE_VALUE', 'facts', v_facts);
  end if;

  case v_tr
    when 'PASSTHROUGH' then
      v_val := v_src;

    when 'REGEX_EXTRACT' then
      v_num := _nth_number(v_src, (v_cfg->>'nth')::int);
      if v_num is null then
        return jsonb_build_object('error', 'NTH_NUMBER_MISSING', 'facts', v_facts,
                                  'detail', coalesce(v_cfg->>'nth', '1'));
      end if;
      v_val := _fmt_num(v_num, null);

    when 'ARITHMETIC' then
      v_num := _nth_number(v_src, (v_cfg->>'nth')::int);
      if v_num is null then
        return jsonb_build_object('error', 'NOT_A_NUMBER', 'facts', v_facts);
      end if;
      v_operand := nullif(v_cfg->>'operand', '')::numeric;
      if v_operand is null or coalesce(v_cfg->>'op', '') not in ('*', '/', '+', '-') then
        return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'op/operand', 'facts', v_facts);
      end if;
      if v_cfg->>'op' = '/' and v_operand = 0 then
        return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'divide_by_zero', 'facts', v_facts);
      end if;
      v_num := case v_cfg->>'op'
                 when '*' then v_num * v_operand
                 when '/' then v_num / v_operand
                 when '+' then v_num + v_operand
                 when '-' then v_num - v_operand
               end;
      v_dec := nullif(v_cfg->>'decimals', '')::int;
      v_val := _fmt_num(v_num, v_dec);

    when 'UNIT_CONVERT' then
      v_num := _nth_number(v_src, (v_cfg->>'nth')::int);
      if v_num is null then
        return jsonb_build_object('error', 'NOT_A_NUMBER', 'facts', v_facts);
      end if;
      select * into v_from from _unit_to_base(v_cfg->>'from');
      select * into v_to   from _unit_to_base(v_cfg->>'to');
      if v_from.dim is null or v_to.dim is null then
        return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'unit', 'facts', v_facts);
      end if;
      if v_from.dim <> v_to.dim then
        return jsonb_build_object('error', 'UNIT_MISMATCH', 'facts', v_facts);
      end if;
      v_dec := nullif(v_cfg->>'decimals', '')::int;
      v_val := _fmt_num(v_num * v_from.factor / v_to.factor, v_dec);

    when 'LOOKUP' then
      with recursive chain as (
        select id, parent_mapping_set_id from mapping_sets where id = p_mapping_set_id
        union all
        select ms.id, ms.parent_mapping_set_id from mapping_sets ms join chain c on ms.id = c.parent_mapping_set_id
      )
      select array_agg(id) into v_chain from chain;

      select vm.target_value into v_val
        from value_mappings vm
       where vm.mapping_set_id = any(v_chain)
         and vm.target_field_key = p_rule->>'target_field_key'
         and vm.active
         and (   (vm.match_type = 'EXACT'      and vm.source_value = v_src)
              or (vm.match_type = 'NORMALIZED' and upper(btrim(vm.source_value)) = upper(btrim(v_src))))
       order by vm.priority
       limit 1;
      if v_val is null then
        return jsonb_build_object('error', 'VALUE_UNMAPPED', 'detail', v_src, 'facts', v_facts);
      end if;

    else
      return jsonb_build_object('error', 'UNSUPPORTED', 'detail', v_tr, 'facts', v_facts);
  end case;

  return jsonb_build_object('value', v_val, 'facts', v_facts);
end;
$$;


-- -------------------------------------------------------------
-- 执行器：单值字段统一交给 _mapping_eval_rule，
-- 只有「一条规则展开成多行」的子 sheet 字段仍在这里处理。
-- 另外新增：结果不在平台允许值里时记一条警告（多值字段按分隔符逐个检查）。
-- -------------------------------------------------------------
create or replace function wf2_generate_field_values(p_batch_item_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_item          record;
  v_primary_sheet text;
  v_rule          record;
  v_sheet         text;
  v_mf            record;
  v_asset         record;
  v_res           jsonb;
  v_err           text;
  v_val           text;
  v_bad           text;
  v_row_idx       int;
  v_skip          int;
  v_max           int;
  v_value_type    text;
  v_written       int := 0;
  v_skipped       int := 0;
  v_issues        int := 0;
begin
  select bi.id, bi.batch_id, bi.product_id, bi.template_version_id, bi.mapping_set_id,
         b.marketplace_id
    into v_item
    from batch_items bi
    join batches b on b.id = bi.batch_id
   where bi.id = p_batch_item_id;

  if not found then
    raise exception 'batch_item 不存在: %', p_batch_item_id;
  end if;
  if v_item.product_id is null then
    return jsonb_build_object('error', 'batch_item 没有关联产品，先跑 Workflow 1');
  end if;

  -- 总是按分类重新解析：类目专属的模板/映射优先于平台级的
  -- （类目映射集的 parent 就是平台级映射集，用前者是严格超集）
  declare
    v_cat_id uuid;
    v_tv_id  uuid;
    v_ms_id  uuid;
  begin
    v_cat_id := resolve_marketplace_category(v_item.product_id, v_item.marketplace_id);

    -- 分类路由不到就必须停下，预设的 template_version_id 不可信
    -- （实测出现过沙发沿用 Accent Chair 模板，值本身没错但落在错误的模板上）
    if v_cat_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'CATEGORY_UNMAPPED', 'BLOCKING',
              format('产品分类 (%s / %s) 在该平台没有对应的模板分类，无法决定用哪套模板',
                     coalesce((select internal_category  from product_info_master where id = v_item.product_id), '?'),
                     coalesce((select internal_item_type from product_info_master where id = v_item.product_id), '?')));
      update batch_items set workflow2_status = 'FAILED' where id = p_batch_item_id;
      return jsonb_build_object('error', 'CATEGORY_UNMAPPED');
    end if;

    select tv.id into v_tv_id from template_versions tv
     where tv.marketplace_category_id = v_cat_id and tv.status = 'ACTIVE'
     order by tv.version desc limit 1;
    select ms.id into v_ms_id from mapping_sets ms
     where ms.marketplace_category_id = v_cat_id and ms.status = 'ACTIVE'
     order by ms.version desc limit 1;

    update batch_items bi
       set marketplace_category_id = v_cat_id,
           template_version_id = coalesce(v_tv_id, bi.template_version_id),
           mapping_set_id      = coalesce(v_ms_id, bi.mapping_set_id)
     where bi.id = p_batch_item_id;

    select bi.id, bi.batch_id, bi.product_id, bi.template_version_id, bi.mapping_set_id,
           b.marketplace_id
      into v_item
      from batch_items bi join batches b on b.id = bi.batch_id
     where bi.id = p_batch_item_id;
  end;

  if v_item.template_version_id is null or v_item.mapping_set_id is null then
    insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
    values (v_item.batch_id, p_batch_item_id, 'WF2', 'TEMPLATE_MAPPING_MISSING', 'BLOCKING',
            '该分类还没有启用的模板版本或映射集');
    return jsonb_build_object('error', 'TEMPLATE_MAPPING_MISSING');
  end if;

  select s->>'name' into v_primary_sheet
    from template_versions tv, jsonb_array_elements(tv.sheets) s
   where tv.id = v_item.template_version_id and s->>'role' = 'PRIMARY'
   limit 1;

  for v_rule in select * from effective_mapping_rules(v_item.mapping_set_id)
  loop
    v_sheet := case when v_rule.target_sheet = 'PRIMARY' then v_primary_sheet else v_rule.target_sheet end;

    select mf.id, mf.allowed_values, mf.is_multi_value, mf.value_delimiter into v_mf
      from marketplace_fields mf
     where mf.template_version_id = v_item.template_version_id
       and mf.sheet_name = v_sheet
       and mf.field_key = v_rule.target_field_key
       and mf.field_instance = v_rule.target_field_instance
       and mf.active
     limit 1;
    if v_mf.id is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- ===== 子 sheet 逐行展开（图片 / 每行都要带的联结字段）=====
    if v_rule.expand_config is not null then
      v_skip := coalesce((v_rule.expand_config->>'skip')::int, 0);
      v_max  := coalesce((v_rule.expand_config->>'max')::int, 999);
      v_row_idx := 0;
      for v_asset in
        select pa.source_url, pa.sequence_no
          from product_assets pa
         where pa.product_id = v_item.product_id
           and pa.asset_type = coalesce(v_rule.expand_config->'filter'->>'asset_type',
                                        v_rule.source_config->>'asset_type', 'PRODUCT')
           and pa.status = 'ACTIVE'
         order by pa.sequence_no offset v_skip limit v_max
      loop
        if v_rule.source_type = 'ASSET' then
          v_val := v_asset.source_url;
          v_value_type := 'ASSET';
        else
          v_val := _product_fact(v_item.product_id, v_rule.source_refs->>0);
          v_value_type := 'CANONICAL';
        end if;
        insert into batch_field_values
          (batch_item_id, marketplace_field_id, mapping_rule_id, sheet_key, row_index,
           field_instance, value_type, source_facts, system_value, final_value, export_text)
        values
          (p_batch_item_id, v_mf.id, v_rule.rule_id, v_sheet, v_row_idx,
           v_rule.target_field_instance, v_value_type,
           jsonb_build_object('asset_seq', v_asset.sequence_no),
           to_jsonb(v_val), to_jsonb(v_val), v_val)
        on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id) do update set
          mapping_rule_id = excluded.mapping_rule_id, value_type = excluded.value_type,
          source_facts = excluded.source_facts, system_value = excluded.system_value,
          final_value = excluded.final_value, export_text = excluded.export_text;
        v_written := v_written + 1;
        v_row_idx := v_row_idx + 1;
      end loop;
      continue;
    end if;

    -- ===== 单值字段：统一求值 =====
    v_res := _mapping_eval_rule(v_item.product_id, v_item.mapping_set_id, to_jsonb(v_rule), p_batch_item_id);
    v_err := v_res->>'error';

    if v_err is not null then
      if v_err in ('NO_SOURCE_VALUE', 'NO_IMAGE', 'NO_COMPONENTS') then
        v_skipped := v_skipped + 1;          -- 源头没有数据：这一格留空
        continue;
      end if;
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity,
                                field_key, message, current_value)
      values (v_item.batch_id, p_batch_item_id, 'WF2',
              case v_err
                when 'VALUE_UNMAPPED'     then 'VALUE_UNMAPPED'
                when 'NO_LISTING'         then 'LISTING_CONTENT_MISSING'
                when 'NOT_A_NUMBER'       then 'SOURCE_FORMAT_UNEXPECTED'
                when 'NTH_NUMBER_MISSING' then 'SOURCE_FORMAT_UNEXPECTED'
                else 'RULE_CONFIG_INVALID'
              end,
              case when v_err in ('NOT_A_NUMBER', 'NTH_NUMBER_MISSING') then 'WARNING' else 'BLOCKING' end,
              v_rule.target_field_key,
              case v_err
                when 'VALUE_UNMAPPED' then format('值 "%s" 在对照表里还没有翻译成平台允许的值', v_res->>'detail')
                when 'NO_LISTING'     then '这个 item 在 reviewed_listings 里没有已审核的文案'
                else format('规则求值失败：%s %s', v_err, coalesce(v_res->>'detail', ''))
              end,
              v_res->'facts');
      v_issues := v_issues + 1;
      v_skipped := v_skipped + 1;
      continue;
    end if;

    v_val := v_res->>'value';
    v_value_type := case
      when v_rule.source_type = 'STATIC'    then 'STATIC'
      when v_rule.source_type = 'GENERATED' then 'GENERATED'
      when v_rule.source_type = 'ASSET'     then 'ASSET'
      when v_rule.source_type = 'RELATION'  then 'RELATION'
      when v_rule.transform_code = 'PASSTHROUGH' then 'CANONICAL'
      else 'COMPUTED'
    end;

    -- 平台只接受固定选项的字段：结果不在选项里就警告（值仍写入，交人工判断）
    if v_mf.allowed_values is not null and jsonb_array_length(v_mf.allowed_values) > 0 then
      select string_agg(part, ', ') into v_bad
        from (select btrim(p) as part
                from unnest(case when v_mf.is_multi_value
                                 then string_to_array(v_val, coalesce(v_mf.value_delimiter, ';'))
                                 else array[v_val] end) p) x
       where part <> '' and not jsonb_exists(v_mf.allowed_values, part);
      if v_bad is not null then
        insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, field_key, message, current_value)
        values (v_item.batch_id, p_batch_item_id, 'WF2', 'INVALID_ALLOWED_VALUE', 'WARNING',
                v_rule.target_field_key,
                format('"%s" 不在平台允许的选项里，平台可能退回', v_bad), to_jsonb(v_val));
        v_issues := v_issues + 1;
      end if;
    end if;

    insert into batch_field_values
      (batch_item_id, marketplace_field_id, mapping_rule_id, sheet_key, row_index,
       field_instance, value_type, source_facts, system_value, final_value, export_text)
    values
      (p_batch_item_id, v_mf.id, v_rule.rule_id, v_sheet, 0,
       v_rule.target_field_instance, v_value_type, coalesce(v_res->'facts', '{}'::jsonb),
       to_jsonb(v_val), to_jsonb(v_val), v_val)
    on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id) do update set
      mapping_rule_id = excluded.mapping_rule_id, value_type = excluded.value_type,
      source_facts = excluded.source_facts, system_value = excluded.system_value,
      final_value = excluded.final_value, export_text = excluded.export_text;
    v_written := v_written + 1;
  end loop;

  update batch_items
     set workflow2_status = case when v_issues > 0 then 'NEEDS_REVIEW' else 'GENERATED' end
   where id = p_batch_item_id;

  return jsonb_build_object('written', v_written, 'skipped', v_skipped, 'issues', v_issues);
end;
$$;


-- -------------------------------------------------------------
-- 页面用的只读接口。
-- 用 SECURITY DEFINER 是因为 reviewed_listings 对登录用户没有读取策略，
-- 预览 AI 字段又必须读到它；函数开头检查调用者是有效用户，
-- 并且只返回规则求值结果，不把整行文案或产品数据交出去。
-- -------------------------------------------------------------
create or replace function mapping_preview_rule(p_product_id uuid, p_mapping_set_id uuid, p_rule jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not current_user_active() then
    raise exception '需要登录' using errcode = '42501';
  end if;
  return _mapping_eval_rule(p_product_id, p_mapping_set_id, p_rule, null);
end;
$$;

create or replace function mapping_preview_set(p_mapping_set_id uuid, p_product_id uuid)
returns table (target_sheet text, target_field_key text, target_field_instance int, result jsonb)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not current_user_active() then
    raise exception '需要登录' using errcode = '42501';
  end if;
  return query
    select er.target_sheet, er.target_field_key, er.target_field_instance,
           _mapping_eval_rule(p_product_id, p_mapping_set_id, to_jsonb(er), null)
    from effective_mapping_rules(p_mapping_set_id) er;
end;
$$;

-- 这套对照表对应类目下的产品，给「例子」挑样品用；有已审核文案的排前面
create or replace function mapping_sample_products(p_mapping_set_id uuid, p_search text default null, p_limit int default 40)
returns table (product_id uuid, model_number text, has_listing boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not current_user_active() then
    raise exception '需要登录' using errcode = '42501';
  end if;
  return query
    with ms as (
      select m.marketplace_id, m.marketplace_category_id, mc.internal_category
      from mapping_sets m
      join marketplace_categories mc on mc.id = m.marketplace_category_id
      where m.id = p_mapping_set_id
    )
    select p.id, p.model_number,
           exists (select 1 from reviewed_listings rl
                     join batch_items bi on bi.id = rl.batch_item_id
                     join batches b on b.id = bi.batch_id
                    where bi.product_id = p.id and b.marketplace_id = ms.marketplace_id) as has_listing
    from product_info_master p, ms
    where (ms.internal_category is null or p.internal_category = ms.internal_category)
      and resolve_marketplace_category(p.id, ms.marketplace_id) = ms.marketplace_category_id
      and (p_search is null or p.model_number ilike '%' || p_search || '%')
    order by 3 desc, p.model_number
    limit greatest(p_limit, 1);
end;
$$;

-- 查词表翻译用：这个字段在该类目产品里实际出现过哪些写法、各多少个产品
create or replace function mapping_field_values(p_mapping_set_id uuid, p_field_code text, p_limit int default 200)
returns table (source_value text, products bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not current_user_active() then
    raise exception '需要登录' using errcode = '42501';
  end if;
  return query
    with ms as (
      select m.marketplace_id, m.marketplace_category_id, mc.internal_category
      from mapping_sets m
      join marketplace_categories mc on mc.id = m.marketplace_category_id
      where m.id = p_mapping_set_id
    ),
    prods as (
      select p.id from product_info_master p, ms
      where (ms.internal_category is null or p.internal_category = ms.internal_category)
        and resolve_marketplace_category(p.id, ms.marketplace_id) = ms.marketplace_category_id
    )
    select v, count(*)
    from (select nullif(btrim(_product_fact(prods.id, p_field_code)), '') as v from prods) x
    where v is not null
    group by v
    order by 2 desc, 1
    limit greatest(p_limit, 1);
end;
$$;


-- -------------------------------------------------------------
-- 权限：内部函数不对外；预览接口只给登录用户（函数里还会再查是否有效用户）
-- Supabase 默认会把 public schema 新函数的执行权给 anon/authenticated，这里显式收回
-- -------------------------------------------------------------
revoke execute on function _nth_number(text, int)                    from public, anon, authenticated;
revoke execute on function _unit_to_base(text)                       from public, anon, authenticated;
revoke execute on function _fmt_num(numeric, int)                    from public, anon, authenticated;
revoke execute on function _product_fact(uuid, text)                 from public, anon, authenticated;
revoke execute on function _mapping_eval_rule(uuid, uuid, jsonb, uuid) from public, anon, authenticated;

revoke execute on function mapping_preview_rule(uuid, uuid, jsonb)        from public, anon;
revoke execute on function mapping_preview_set(uuid, uuid)                from public, anon;
revoke execute on function mapping_sample_products(uuid, text, int)       from public, anon;
revoke execute on function mapping_field_values(uuid, text, int)          from public, anon;
grant  execute on function mapping_preview_rule(uuid, uuid, jsonb)        to authenticated;
grant  execute on function mapping_preview_set(uuid, uuid)                to authenticated;
grant  execute on function mapping_sample_products(uuid, text, int)       to authenticated;
grant  execute on function mapping_field_values(uuid, text, int)          to authenticated;


-- -------------------------------------------------------------
-- 已有规则迁移到新的参数格式
-- -------------------------------------------------------------
-- 「取出数字」原来存的是整条正则 + 第几组；三段尺寸的第 N 组等价于第 N 个数字
update mapping_rules
   set transform_config = jsonb_build_object('nth', coalesce((transform_config->>'group')::int, 1))
 where transform_code = 'REGEX_EXTRACT'
   and jsonb_exists(transform_config, 'pattern');

-- 主表的图片规则：pick=first 就是第 1 张
update mapping_rules
   set source_config = (source_config - 'pick' - 'order_by') || jsonb_build_object('nth', 1)
 where source_type = 'ASSET'
   and expand_config is null
   and jsonb_exists(source_config, 'pick');
