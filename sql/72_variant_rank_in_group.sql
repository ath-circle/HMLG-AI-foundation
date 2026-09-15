-- =============================================================
-- 72_variant_rank_in_group.sql · RANK_IN_GROUP: which color variant is
-- "Product" vs "Add Variation" (Overstock's same-table variant format)
--
-- The schema for this already existed (product_marketplaces.variant_role,
-- sql/05) with the constraint fully thought through: variant primary/
-- secondary identity is a cross-batch global fact, computed once and
-- persisted, never recomputed - list 3 colors in batch 1, add 2 more in
-- batch 2, and the batch-1 Product row must stay the Product row. The
-- transform_code itself (RANK_IN_GROUP) was reserved in the CHECK
-- constraint (sql/07) and documented in the seed comments (sql/11), but
-- _mapping_eval_rule never actually had a case for it - a rule configured
-- with transform_code = 'RANK_IN_GROUP' evaluated to UNSUPPORTED.
--
-- Tie-break for "who becomes Product when nobody's claimed it yet":
-- alphabetically smallest model_number among this variant_group_key's
-- members in the SAME BATCH (confirmed with the user 2026-09-15) - not
-- the whole catalog, since a smaller-named sibling that's never actually
-- exported to this marketplace would otherwise permanently block anyone
-- else from ever becoming Product.
--
-- Preview safety: mapping_preview_rule/mapping_preview_set/sql/65's
-- mapping-AI helper all call _mapping_eval_rule with p_batch_item_id =
-- null (only wf2_generate_field_values, the real exporter, passes a real
-- one) - that's the existing, already-relied-on signal for "is this a
-- real export or just someone browsing examples." RANK_IN_GROUP only
-- writes product_marketplaces.variant_role when p_batch_item_id is not
-- null, so clicking through examples in the field-mapping review page can
-- never accidentally lock in who's Primary. _mapping_eval_rule (and the
-- two preview wrappers that call it) drop their STABLE label accordingly
-- - they can now have a real side effect, so claiming otherwise would be
-- a lie to the planner even though preview's own call path never
-- triggers it.
-- =============================================================

create or replace function _mapping_eval_rule(
  p_product_id     uuid,
  p_mapping_set_id uuid,
  p_rule           jsonb,
  p_batch_item_id  uuid default null
) returns jsonb
language plpgsql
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

  -- ===== 变体主从（组内按型号字符串排序取名，跨批次持久化）=====
  -- 拦在通用 CANONICAL 取值流程之前：variant_group_key 为空是「不是变体」
  -- 这个有效结果，不该走下面「源值为空就报 NO_SOURCE_VALUE」那条路。
  if v_tr = 'RANK_IN_GROUP' then
    declare
      v_mkt_id      uuid;
      v_group_key   text;
      v_role        text;
      v_batch_id    uuid;
      v_min_model   text;
      v_this_model  text;
      v_first_label text := coalesce(v_cfg->>'first', 'Primary Variant');
      v_rest_label  text := coalesce(v_cfg->>'rest',  'Non-Primary Variant');
      v_empty_label text := coalesce(v_cfg->>'empty', 'Not Variant');
    begin
      select ms.marketplace_id into v_mkt_id from mapping_sets ms where ms.id = p_mapping_set_id;
      select p.variant_group_key, p.model_number into v_group_key, v_this_model
        from product_info_master p where p.id = p_product_id;

      if v_group_key is null then
        return jsonb_build_object('value', v_empty_label, 'facts', jsonb_build_object('variant_group_key', null));
      end if;

      select pm.variant_role into v_role
        from product_marketplaces pm
       where pm.product_id = p_product_id and pm.marketplace_id = v_mkt_id;

      if v_role is null then
        if exists (
          select 1 from product_marketplaces pm
          join product_info_master p on p.id = pm.product_id
         where p.variant_group_key = v_group_key
           and pm.marketplace_id = v_mkt_id
           and pm.variant_role = 'PRIMARY'
        ) then
          -- 这一组在这个平台已经有人是 Product 了，不管是不是字母序更靠前
          v_role := 'NON_PRIMARY';
        elsif p_batch_item_id is not null then
          -- 还没人是 Product：只在正式导出时决定，比较范围是同一批次里
          -- 同组的型号（不是整个 catalog —— 字母序更靠前但从没上过这个
          -- 平台的兄弟型号，不该永远卡住这一组选不出 Product）。
          select b.id into v_batch_id
            from batch_items bi join batches b on b.id = bi.batch_id
           where bi.id = p_batch_item_id;
          select min(p.model_number) into v_min_model
            from batch_items bi2
            join product_info_master p on p.id = bi2.product_id
           where bi2.batch_id = v_batch_id and p.variant_group_key = v_group_key;
          v_role := case when v_min_model = v_this_model then 'PRIMARY' else 'NON_PRIMARY' end;
        end if;

        -- 落库：只有正式导出（有 batch_item_id）才写，预览只算不存 —— 否则
        -- 光是点开字段对照页的例子看看，就会把某个型号永久定成 Product。
        -- WHERE 卫语句防一手同一事务里被别的调用抢先写过。
        if v_role is not null and p_batch_item_id is not null then
          insert into product_marketplaces (product_id, marketplace_id, variant_role)
          values (p_product_id, v_mkt_id, v_role)
          on conflict (product_id, marketplace_id) do update
            set variant_role = excluded.variant_role
          where product_marketplaces.variant_role is null;
        end if;
      end if;

      return jsonb_build_object(
        'value', case v_role
                   when 'PRIMARY'     then v_first_label
                   when 'NON_PRIMARY' then v_rest_label
                   -- 预览、还没人是 Product：乐观展示「如果现在定案会是什么样」，不落库
                   else v_first_label
                 end,
        'facts', jsonb_build_object(
          'variant_group_key', v_group_key,
          'variant_role', v_role,
          'finalized', p_batch_item_id is not null
        )
      );
    end;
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

revoke execute on function _mapping_eval_rule(uuid, uuid, jsonb, uuid) from public, anon, authenticated;

-- -------------------------------------------------------------
-- 预览接口：跟着 _mapping_eval_rule 一起去掉 stable —— 它调的函数现在
-- 真的能写（RANK_IN_GROUP，仅当 p_batch_item_id 非空时），继续声称
-- stable 是骗 planner。这两个入口自己永远传 null，实际不触发写入。
-- -------------------------------------------------------------
create or replace function mapping_preview_rule(p_product_id uuid, p_mapping_set_id uuid, p_rule jsonb)
returns jsonb
language plpgsql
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

revoke execute on function mapping_preview_rule(uuid, uuid, jsonb) from public, anon;
revoke execute on function mapping_preview_set(uuid, uuid)         from public, anon;
grant  execute on function mapping_preview_rule(uuid, uuid, jsonb) to authenticated;
grant  execute on function mapping_preview_set(uuid, uuid)         to authenticated;
