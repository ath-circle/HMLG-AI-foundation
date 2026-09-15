-- =============================================================
-- 68 · 字段对照：照以前填好的模板学规则
--
-- 历史模板（Marketplace posting Templates）里本来就填着 1–22 行真实提交过的
-- 商品。把这些格子导进 template_filled_examples（scripts/import_18），
-- 再按商品对上我们的产品资料，就能不花 token 地推出大部分规则：
--   · 这一格在所有行里都等于某个产品字段        → 原样照填
--   · 等于某个产品字段里的第 N 个数字            → 取出第几个数字
--   · 我们的写法 → 平台写法一一对应（例：Gray→Gray, Taupe→Tan）→ 查对照表，对照直接用历史数据
--   · 所有行都填同一个值                         → 固定值
--   · 所有行都空着                               → 留空（直接确认，不用审）
-- 推不出来的格子才交给 AI，AI 起草时也会看到这一格以前填过什么。
--
-- 另外：
--   · 「建议留空」不再需要审批：AI 建议留空、历史全空的，直接记为已确认留空。
--   · 沿用 / 学习都拆成「内部函数 + 带权限检查的外壳」，这样可以由后台一次给所有类目跑一遍。
-- =============================================================

-- -------------------------------------------------------------
-- 历史填写实例
-- -------------------------------------------------------------
create table if not exists template_filled_examples (
  id                  bigserial primary key,
  template_version_id uuid not null references template_versions(id) on delete cascade,
  sheet_name          text not null,
  row_no              int  not null,          -- Excel 行号
  product_id          uuid references product_info_master(id) on delete set null,
  matched_by          text,                   -- MODEL / MODEL_PREFIX / UPC；null = 对不上我们的产品
  source_sku          text,                   -- 这一行用来对上产品的那个值
  column_index        int  not null,
  value               text not null,
  created_at          timestamptz not null default now()
);
create index if not exists ix_tfe_tv on template_filled_examples (template_version_id, sheet_name, column_index);

comment on table template_filled_examples is
  '历史模板里真实填过的格子（只存非空格）。一行 = 一个格子；同一 row_no 是同一个商品。
   用来从历史填法推规则（_mapping_learn）和给 AI 起草当参考。';

alter table template_filled_examples enable row level security;
drop policy if exists tfe_read on template_filled_examples;
create policy tfe_read on template_filled_examples for select to authenticated using (current_user_active());
grant select on template_filled_examples to authenticated;

-- 模板里一共有几行填过的商品（含整行都没对上产品的）
create or replace function _filled_rows(p_template_version_id uuid, p_sheet text)
returns table (n_rows int, n_matched int)
language sql
stable
as $$
  select count(distinct row_no)::int, count(distinct row_no) filter (where product_id is not null)::int
    from template_filled_examples
   where template_version_id = p_template_version_id and sheet_name = p_sheet;
$$;


-- -------------------------------------------------------------
-- 建议来源多一种 LEARNED
-- -------------------------------------------------------------
alter table mapping_rule_proposals drop constraint if exists ck_mrp_origin;
alter table mapping_rule_proposals
  add constraint ck_mrp_origin check (origin in ('AI','REUSE','LEARNED'));

-- 留空不用审：已有的待审留空建议直接确认
update mapping_rule_proposals
   set status = 'ACCEPTED', decided_at = now()
 where kind = 'LEAVE_BLANK' and status = 'PENDING';


-- -------------------------------------------------------------
-- 内部：样品（不查登录，给后台批量用；页面用的仍是带检查的 mapping_sample_products）
-- -------------------------------------------------------------
create or replace function _mapping_samples(p_mapping_set_id uuid, p_limit int)
returns uuid[]
language sql
stable
as $$
  select array(
    select p.id
      from _mapping_set_products(p_mapping_set_id) sp(id)
      join product_info_master p on p.id = sp.id
      cross join (select marketplace_id from mapping_sets where id = p_mapping_set_id) ms
     order by exists (select 1 from reviewed_listings rl
                        join batch_items bi on bi.id = rl.batch_item_id
                        join batches b on b.id = bi.batch_id
                       where bi.product_id = p.id and b.marketplace_id = _listing_marketplace(ms.marketplace_id)) desc,
              p.model_number
     limit greatest(p_limit, 1));
$$;


-- 这个类目还没有规则、也没有建议过的格子（拒绝过的 AI 建议不算，拒绝过的沿用/学习算）
create or replace function _mapping_open_fields(p_mapping_set_id uuid)
returns table (lsheet text, sheet_name text, field_key text, field_instance int, column_index int,
               display_name text, allowed_values jsonb, requirement_level text, data_type text)
language sql
stable
as $$
  with ms as (select * from mapping_sets where id = p_mapping_set_id),
  tv as (select tv.id from template_versions tv, ms
          where tv.marketplace_category_id = ms.marketplace_category_id and tv.status = 'ACTIVE'
          order by tv.version desc limit 1),
  er as (select * from effective_mapping_rules(p_mapping_set_id)),
  chain as (select unnest(_mapping_chain(p_mapping_set_id)) as id)
  select case when mf.sheet_name = _mapping_primary_sheet(mf.template_version_id) then 'PRIMARY' else mf.sheet_name end,
         mf.sheet_name, mf.field_key, mf.field_instance, mf.column_index, mf.display_name,
         mf.allowed_values, mf.requirement_level, mf.data_type
    from marketplace_fields mf
   where mf.template_version_id = (select id from tv) and mf.active
     and not exists (select 1 from er
                      where er.target_sheet = case when mf.sheet_name = _mapping_primary_sheet(mf.template_version_id) then 'PRIMARY' else mf.sheet_name end
                        and er.target_field_key = mf.field_key and er.target_field_instance = mf.field_instance)
     and not exists (select 1 from mapping_rule_proposals pr
                      where pr.mapping_set_id in (select id from chain) and pr.kind <> 'VALUES'
                        and (pr.status <> 'REJECTED' or pr.origin <> 'AI')
                        and pr.target_sheet = case when mf.sheet_name = _mapping_primary_sheet(mf.template_version_id) then 'PRIMARY' else mf.sheet_name end
                        and pr.target_field_key = mf.field_key and pr.target_field_instance = mf.field_instance);
$$;


-- -------------------------------------------------------------
-- 学习用的小工具
-- -------------------------------------------------------------
-- 两段文字有没有相通的词（忽略大小写、grey/gray、复数 s）：Dark gray ↔ Gray 算，Black ↔ Wood 不算
create or replace function _tok_overlap(a text, b text)
returns boolean
language sql
immutable
as $$
  with ta as (select distinct regexp_replace(replace(t, 'grey', 'gray'), 's$', '') as t
                from regexp_split_to_table(lower(coalesce(a, '')), '[^a-z]+') t where length(t) >= 3),
       tb as (select distinct regexp_replace(replace(t, 'grey', 'gray'), 's$', '') as t
                from regexp_split_to_table(lower(coalesce(b, '')), '[^a-z]+') t where length(t) >= 3)
  select exists (select 1 from ta join tb using (t));
$$;

-- 平台字段名和产品字段码有几个相同的词（Seat Height ↔ seat_height = 2）：几个字段都对得上时，优先名字像的
create or replace function _name_sim(p_display text, p_code text)
returns int
language sql
immutable
as $$
  select count(*)::int
    from (select distinct t from regexp_split_to_table(lower(coalesce(p_code, '')), '_') t where length(t) >= 3) c
   where lower(coalesce(p_display, '')) like '%' || c.t || '%';
$$;

-- 可以当「查对照表」来源的产品字段：颜色、材质、原产国这类「分类型」的短值。
-- 系列名、型号、尺寸原文、描述这些每个商品都不一样，样本少时会被误认成一一对应，不能用。
create or replace function _lookup_source_ok(p_code text)
returns boolean
language sql
immutable
as $$
  select p_code in ('fabric_color', 'fabric_type', 'fabric_content', 'fabric_cleaning_code', 'country_of_origin',
                    'assembly_required', 'swivel', 'arm_style', 'back_style', 'back_construction',
                    'seat_construction', 'frame_material', 'leg_finish', 'leg_material');
$$;


-- -------------------------------------------------------------
-- 照以前填好的模板学
-- -------------------------------------------------------------
create or replace function _mapping_learn(p_mapping_set_id uuid, p_actor uuid)
returns jsonb
language plpgsql
as $$
declare
  v_set     record;
  v_tv      uuid;
  v_psheet  text;
  v_rows    int;
  v_matched int;
  v_prods   uuid[];
  v_f       record;
  v_n_vals  int;
  v_n_m     int;
  v_n_dist  int;
  v_const   text;
  v_numeric boolean;
  v_groups  int;
  v_const_ok boolean;
  v_code    text;
  v_nth     int;
  v_pairs   jsonb;
  v_rule    jsonb;
  v_kind    text;
  v_conf    text;
  v_why     text;
  v_rules   int := 0;
  v_blanks  int := 0;
begin
  select ms.id, ms.marketplace_id, ms.marketplace_category_id into v_set from mapping_sets ms where ms.id = p_mapping_set_id;
  if v_set.marketplace_category_id is null then return jsonb_build_object('rules', 0, 'blanks', 0); end if;
  select tv.id into v_tv from template_versions tv
   where tv.marketplace_category_id = v_set.marketplace_category_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  v_psheet := _mapping_primary_sheet(v_tv);
  select n_rows, n_matched into v_rows, v_matched from _filled_rows(v_tv, v_psheet);
  if coalesce(v_rows, 0) = 0 then return jsonb_build_object('rules', 0, 'blanks', 0, 'no_examples', true); end if;
  v_prods := _mapping_samples(p_mapping_set_id, 5);

  -- 这个模板里对上了的商品的全部产品事实
  create temp table if not exists _lf (product_id uuid, field_code text, v text) on commit drop;
  truncate _lf;
  insert into _lf
    select x.product_id, cf.field_code, nullif(btrim(_product_fact(x.product_id, cf.field_code)), '')
      from (select distinct product_id from template_filled_examples
             where template_version_id = v_tv and sheet_name = v_psheet and product_id is not null) x
      cross join canonical_fields cf
     where cf.active;
  delete from _lf where v is null;

  for v_f in select * from _mapping_open_fields(p_mapping_set_id) f where f.lsheet = 'PRIMARY' loop
    v_rule := null; v_kind := null; v_pairs := '[]'::jsonb; v_code := null; v_nth := null;

    select count(*), count(*) filter (where product_id is not null), count(distinct lower(btrim(value))),
           min(btrim(value)),
           bool_and(btrim(value) ~ '^-?[0-9]+(\.[0-9]+)?\s*("|in\.?|inch(es)?|lbs?\.?|pounds?)?$')
      into v_n_vals, v_n_m, v_n_dist, v_const, v_numeric
      from template_filled_examples
     where template_version_id = v_tv and sheet_name = v_psheet and column_index = v_f.column_index;

    -- 这些行来自几个不同的系列：同一系列的几个颜色款，「腿色 Black」「填充 Foam」
    -- 自然都一样，不能当成全公司的固定值
    select count(distinct coalesce(p.collection_name, p.model_number)) into v_groups
      from template_filled_examples e join product_info_master p on p.id = e.product_id
     where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index;
    v_const_ok := v_const is not null and v_const !~* '^https?://'
                  and (v_groups >= 2 or (v_n_m = 0 and v_n_vals >= 3))
                  and (coalesce(jsonb_array_length(v_f.allowed_values), 0) = 0 or jsonb_exists(v_f.allowed_values, v_const));

    -- ① 以前每一行都空着 → 留空（直接确认）。必填字段空着更可能是「还没填完」
    --    （THD 下载下来的表就是这样），不能据此留空，交给 AI
    if v_n_vals = 0 and coalesce(v_f.requirement_level, '') = 'MANDATORY' then
      continue;
    elsif v_n_vals = 0 then
      v_kind := 'LEAVE_BLANK';
      v_why := format('以前填过的 %s 行里这一格都是空的', v_rows);

    else
      -- ② 文字固定值优先（数字型的固定值可能只是巧合，先看能不能对上产品字段）
      if v_n_dist = 1 and not coalesce(v_numeric, false) and v_n_vals >= 2 and v_const_ok then
        v_kind := 'RULE';
        v_rule := jsonb_build_object('source_type', 'STATIC', 'transform_code', 'CONSTANT', 'static_value', v_const);
        v_why := case when v_groups >= 2 then format('以前填的 %s 行（%s 个系列）都填「%s」', v_n_vals, v_groups, left(v_const, 60))
                      else format('以前填的 %s 行都填「%s」', v_n_vals, left(v_const, 60)) end;
      end if;

      -- ③ 原样照填：每一行（对上产品的）都等于同一个产品字段
      --    只有 1 个商品时，「1」「No」这种短值容易碰巧相等，要求值至少 4 个字符
      if v_kind is null and (v_n_m >= 2 or (v_n_m = 1 and exists (
            select 1 from template_filled_examples e
             where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index
               and e.product_id is not null and length(btrim(e.value)) >= 4))) then
        select l.field_code into v_code
          from template_filled_examples e
          join _lf l on l.product_id = e.product_id and lower(btrim(l.v)) = lower(btrim(e.value))
         where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index
         group by l.field_code
        having count(*) = v_n_m
         order by _name_sim(v_f.display_name, l.field_code) desc, l.field_code
         limit 1;
        if v_code is not null then
          v_kind := 'RULE';
          v_rule := jsonb_build_object('source_type', 'CANONICAL', 'transform_code', 'PASSTHROUGH',
                                       'source_refs', jsonb_build_array(v_code));
          v_why := format('以前填的 %s 个商品，这一格都等于产品资料的「%s」', v_n_m, v_code);
        end if;
      end if;

      -- ④ 取第几个数字：每一行都等于某个产品字段里的第 N 个数字
      --    只有 1 个商品时，小整数（1、2…）很容易碰巧对上别的字段，所以要求至少 2 个商品，
      --    或者这个数字本身够「特别」（≥ 10 或带小数）
      if v_kind is null and coalesce(v_numeric, false)
         and (v_n_m >= 2 or (v_n_m = 1 and exists (
               select 1 from template_filled_examples e
                where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index
                  and e.product_id is not null
                  and (_nth_number(e.value, 1) >= 10 or _nth_number(e.value, 1) <> trunc(_nth_number(e.value, 1)))))) then
        select l.field_code, n.i into v_code, v_nth
          from template_filled_examples e
          join _lf l on l.product_id = e.product_id
          cross join lateral (select (m[1])::numeric as num, i
                                from regexp_matches(l.v, '(-?[0-9]+(?:\.[0-9]+)?)', 'g') with ordinality as t(m, i)
                               where i <= 6) n
         where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index
           and e.product_id is not null
           and abs(n.num - _nth_number(e.value, 1)) < 0.011
         group by l.field_code, n.i
        having count(distinct e.row_no) = v_n_m
         order by _name_sim(v_f.display_name, l.field_code) desc, n.i = 1 desc, l.field_code, n.i
         limit 1;
        if v_code is not null then
          v_kind := 'RULE';
          -- 一律用「取第几个数字」：顺便把 83.00 规整成 83，和以前填的写法一致
          v_rule := jsonb_build_object('source_type', 'CANONICAL', 'transform_code', 'REGEX_EXTRACT',
                                       'source_refs', jsonb_build_array(v_code),
                                       'transform_config', jsonb_build_object('nth', v_nth));
          v_why := format('以前填的 %s 个商品，这一格都等于「%s」的第 %s 个数字', v_n_m, v_code, v_nth);
        end if;
      end if;

      -- ⑤ 查对照表：我们的写法 → 平台写法一一对应（至少 2 个商品），对照直接用历史数据
      --    只用于有平台选项的字段；来源必须是分类型字段；一半以上的对照要有相通的词
      if v_kind is null and v_n_m >= 2 and coalesce(jsonb_array_length(v_f.allowed_values), 0) > 0 then
        with g as (
          select l.field_code, upper(btrim(l.v)) as sv, min(l.v) as src, count(distinct btrim(e.value)) as nt,
                 min(btrim(e.value)) as tgt, count(*) as c, max(length(l.v)) as len
            from template_filled_examples e
            join _lf l on l.product_id = e.product_id
           where e.template_version_id = v_tv and e.sheet_name = v_psheet and e.column_index = v_f.column_index
             and e.product_id is not null and _lookup_source_ok(l.field_code)
           group by l.field_code, upper(btrim(l.v))
        ),
        cand as (
          select field_code, sum(c) as hits, count(*) as groups,
                 jsonb_agg(jsonb_build_object('source_value', src, 'target_value', tgt, 'products', c)) as pairs
            from g
           group by field_code
          -- count(*) < sum(c)：至少有一种写法对应了 2 个以上商品。否则型号这类「每个商品都不同」
          -- 的字段会被当成一一对应，毫无意义
          having bool_and(nt = 1) and max(len) <= 60 and sum(c) = v_n_m and count(*) >= 2
             and count(*) < sum(c)
             and count(distinct tgt) >= 2
             and bool_and(jsonb_exists(v_f.allowed_values, tgt))
             and avg(case when _tok_overlap(src, tgt) or lower(src) in ('true', 'false', 'yes', 'no')
                          then 1 else 0 end) >= 0.5
        )
        select field_code, pairs into v_code, v_pairs from cand order by groups desc, field_code limit 1;
        if v_code is not null then
          v_kind := 'RULE';
          v_rule := jsonb_build_object('source_type', 'CANONICAL', 'transform_code', 'LOOKUP',
                                       'source_refs', jsonb_build_array(v_code));
          v_why := format('以前填的 %s 个商品，这一格和「%s」一一对应，对照表照历史填法', v_n_m, v_code);
        else
          v_pairs := '[]'::jsonb;
        end if;
      end if;

      -- ⑥ 数字型固定值（对不上任何产品字段时才用）
      if v_kind is null and v_n_dist = 1 and v_n_vals >= 2 and v_const_ok then
        v_kind := 'RULE';
        v_rule := jsonb_build_object('source_type', 'STATIC', 'transform_code', 'CONSTANT', 'static_value', v_const);
        v_why := case when v_groups >= 2 then format('以前填的 %s 行（%s 个系列）都填「%s」', v_n_vals, v_groups, left(v_const, 60))
                      else format('以前填的 %s 行都填「%s」', v_n_vals, left(v_const, 60)) end;
      end if;
    end if;

    if v_kind is null then continue; end if;

    -- 把握：固定值看跨了几个系列（≥3 高）；从产品字段推出来的看对上了几个商品（≥2 高）
    v_conf := case when v_kind = 'LEAVE_BLANK' then 'HIGH'
                   -- 选项很多的字段（颜色、风格、材质…）是在描述商品，即使几个系列碰巧一样，也只算中等把握，
                   -- 免得「一键采用高把握」把它们一起通过；是否题、短选项才算高把握
                   when v_rule->>'source_type' = 'STATIC' then
                     case when v_groups >= 3 and coalesce(jsonb_array_length(v_f.allowed_values), 0) <= 6 then 'HIGH'
                          else 'MEDIUM' end
                   when v_n_m >= 2 then 'HIGH'
                   else 'MEDIUM' end;
    if v_rule is not null then
      v_rule := v_rule || jsonb_build_object('target_sheet', 'PRIMARY', 'target_field_key', v_f.field_key,
                                             'target_field_instance', v_f.field_instance);
    end if;

    insert into mapping_rule_proposals (mapping_set_id, origin_set_id, target_sheet, target_field_key,
                                        target_field_instance, kind, rule, value_mappings, confidence,
                                        rationale, checks, origin, status, created_by, decided_at)
    values (p_mapping_set_id, p_mapping_set_id, 'PRIMARY', v_f.field_key, v_f.field_instance,
            v_kind, v_rule, case when v_kind = 'RULE' then v_pairs end, v_conf, v_why,
            case when v_rule is not null then _mapping_try_rule(p_mapping_set_id, v_rule, v_pairs, v_prods) end,
            'LEARNED', case when v_kind = 'LEAVE_BLANK' then 'ACCEPTED' else 'PENDING' end, p_actor,
            case when v_kind = 'LEAVE_BLANK' then now() end)
    on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
      where status = 'PENDING' do nothing;
    if v_kind = 'LEAVE_BLANK' then v_blanks := v_blanks + 1; else v_rules := v_rules + 1; end if;
  end loop;

  return jsonb_build_object('rules', v_rules, 'blanks', v_blanks, 'rows', v_rows, 'matched', v_matched);
end;
$$;

create or replace function mapping_learn_from_examples(p_mapping_set_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  return _mapping_learn(p_mapping_set_id, auth.uid());
end;
$$;


-- -------------------------------------------------------------
-- 沿用同名字段：拆成内部函数 + 外壳（逻辑同 sql/66）
-- -------------------------------------------------------------
create or replace function _mapping_reuse(p_mapping_set_id uuid, p_actor uuid)
returns jsonb
language plpgsql
as $$
declare
  v_set     record;
  v_tv      uuid;
  v_primary text;
  v_prods   uuid[];
  v_n       int;
begin
  select ms.id, ms.marketplace_id, ms.marketplace_category_id, ms.parent_mapping_set_id into v_set
    from mapping_sets ms where ms.id = p_mapping_set_id;
  if v_set.marketplace_category_id is null then
    return jsonb_build_object('saved', 0);
  end if;
  select tv.id into v_tv from template_versions tv
   where tv.marketplace_category_id = v_set.marketplace_category_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  v_primary := _mapping_primary_sheet(v_tv);
  v_prods   := _mapping_samples(p_mapping_set_id, 5);

  with todo as (
    select f.*, lower(btrim(f.display_name)) as nm
      from _mapping_open_fields(p_mapping_set_id) f
     where nullif(btrim(f.display_name), '') is not null
  ),
  sib as (
    select ms2.id as sib_set, mc2.category_name as sib_cat, r.*, mr.updated_at as rule_updated,
           lower(btrim(mf2.display_name)) as nm
      from mapping_sets ms2
      join marketplace_categories mc2 on mc2.id = ms2.marketplace_category_id
      join template_versions tv2 on tv2.marketplace_category_id = ms2.marketplace_category_id and tv2.status = 'ACTIVE'
      cross join lateral effective_mapping_rules(ms2.id) r
      join mapping_rules mr on mr.id = r.rule_id
      join marketplace_fields mf2
        on mf2.template_version_id = tv2.id and mf2.active
       and mf2.field_key = r.target_field_key and mf2.field_instance = r.target_field_instance
       and (case when mf2.sheet_name = _mapping_primary_sheet(tv2.id) then 'PRIMARY' else mf2.sheet_name end) = r.target_sheet
     where ms2.marketplace_id = v_set.marketplace_id and ms2.status = 'ACTIVE'
       and ms2.id <> p_mapping_set_id
  ),
  cand as (
    select distinct on (t.lsheet, t.field_key, t.field_instance)
           t.lsheet, t.field_key, t.field_instance, t.allowed_values, s.*
      from todo t
      join sib s on s.nm = t.nm and s.target_sheet = t.lsheet and s.target_field_instance = t.field_instance
     where s.source_type <> 'STATIC'
        or coalesce(jsonb_array_length(t.allowed_values), 0) = 0
        or jsonb_exists(t.allowed_values, s.static_value)
     order by t.lsheet, t.field_key, t.field_instance, s.rule_updated desc
  ),
  prepared as (
    select c.*,
           jsonb_build_object(
             'target_sheet', c.lsheet, 'target_field_key', c.field_key, 'target_field_instance', c.field_instance,
             'source_type', c.source_type, 'source_refs', c.source_refs, 'source_config', c.source_config,
             'transform_code', c.transform_code, 'transform_config', c.transform_config,
             'static_value', c.static_value, 'output_path', c.output_path, 'expand_config', c.expand_config) as rule,
           case when c.transform_code = 'LOOKUP' then
             (select nullif(jsonb_agg(jsonb_build_object('source_value', vm.source_value,
                                                         'target_value', vm.target_value, 'products', null)), '[]'::jsonb)
                from value_mappings vm
               where vm.mapping_set_id = any(_mapping_chain(c.sib_set)) and vm.active
                 and vm.target_field_key = c.target_field_key
                 and (coalesce(jsonb_array_length(c.allowed_values), 0) = 0
                      or jsonb_exists(c.allowed_values, vm.target_value)))
           else '[]'::jsonb end as pairs
      from cand c
  )
  insert into mapping_rule_proposals (mapping_set_id, origin_set_id, target_sheet, target_field_key,
                                      target_field_instance, kind, rule, value_mappings, confidence,
                                      rationale, checks, origin, created_by)
  -- 字段码完全相同、又不依赖平台选项的，放平台通用：审一次，所有类目都用
  select case when p.field_key = p.target_field_key and v_set.parent_mapping_set_id is not null
                   and p.source_type <> 'STATIC' and p.transform_code <> 'LOOKUP'
              then v_set.parent_mapping_set_id else p_mapping_set_id end,
         p_mapping_set_id, p.lsheet, p.field_key, p.field_instance, 'RULE', p.rule, p.pairs,
         'HIGH', format('沿用「%s」同名字段已采用的规则', p.sib_cat),
         _mapping_try_rule(p_mapping_set_id, p.rule, p.pairs, v_prods), 'REUSE', p_actor
    from prepared p
  on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
    where status = 'PENDING' do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('saved', v_n);
end;
$$;

create or replace function mapping_reuse_by_name(p_mapping_set_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  return _mapping_reuse(p_mapping_set_id, auth.uid());
end;
$$;


-- -------------------------------------------------------------
-- AI 起草保存：留空直接确认（其余同 sql/65）
-- -------------------------------------------------------------
create or replace function mapping_ai_save(p_mapping_set_id uuid, p_items jsonb, p_model text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chain  uuid[];
  v_prods  uuid[];
  v_it     jsonb;
  v_target uuid;
  v_rule   jsonb;
  v_kind   text;
  v_n      int := 0;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  v_chain := _mapping_chain(p_mapping_set_id);
  v_prods := _mapping_samples(p_mapping_set_id, 5);

  for v_it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_target := coalesce((v_it->>'target_set_id')::uuid, p_mapping_set_id);
    if not v_target = any(v_chain) then
      continue;
    end if;
    v_kind := v_it->>'kind';
    v_rule := case when v_kind = 'RULE' then
                v_it->'rule' || jsonb_build_object('target_sheet', v_it->>'sheet',
                                                   'target_field_key', v_it->>'key',
                                                   'target_field_instance', coalesce((v_it->>'inst')::int, 1))
              end;
    insert into mapping_rule_proposals (mapping_set_id, origin_set_id, target_sheet, target_field_key,
                                        target_field_instance, kind, rule, value_mappings, confidence,
                                        rationale, checks, model, status, decided_at, created_by)
    values (v_target, p_mapping_set_id, v_it->>'sheet', v_it->>'key', coalesce((v_it->>'inst')::int, 1),
            v_kind, v_rule,
            case when v_rule->>'transform_code' = 'LOOKUP' then null else '[]'::jsonb end,
            coalesce(v_it->>'confidence', 'MEDIUM'), left(v_it->>'rationale', 1000),
            case when v_rule is not null then _mapping_try_rule(p_mapping_set_id, v_rule, null, v_prods) end,
            p_model,
            case when v_kind = 'LEAVE_BLANK' then 'ACCEPTED' else 'PENDING' end,
            case when v_kind = 'LEAVE_BLANK' then now() end,
            auth.uid())
    on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
      where status = 'PENDING' do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return jsonb_build_object('saved', v_n);
end;
$$;


-- -------------------------------------------------------------
-- 给 AI 起草当参考：这些格子以前填过什么（最多 3 个不同的值）
-- -------------------------------------------------------------
create or replace function mapping_past_values(p_mapping_set_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tv  uuid;
  v_out jsonb;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  select tv.id into v_tv
    from template_versions tv join mapping_sets ms on ms.marketplace_category_id = tv.marketplace_category_id
   where ms.id = p_mapping_set_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  select coalesce(jsonb_object_agg(k, vals), '{}'::jsonb) into v_out
    from (select (case when mf.sheet_name = _mapping_primary_sheet(v_tv) then 'PRIMARY' else mf.sheet_name end)
                   || '|' || mf.field_key || '|' || mf.field_instance as k,
                 (select jsonb_agg(v) from (select distinct left(e.value, 150) as v
                                              from template_filled_examples e
                                             where e.template_version_id = v_tv and e.sheet_name = mf.sheet_name
                                               and e.column_index = mf.column_index
                                             limit 3) d) as vals
            from marketplace_fields mf
           where mf.template_version_id = v_tv and mf.active) x
   where vals is not null;
  return v_out;
end;
$$;


-- -------------------------------------------------------------
-- 权限
-- -------------------------------------------------------------
revoke execute on function _filled_rows(uuid, text)          from public, anon, authenticated;
revoke execute on function _mapping_samples(uuid, int)       from public, anon, authenticated;
revoke execute on function _mapping_open_fields(uuid)        from public, anon, authenticated;
revoke execute on function _mapping_learn(uuid, uuid)        from public, anon, authenticated;
revoke execute on function _tok_overlap(text, text)          from public, anon, authenticated;
revoke execute on function _name_sim(text, text)             from public, anon, authenticated;
revoke execute on function _lookup_source_ok(text)           from public, anon, authenticated;
revoke execute on function _mapping_reuse(uuid, uuid)        from public, anon, authenticated;

revoke execute on function mapping_learn_from_examples(uuid) from public, anon;
revoke execute on function mapping_reuse_by_name(uuid)       from public, anon;
revoke execute on function mapping_ai_save(uuid, jsonb, text) from public, anon;
revoke execute on function mapping_past_values(uuid)         from public, anon;
grant  execute on function mapping_learn_from_examples(uuid) to authenticated;
grant  execute on function mapping_reuse_by_name(uuid)       to authenticated;
grant  execute on function mapping_ai_save(uuid, jsonb, text) to authenticated;
grant  execute on function mapping_past_values(uuid)         to authenticated;
