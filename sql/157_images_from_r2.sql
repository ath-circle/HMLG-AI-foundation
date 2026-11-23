-- =============================================================
-- 157_images_from_r2.sql · Image columns read the R2 photos, not the website's image links
--
-- product_assets held the website export's "Image Link" URLs (70k rows). The ERP has no images, and the
-- Photo Upload page already puts the photos in R2 (r2_media_files), which is also what the LLM photo uses
-- (sql/119). The three places that read product_assets now read R2 instead, through product_image_urls():
--   _mapping_eval_rule          image columns of the marketplace templates (ASSET rules)
--   wf2_generate_field_values   the same, when a batch writes its field values
--   mapping_ai_context          the "how many products have images" count shown to the mapping assistant
--
-- A model's images = its R2 photos in the "walmart" folder (jpg/png, ordered by the _N suffix of the file
-- name); a model with none there falls back to its "wholesale" photo. Links are the public R2 address
-- (app_settings.r2_image_base) with the key's path segments percent-encoded, the same shape the Photo Upload
-- page exports. A model without an uploaded photo has no image (NO_IMAGE), as before for a model without assets.
-- The product_assets rows themselves are cleared in sql/158.
-- =============================================================

create table if not exists app_settings (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);
alter table app_settings enable row level security;
revoke all on app_settings from public, anon, authenticated;
grant all on app_settings to service_role;

insert into app_settings (key, value) values ('r2_image_base', 'https://images.homelegance.work')
on conflict (key) do nothing;

create or replace function r2_url_encode(p_text text) returns text
language plpgsql
immutable
as $$
declare
  v_out text := '';
  v_ch  text;
  v_b   bytea;
  i     int;
begin
  -- like encodeURIComponent: letters, digits and - _ . ! ~ * ' ( ) stay, everything else becomes %XX per UTF-8 byte
  for v_ch in select regexp_split_to_table(p_text, '') loop
    if v_ch ~ '^[A-Za-z0-9_.!~*''()-]$' then
      v_out := v_out || v_ch;
    else
      v_b := convert_to(v_ch, 'UTF8');
      for i in 0 .. length(v_b) - 1 loop
        v_out := v_out || '%' || upper(lpad(to_hex(get_byte(v_b, i)), 2, '0'));
      end loop;
    end if;
  end loop;
  return v_out;
end;
$$;

create or replace function r2_public_url(p_key text) returns text
language sql
stable
as $$
  select rtrim((select value from app_settings where key = 'r2_image_base'), '/') || '/' ||
         (select string_agg(r2_url_encode(seg), '/' order by ord)
            from regexp_split_to_table(p_key, '/') with ordinality as t(seg, ord))
$$;

create or replace function product_image_urls(p_product_id uuid)
returns table (seq int, url text)
language sql
stable
as $$
  with files as (
    -- the same photo can sit in two folders of one marketplace (e.g. walmart/1198-1/... and walmart/1198/...):
    -- one per file name, the newest upload
    select distinct on (r.marketplace, r.file_name) r.marketplace, r.r2_key, r.file_name,
           coalesce((regexp_match(r.file_name, '_(\d+)\.[A-Za-z0-9]+$'))[1]::int, 0) as n
    from product_info_master p
    join r2_media_files r on r.model_number = p.model_number
    where p.id = p_product_id
      and r.marketplace in ('walmart', 'wholesale')
      and lower(r.r2_key) ~ '\.(jpe?g|png)$'
    order by r.marketplace, r.file_name, r.uploaded_at desc
  ), pick as (
    select * from files where marketplace = 'walmart'
    union all
    select * from files where marketplace = 'wholesale' and not exists (select 1 from files where marketplace = 'walmart')
  )
  select (row_number() over (order by n, file_name))::int, r2_public_url(r2_key) from pick
$$;

revoke execute on function r2_url_encode(text), r2_public_url(text), product_image_urls(uuid) from public, anon, authenticated;
grant execute on function r2_url_encode(text), r2_public_url(text), product_image_urls(uuid) to service_role;


CREATE OR REPLACE FUNCTION public._mapping_eval_rule(p_product_id uuid, p_mapping_set_id uuid, p_rule jsonb, p_batch_item_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
  -- ===== å›ºå®šå€¼ =====
  if v_src_type = 'STATIC' then
    if nullif(p_rule->>'static_value', '') is null then
      return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'static_value');
    end if;
    return jsonb_build_object('value', p_rule->>'static_value', 'facts', v_facts);
  end if;

  -- ===== äº§å“å›¾ç‰‡ =====
  if v_src_type = 'ASSET' then
    if p_rule->'expand_config' is not null and jsonb_typeof(p_rule->'expand_config') = 'object' then
      -- å­ sheet é€è¡Œå±•å¼€ï¼šä»Žç¬¬ skip+1 å¼ å¼€å§‹ï¼Œæœ€å¤š max å¼ 
      v_skip := coalesce((p_rule->'expand_config'->>'skip')::int, 0);
      v_max  := coalesce((p_rule->'expand_config'->>'max')::int, 20);
      select coalesce(jsonb_agg(x.source_url order by x.sequence_no), '[]'::jsonb) into v_vals
        from (select i.url as source_url, i.seq as sequence_no from product_image_urls(p_product_id) i
               where coalesce(v_scfg->>'asset_type', 'PRODUCT') = 'PRODUCT'
               order by i.seq offset v_skip limit v_max) x;
      if jsonb_array_length(v_vals) = 0 then
        return jsonb_build_object('error', 'NO_IMAGE', 'facts', jsonb_build_object('start', v_skip + 1));
      end if;
      return jsonb_build_object('value', v_vals->>0, 'values', v_vals,
                                'facts', jsonb_build_object('start', v_skip + 1, 'rows', jsonb_array_length(v_vals)));
    end if;

    v_n := greatest(coalesce((v_scfg->>'nth')::int, 1), 1);
    select i.url into v_val
      from product_image_urls(p_product_id) i
     where coalesce(v_scfg->>'asset_type', 'PRODUCT') = 'PRODUCT'
     order by i.seq
     offset v_n - 1 limit 1;
    v_facts := jsonb_build_object('nth', v_n);
    if v_val is null then
      return jsonb_build_object('error', 'NO_IMAGE', 'facts', v_facts);
    end if;
    return jsonb_build_object('value', v_val, 'facts', v_facts);
  end if;

  -- ===== å¥—è£…ç»„ä»¶ =====
  if v_src_type = 'RELATION' then
    if coalesce(v_cfg->>'mode', 'count') = 'count' then
      select sum(r.quantity) into v_num
        from product_relations r
       where r.parent_product_id = p_product_id and r.active;
      if v_num is null then
        -- ä¸æ˜¯å¥—è£…ï¼šå®ƒè‡ªå·±å°±æ˜¯ 1 ä»¶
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

  -- ===== å·²å®¡æ ¸çš„ AI æ–‡æ¡ˆ =====
  if v_src_type = 'GENERATED' then
    if p_batch_item_id is not null then
      select to_jsonb(rl) into v_listing
        from reviewed_listings rl
       where rl.batch_item_id = p_batch_item_id
       order by rl.reviewed_at desc nulls last
       limit 1;
    else
      -- é¢„è§ˆæ²¡æœ‰æ‰¹æ¬¡ï¼šå–è¿™ä¸ªäº§å“åœ¨è¯¥å¹³å°æœ€è¿‘ä¸€æ¬¡å®¡æ ¸è¿‡çš„æ–‡æ¡ˆ
      -- ï¼ˆå­å¹³å°ç”¨æ¯å¹³å°çš„æ–‡æ¡ˆï¼Œæ¯”å¦‚ HD_ITEM_CREATE ç”¨ HD çš„ï¼‰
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
    if v_path = 'romance_copy' then v_path := 'product_description'; end if;
    if v_path = '' then
      return jsonb_build_object('error', 'MISSING_PARAM', 'detail', 'output_path');
    end if;
    if v_path ~ '\[\d+\]$' then
      v_col := split_part(v_path, '[', 1);
      v_n   := (regexp_match(v_path, '\[(\d+)\]'))[1]::int;
      -- feature_bullets æ˜¯æ¢è¡Œåˆ†éš”çš„æ•´å—æ–‡æœ¬ï¼ŒæŒ‰æ§½ä½æ‹†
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

  -- ===== å˜ä½“ä¸»ä»Žï¼ˆç»„å†…æŒ‰åž‹å·å­—ç¬¦ä¸²æŽ’åºå–åï¼Œè·¨æ‰¹æ¬¡æŒä¹…åŒ–ï¼‰=====
  -- æ‹¦åœ¨é€šç”¨ CANONICAL å–å€¼æµç¨‹ä¹‹å‰ï¼švariant_group_key ä¸ºç©ºæ˜¯ã€Œä¸æ˜¯å˜ä½“ã€
  -- è¿™ä¸ªæœ‰æ•ˆç»“æžœï¼Œä¸è¯¥èµ°ä¸‹é¢ã€Œæºå€¼ä¸ºç©ºå°±æŠ¥ NO_SOURCE_VALUEã€é‚£æ¡è·¯ã€‚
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
          -- è¿™ä¸€ç»„åœ¨è¿™ä¸ªå¹³å°å·²ç»æœ‰äººæ˜¯ Product äº†ï¼Œä¸ç®¡æ˜¯ä¸æ˜¯å­—æ¯åºæ›´é å‰
          v_role := 'NON_PRIMARY';
        elsif p_batch_item_id is not null then
          -- è¿˜æ²¡äººæ˜¯ Productï¼šåªåœ¨æ­£å¼å¯¼å‡ºæ—¶å†³å®šï¼Œæ¯”è¾ƒèŒƒå›´æ˜¯åŒä¸€æ‰¹æ¬¡é‡Œ
          -- åŒç»„çš„åž‹å·ï¼ˆä¸æ˜¯æ•´ä¸ª catalog â€”â€” å­—æ¯åºæ›´é å‰ä½†ä»Žæ²¡ä¸Šè¿‡è¿™ä¸ª
          -- å¹³å°çš„å…„å¼Ÿåž‹å·ï¼Œä¸è¯¥æ°¸è¿œå¡ä½è¿™ä¸€ç»„é€‰ä¸å‡º Productï¼‰ã€‚
          select b.id into v_batch_id
            from batch_items bi join batches b on b.id = bi.batch_id
           where bi.id = p_batch_item_id;
          select min(p.model_number) into v_min_model
            from batch_items bi2
            join product_info_master p on p.id = bi2.product_id
           where bi2.batch_id = v_batch_id and p.variant_group_key = v_group_key;
          v_role := case when v_min_model = v_this_model then 'PRIMARY' else 'NON_PRIMARY' end;
        end if;

        -- è½åº“ï¼šåªæœ‰æ­£å¼å¯¼å‡ºï¼ˆæœ‰ batch_item_idï¼‰æ‰å†™ï¼Œé¢„è§ˆåªç®—ä¸å­˜ â€”â€” å¦åˆ™
        -- å…‰æ˜¯ç‚¹å¼€å­—æ®µå¯¹ç…§é¡µçš„ä¾‹å­çœ‹çœ‹ï¼Œå°±ä¼šæŠŠæŸä¸ªåž‹å·æ°¸ä¹…å®šæˆ Productã€‚
        -- WHERE å«è¯­å¥é˜²ä¸€æ‰‹åŒä¸€äº‹åŠ¡é‡Œè¢«åˆ«çš„è°ƒç”¨æŠ¢å…ˆå†™è¿‡ã€‚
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
                   -- é¢„è§ˆã€è¿˜æ²¡äººæ˜¯ Productï¼šä¹è§‚å±•ç¤ºã€Œå¦‚æžœçŽ°åœ¨å®šæ¡ˆä¼šæ˜¯ä»€ä¹ˆæ ·ã€ï¼Œä¸è½åº“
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

  -- ===== ä»Žäº§å“èµ„æ–™å–å€¼ =====

  -- æ‹¼æŽ¥ï¼šæ¨¡æ¿é‡Œ {å­—æ®µç } é€ä¸ªæ›¿æ¢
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
$function$;


CREATE OR REPLACE FUNCTION public.wf2_generate_field_values(p_batch_item_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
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
        select i.url as source_url, i.seq as sequence_no
          from product_image_urls(v_item.product_id) i
         where coalesce(v_rule.expand_config->'filter'->>'asset_type',
                        v_rule.source_config->>'asset_type', 'PRODUCT') = 'PRODUCT'
         order by i.seq offset v_skip limit v_max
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
$function$;


CREATE OR REPLACE FUNCTION public.mapping_ai_context(p_mapping_set_id uuid, p_limit integer DEFAULT 12)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_set      record;
  v_tv       uuid;
  v_primary  text;
  v_chain    uuid[];
  v_prods    uuid[];
  v_fields   jsonb;
  v_remain   int;
  v_catalog  jsonb;
  v_examples jsonb;
  v_listings int;
  v_imgs     int;
  v_setsn    int;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;

  select ms.id, ms.mapping_code, ms.marketplace_id, ms.marketplace_category_id, ms.parent_mapping_set_id,
         m.marketplace_code, m.marketplace_name, mc.category_name
    into v_set
    from mapping_sets ms
    join marketplaces m on m.id = ms.marketplace_id
    left join marketplace_categories mc on mc.id = ms.marketplace_category_id
   where ms.id = p_mapping_set_id;
  if v_set.marketplace_category_id is null then
    raise exception '只能在类目的映射集上起草' using errcode = '22023';
  end if;

  select tv.id into v_tv from template_versions tv
   where tv.marketplace_category_id = v_set.marketplace_category_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  v_primary := _mapping_primary_sheet(v_tv);
  v_chain   := _mapping_chain(p_mapping_set_id);
  v_prods   := array(select _mapping_set_products(p_mapping_set_id, 300));

  -- 待起草的格子：没有生效规则、链上也没有建议过（采用/拒绝过的都不再提）
  -- 子表只处理图片表：其余子表（纸箱、文件、视频）目前没有对应的数据来源
  with er as (select * from effective_mapping_rules(p_mapping_set_id)),
  f as (
    select mf.*, case when mf.sheet_name = v_primary then 'PRIMARY' else mf.sheet_name end as lsheet
      from marketplace_fields mf
     where mf.template_version_id = v_tv and mf.active
  ),
  stats as (
    select mf2.field_key,
           count(distinct mf2.template_version_id) as n_tpl,
           count(distinct coalesce(mf2.allowed_values, '[]'::jsonb)) as n_av
      from marketplace_fields mf2
      join template_versions tv2 on tv2.id = mf2.template_version_id and tv2.status = 'ACTIVE'
     where tv2.marketplace_id = v_set.marketplace_id and mf2.active
     group by 1
  ),
  todo as (
    select f.*, st.n_tpl, st.n_av
      from f
      left join stats st on st.field_key = f.field_key
     where (f.lsheet = 'PRIMARY' or f.sheet_name ilike '%image%')
       and not exists (select 1 from er
                        where er.target_sheet = f.lsheet and er.target_field_key = f.field_key
                          and er.target_field_instance = f.field_instance)
       and not exists (select 1 from mapping_rule_proposals pr
                        where pr.mapping_set_id = any(v_chain) and pr.kind <> 'VALUES'
                          and pr.target_sheet = f.lsheet and pr.target_field_key = f.field_key
                          and pr.target_field_instance = f.field_instance)
  )
  select (select count(*) from todo),
         (select coalesce(jsonb_agg(x.j order by x.ord1, x.ord2, x.ord3), '[]'::jsonb)
            from (select jsonb_build_object(
                           'sheet', t.lsheet, 'sheet_name', t.sheet_name,
                           'key', t.field_key, 'inst', t.field_instance,
                           'name', t.display_name, 'group', t.field_group,
                           'help', left(t.help_text, 400),
                           'type', t.data_type, 'type_raw', left(t.data_type_raw, 120), 'unit', t.unit,
                           'req', t.requirement_level, 'multi', t.is_multi_value, 'delim', t.value_delimiter,
                           'allowed', coalesce(t.allowed_values, '[]'::jsonb),
                           'default', t.default_value,
                           'n_tpl', coalesce(t.n_tpl, 1), 'av_same', coalesce(t.n_av, 1) = 1) as j,
                         case t.requirement_level when 'MANDATORY' then 0 when 'CONDITIONAL' then 1
                                                  when 'RECOMMENDED' then 2 else 3 end as ord1,
                         (t.lsheet <> 'PRIMARY')::int as ord2,
                         t.column_index as ord3
                    from todo t
                   order by 2, 3, 4
                   limit greatest(p_limit, 0)) x)
    into v_remain, v_fields;

  -- 产品资料目录：这个类目的产品在每个字段上有多少有值、最常见的几个写法
  with vals as (
    select cf.field_code, nullif(btrim(_product_fact(pid, cf.field_code)), '') as v
      from unnest(v_prods) pid
      cross join canonical_fields cf
     where cf.active
  ),
  -- distinct：有几种不同写法。写法很多的是长文本（简述、卖点），不能用查对照表
  cnt as (select field_code, count(v) as filled, count(distinct upper(v)) as n_distinct from vals group by 1),
  top as (
    select field_code, jsonb_agg(left(v, 120) order by c desc) as samples
      from (select field_code, v, count(*) as c,
                   row_number() over (partition by field_code order by count(*) desc) as rn
              from vals where v is not null group by 1, 2) t
     where rn <= 4
     group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'code', cf.field_code, 'name', cf.display_name, 'type', cf.data_type,
           'unit', nullif(cf.default_unit, ''), 'filled', coalesce(cnt.filled, 0),
           'distinct', coalesce(cnt.n_distinct, 0),
           'samples', coalesce(top.samples, '[]'::jsonb)) order by cf.field_code), '[]'::jsonb)
    into v_catalog
    from canonical_fields cf
    left join cnt on cnt.field_code = cf.field_code
    left join top on top.field_code = cf.field_code
   where cf.active;

  select count(distinct bi.product_id) into v_listings
    from reviewed_listings rl
    join batch_items bi on bi.id = rl.batch_item_id
    join batches b on b.id = bi.batch_id
   where b.marketplace_id = _listing_marketplace(v_set.marketplace_id) and bi.product_id = any(v_prods);
  select count(*) into v_imgs
    from unnest(v_prods) as pid
   where exists (select 1 from product_image_urls(pid));
  select count(distinct r.parent_product_id) into v_setsn
    from product_relations r
   where r.parent_product_id = any(v_prods) and r.active;

  -- 已采用的规则当范例：同平台优先
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v_examples
    from (select m.marketplace_code as mp, r.target_sheet as sheet, r.target_field_key as key,
                 (select mf.display_name from marketplace_fields mf
                   where mf.marketplace_id = ms.marketplace_id and mf.field_key = r.target_field_key
                   limit 1) as name,
                 r.source_type, r.transform_code, r.source_refs, r.source_config, r.transform_config,
                 r.static_value, r.output_path
            from mapping_rules r
            join mapping_sets ms on ms.id = r.mapping_set_id
            join marketplaces m on m.id = ms.marketplace_id
           where r.active
           order by (ms.marketplace_id = v_set.marketplace_id) desc, r.updated_at desc
           limit 60) x;

  return jsonb_build_object(
    'set', jsonb_build_object('id', v_set.id, 'code', v_set.mapping_code,
                              'marketplace', v_set.marketplace_code, 'marketplace_name', v_set.marketplace_name,
                              'category', v_set.category_name, 'common_id', v_set.parent_mapping_set_id),
    'fields', v_fields,
    'remaining', v_remain,
    'products', coalesce(array_length(v_prods, 1), 0),
    'listings', v_listings,
    'with_images', v_imgs,
    'sets', v_setsn,
    'catalog', v_catalog,
    'examples', v_examples);
end;
$function$;
