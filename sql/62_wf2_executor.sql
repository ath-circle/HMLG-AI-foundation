-- =============================================================
-- 62 · Workflow 2 执行器（核心逻辑，按架构决定放在 Supabase 这一侧）
--
-- 输入一个 batch_item，按 effective_mapping_rules 逐条算出平台字段值，
-- 写进 batch_field_values。VBA 那头只负责把结果写进 Excel 格子，
-- 不参与任何判断。
--
-- GENERATED 类型不调 LLM：内容由独立的内容生成链产出，人工审核后落在
-- reviewed_listings。这里只按 output_path 去取那张表对应的列：
--   '$.product_name'        -> reviewed_listings.product_name
--   '$.romance_copy'        -> reviewed_listings.romance_copy
--   '$.feature_bullets[2]'  -> feature_bullets 按换行拆开后的第 3 条
-- =============================================================

create or replace function wf2_generate_field_values(p_batch_item_id uuid)
returns jsonb
language plpgsql
as $$
declare
  v_item          record;
  v_product       jsonb;
  v_attrs         jsonb := '{}'::jsonb;
  v_listing       jsonb;
  v_set_chain     uuid[];
  v_primary_sheet text;
  v_rule          record;
  v_sheet         text;
  v_mf            record;
  v_asset         record;
  v_val           text;
  v_src           text;
  v_ref           text;
  v_facts         jsonb;
  v_cf            record;
  v_path          text;
  v_col           text;
  v_idx           int;
  v_group         int;
  v_pattern       text;
  v_row_idx       int;
  v_skip          int;
  v_max           int;
  v_value_type    text;
  v_written       int := 0;
  v_skipped       int := 0;
  v_issues        int := 0;
begin
  -- ---------------------------------------------------------
  -- ① 定位 batch_item，必要时补上模板/映射（接触点 ②③）
  -- ---------------------------------------------------------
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

  -- 总是按分类重新解析一次：类目专属的模板/映射优先于平台级的。
  -- 这不是覆盖别人的判断——类目映射集的 parent 就是平台级映射集，
  -- 用前者是严格的超集，平台级的规则一条不少地继承下来。
  declare
    v_cat_id uuid;
    v_tv_id  uuid;
    v_ms_id  uuid;
  begin
    v_cat_id := resolve_marketplace_category(v_item.product_id, v_item.marketplace_id);

    -- 分类路由不到就必须停下。即使 batch_item 上已经预设了 template_version_id，
    -- 那个值也不可信——实测出现过沙发沿用 Accent Chair 模板的情况，
    -- 写出来的值本身没错（都是类目无关的合规常量），但落在错误的模板上，导出即废件。
    if v_cat_id is null then
      insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
      values (v_item.batch_id, p_batch_item_id, 'WF2', 'CATEGORY_UNMAPPED', 'BLOCKING',
              format('产品分类 (%s / %s) 在该平台没有对应的模板分类，无法决定用哪套模板',
                     coalesce((select internal_category  from product_info_master where id = v_item.product_id), '?'),
                     coalesce((select internal_item_type from product_info_master where id = v_item.product_id), '?')));
      update batch_items set workflow2_status = 'FAILED' where id = p_batch_item_id;
      return jsonb_build_object('error', 'CATEGORY_UNMAPPED');
    end if;

    if v_cat_id is not null then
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
    end if;
  end;

  if v_item.template_version_id is null or v_item.mapping_set_id is null then
    insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, message)
    values (v_item.batch_id, p_batch_item_id, 'WF2', 'TEMPLATE_MAPPING_MISSING', 'BLOCKING',
            '该分类还没有启用的模板版本或映射集');
    return jsonb_build_object('error', 'TEMPLATE_MAPPING_MISSING');
  end if;

  -- ---------------------------------------------------------
  -- ② 备好事实：主档列 / 属性行 / 已审核的文案
  -- ---------------------------------------------------------
  select to_jsonb(p) into v_product from product_info_master p where p.id = v_item.product_id;

  select coalesce(jsonb_object_agg(cf.field_code,
           coalesce(a.value_text, a.value_number::text, a.value_boolean::text)), '{}'::jsonb)
    into v_attrs
    from product_attributes a
    join canonical_fields cf on cf.id = a.canonical_field_id
   where a.product_id = v_item.product_id;

  select to_jsonb(rl) into v_listing
    from reviewed_listings rl
   where rl.batch_item_id = p_batch_item_id
   order by rl.reviewed_at desc nulls last
   limit 1;

  -- 映射集继承链（value_mappings 也要沿着这条链找）
  with recursive chain as (
    select id, parent_mapping_set_id from mapping_sets where id = v_item.mapping_set_id
    union all
    select ms.id, ms.parent_mapping_set_id
      from mapping_sets ms join chain c on ms.id = c.parent_mapping_set_id
  )
  select array_agg(id) into v_set_chain from chain;

  select s->>'name' into v_primary_sheet
    from template_versions tv, jsonb_array_elements(tv.sheets) s
   where tv.id = v_item.template_version_id and s->>'role' = 'PRIMARY'
   limit 1;

  -- ---------------------------------------------------------
  -- ③ 逐条规则求值
  -- ---------------------------------------------------------
  for v_rule in
    select * from effective_mapping_rules(v_item.mapping_set_id)
  loop
    v_sheet := case when v_rule.target_sheet = 'PRIMARY' then v_primary_sheet else v_rule.target_sheet end;
    v_val := null;
    v_facts := '{}'::jsonb;
    v_value_type := null;

    select mf.id, mf.column_index into v_mf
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

    -- ===== ASSET：图片，可能一条规则展开成多行 =====
    if v_rule.source_type = 'ASSET' then
      v_skip := coalesce((v_rule.expand_config->>'skip')::int, 0);
      v_max  := coalesce((v_rule.expand_config->>'max')::int,
                         case when v_rule.expand_config is null then 1 else 999 end);
      v_row_idx := 0;
      for v_asset in
        select pa.source_url, pa.sequence_no
          from product_assets pa
         where pa.product_id = v_item.product_id
           and pa.asset_type = coalesce(v_rule.source_config->>'asset_type', 'PRODUCT')
           and pa.status = 'ACTIVE'
         order by pa.sequence_no
         offset v_skip limit v_max
      loop
        insert into batch_field_values
          (batch_item_id, marketplace_field_id, mapping_rule_id, sheet_key, row_index,
           field_instance, value_type, source_facts, system_value, final_value, export_text)
        values
          (p_batch_item_id, v_mf.id, v_rule.rule_id, v_sheet,
           case when v_rule.expand_config is null then 0 else v_row_idx end,
           v_rule.target_field_instance, 'ASSET',
           jsonb_build_object('asset_seq', v_asset.sequence_no),
           to_jsonb(v_asset.source_url), to_jsonb(v_asset.source_url), v_asset.source_url)
        on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id) do update set
          mapping_rule_id = excluded.mapping_rule_id, value_type = excluded.value_type,
          source_facts = excluded.source_facts, system_value = excluded.system_value,
          final_value = excluded.final_value, export_text = excluded.export_text;
        v_written := v_written + 1;
        v_row_idx := v_row_idx + 1;
      end loop;
      continue;
    end if;

    -- ===== 展开型的联结字段（如 Additional Images 每行都要带的料号）=====
    if v_rule.expand_config is not null and v_rule.source_type = 'CANONICAL' then
      v_ref := v_rule.source_refs->>0;
      select cf.storage_type, cf.storage_ref into v_cf from canonical_fields cf where cf.field_code = v_ref;
      v_val := case when v_cf.storage_type = 'MASTER_COLUMN'
                    then v_product->>v_cf.storage_ref else v_attrs->>v_ref end;
      v_skip := coalesce((v_rule.expand_config->>'skip')::int, 0);
      v_max  := coalesce((v_rule.expand_config->>'max')::int, 999);
      v_row_idx := 0;
      for v_asset in
        select pa.sequence_no from product_assets pa
         where pa.product_id = v_item.product_id
           and pa.asset_type = coalesce(v_rule.expand_config->'filter'->>'asset_type', 'PRODUCT')
           and pa.status = 'ACTIVE'
         order by pa.sequence_no offset v_skip limit v_max
      loop
        insert into batch_field_values
          (batch_item_id, marketplace_field_id, mapping_rule_id, sheet_key, row_index,
           field_instance, value_type, source_facts, system_value, final_value, export_text)
        values
          (p_batch_item_id, v_mf.id, v_rule.rule_id, v_sheet, v_row_idx,
           v_rule.target_field_instance, 'CANONICAL',
           jsonb_build_object(v_ref, v_val), to_jsonb(v_val), to_jsonb(v_val), v_val)
        on conflict (batch_item_id, sheet_key, row_index, marketplace_field_id) do update set
          mapping_rule_id = excluded.mapping_rule_id, value_type = excluded.value_type,
          source_facts = excluded.source_facts, system_value = excluded.system_value,
          final_value = excluded.final_value, export_text = excluded.export_text;
        v_written := v_written + 1;
        v_row_idx := v_row_idx + 1;
      end loop;
      continue;
    end if;

    -- ===== 单值字段 =====
    case v_rule.source_type

      when 'STATIC' then
        v_val := v_rule.static_value;
        v_value_type := 'STATIC';

      when 'GENERATED' then
        v_value_type := 'GENERATED';
        if v_listing is null then
          insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity, field_key, message)
          values (v_item.batch_id, p_batch_item_id, 'WF2', 'LISTING_CONTENT_MISSING', 'BLOCKING',
                  v_rule.target_field_key,
                  '这个 item 在 reviewed_listings 里没有已审核的文案，AI 字段无法填充');
          v_issues := v_issues + 1;
          v_skipped := v_skipped + 1;
          continue;
        end if;
        v_path := ltrim(v_rule.output_path, '$.');
        if v_path ~ '\[\d+\]$' then
          v_col := split_part(v_path, '[', 1);
          v_idx := (regexp_match(v_path, '\[(\d+)\]'))[1]::int;
          -- feature_bullets 是换行分隔的整块文本，按槽位拆
          v_val := (string_to_array(v_listing->>v_col, chr(10)))[v_idx + 1];
        else
          v_col := v_path;
          v_val := v_listing->>v_col;
        end if;
        v_val := nullif(btrim(coalesce(v_val, '')), '');
        v_facts := jsonb_build_object('reviewed_listing_field', v_path,
                                      'listing_id', v_listing->>'id');

      when 'CANONICAL' then
        v_ref := v_rule.source_refs->>0;
        select cf.storage_type, cf.storage_ref into v_cf
          from canonical_fields cf where cf.field_code = v_ref;
        v_src := case when v_cf.storage_type = 'MASTER_COLUMN'
                      then v_product->>v_cf.storage_ref else v_attrs->>v_ref end;
        v_facts := jsonb_build_object(v_ref, v_src);

        case v_rule.transform_code
          when 'PASSTHROUGH' then
            v_val := v_src;
            v_value_type := 'CANONICAL';

          when 'REGEX_EXTRACT' then
            v_value_type := 'COMPUTED';
            v_pattern := v_rule.transform_config->>'pattern';
            v_group   := coalesce((v_rule.transform_config->>'group')::int, 1);
            if v_src is not null then
              v_val := (regexp_match(v_src, v_pattern))[v_group];
            end if;

          when 'LOOKUP' then
            v_value_type := 'COMPUTED';
            select vm.target_value into v_val
              from value_mappings vm
             where vm.mapping_set_id = any(v_set_chain)
               and vm.target_field_key = v_rule.target_field_key
               and vm.active
               and (
                     (vm.match_type = 'EXACT'      and vm.source_value = v_src)
                  or (vm.match_type = 'NORMALIZED' and upper(btrim(vm.source_value)) = upper(btrim(v_src)))
                   )
             order by vm.priority limit 1;

            if v_val is null and v_src is not null then
              insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity,
                                        field_key, message, current_value)
              values (v_item.batch_id, p_batch_item_id, 'WF2', 'VALUE_UNMAPPED', 'BLOCKING',
                      v_rule.target_field_key,
                      format('值 "%s" 在 value_mappings 里查不到对应的平台合法值，需要人工补一行', v_src),
                      to_jsonb(v_src));
              v_issues := v_issues + 1;
            end if;

          else
            insert into batch_issues (batch_id, batch_item_id, stage, issue_type, severity,
                                      field_key, message)
            values (v_item.batch_id, p_batch_item_id, 'WF2', 'UNSUPPORTED_TRANSFORM', 'BLOCKING',
                    v_rule.target_field_key,
                    format('执行器还不支持 transform_code = %s', v_rule.transform_code));
            v_issues := v_issues + 1;
        end case;

      else
        v_skipped := v_skipped + 1;
        continue;
    end case;

    if v_val is null then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    insert into batch_field_values
      (batch_item_id, marketplace_field_id, mapping_rule_id, sheet_key, row_index,
       field_instance, value_type, source_facts, system_value, final_value, export_text)
    values
      (p_batch_item_id, v_mf.id, v_rule.rule_id, v_sheet, 0,
       v_rule.target_field_instance, v_value_type, v_facts,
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

comment on function wf2_generate_field_values is
  '一个 batch_item 的完整字段求值。GENERATED 不调 LLM，只从 reviewed_listings 取
   已审核的文案；查不到词表映射或没有文案时写 batch_issues 并继续，不静默填错值。';


-- -------------------------------------------------------------
-- 导出矩阵：VBA 唯一需要调的接口
-- 一行 = Excel 里一个格子，按 sheet / 行 / 列排好
-- -------------------------------------------------------------
create or replace function get_export_matrix(p_batch_item_id uuid)
returns table (
  sheet_name   text,
  row_index    int,
  column_index int,
  column_letter text,
  field_key    text,
  display_name text,
  export_text  text
)
language sql
stable
as $$
  select bfv.sheet_key, bfv.row_index, mf.column_index, mf.column_letter,
         mf.field_key, mf.display_name, bfv.export_text
  from batch_field_values bfv
  join marketplace_fields mf on mf.id = bfv.marketplace_field_id
  where bfv.batch_item_id = p_batch_item_id
  order by bfv.sheet_key, bfv.row_index, mf.column_index;
$$;
