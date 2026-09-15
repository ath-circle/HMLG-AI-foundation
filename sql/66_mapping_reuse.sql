-- =============================================================
-- 66 · 字段对照：按字段名沿用其他类目已采用的规则
--
-- 为什么需要：平台通用映射集是按「字段码」共享的，但 Wayfair 给同一个
-- 字段在每个类目用不同的编号（Upholstery Color 在 5 个类目分别是
-- 377832 / 377844 / 377849 / 377852 / 377944），按编号永远对不上，
-- 结果每个类目都得重新审一遍。Amazon、Overstock 也有少量同名不同码。
--
-- 做法：同一平台里，别的类目已经采用（人点过）的规则，如果本类目有
-- 同名字段（同一逻辑工作表、同一个第几个），就生成一条「沿用」建议：
--   · 不调 AI、不花钱，确定性复制；
--   · 固定值必须在本字段的平台选项里，否则不沿用（交给 AI 起草）；
--   · 查对照表连对照一起带过来，只带目标值在本字段选项里的那些。
-- 仍然只是建议，人点采用才写进 mapping_rules。
-- =============================================================

alter table mapping_rule_proposals
  add column if not exists origin text not null default 'AI';

do $$ begin
  alter table mapping_rule_proposals
    add constraint ck_mrp_origin check (origin in ('AI','REUSE'));
exception when duplicate_object then null;
end $$;

comment on column mapping_rule_proposals.origin is
  'AI = 模型起草；REUSE = 沿用同平台其他类目同名字段已采用的规则（sql/66）';


create or replace function mapping_reuse_by_name(p_mapping_set_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_set     record;
  v_tv      uuid;
  v_primary text;
  v_chain   uuid[];
  v_prods   uuid[];
  v_n       int;
  v_parent  uuid;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  select ms.id, ms.marketplace_id, ms.marketplace_category_id, ms.parent_mapping_set_id into v_set
    from mapping_sets ms where ms.id = p_mapping_set_id;
  v_parent := v_set.parent_mapping_set_id;
  if v_set.marketplace_category_id is null then
    return jsonb_build_object('saved', 0);
  end if;
  select tv.id into v_tv from template_versions tv
   where tv.marketplace_category_id = v_set.marketplace_category_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  v_primary := _mapping_primary_sheet(v_tv);
  v_chain   := _mapping_chain(p_mapping_set_id);
  v_prods   := array(select s.product_id from mapping_sample_products(p_mapping_set_id, null, 5) s);

  with er as (select * from effective_mapping_rules(p_mapping_set_id)),
  f as (
    select mf.*, case when mf.sheet_name = v_primary then 'PRIMARY' else mf.sheet_name end as lsheet,
           lower(btrim(mf.display_name)) as nm
      from marketplace_fields mf
     where mf.template_version_id = v_tv and mf.active and nullif(btrim(mf.display_name), '') is not null
  ),
  todo as (
    select f.* from f
     where not exists (select 1 from er where er.target_sheet = f.lsheet and er.target_field_key = f.field_key
                                          and er.target_field_instance = f.field_instance)
       and not exists (select 1 from mapping_rule_proposals pr
                        -- 拒绝过的 AI 建议不挡沿用（别的类目人已经定了规则）；拒绝过的沿用不再提
                        where pr.mapping_set_id = any(v_chain) and pr.kind <> 'VALUES'
                          and (pr.status <> 'REJECTED' or pr.origin = 'REUSE')
                          and pr.target_sheet = f.lsheet and pr.target_field_key = f.field_key
                          and pr.target_field_instance = f.field_instance)
  ),
  -- 同平台其他类目：它们的模板字段 + 各自生效的规则（含继承来的）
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
  select case when p.field_key = p.target_field_key and v_parent is not null
                   and p.source_type <> 'STATIC' and p.transform_code <> 'LOOKUP'
              then v_parent else p_mapping_set_id end,
         p_mapping_set_id, p.lsheet, p.field_key, p.field_instance, 'RULE', p.rule, p.pairs,
         'HIGH', format('沿用「%s」同名字段已采用的规则', p.sib_cat),
         _mapping_try_rule(p_mapping_set_id, p.rule, p.pairs, v_prods), 'REUSE', auth.uid()
    from prepared p
  on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
    where status = 'PENDING' do nothing;
  get diagnostics v_n = row_count;
  return jsonb_build_object('saved', v_n);
end;
$$;


-- 列表加上 origin（返回列变了，只能先删再建）
drop function if exists mapping_proposals(uuid, uuid);
create function mapping_proposals(p_mapping_set_id uuid, p_product_id uuid default null)
returns table (id uuid, mapping_set_id uuid, is_common boolean, target_sheet text, target_field_key text,
               target_field_instance int, kind text, rule jsonb, value_mappings jsonb, confidence text,
               rationale text, checks jsonb, status text, origin text, example jsonb)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_chain uuid[];
begin
  if not current_user_active() then
    raise exception '需要登录' using errcode = '42501';
  end if;
  v_chain := _mapping_chain(p_mapping_set_id);
  return query
    select pr.id, pr.mapping_set_id, pr.mapping_set_id <> p_mapping_set_id,
           pr.target_sheet, pr.target_field_key, pr.target_field_instance, pr.kind, pr.rule,
           pr.value_mappings, pr.confidence, pr.rationale, pr.checks, pr.status, pr.origin,
           case when p_product_id is not null and pr.kind = 'RULE'
                then _mapping_try_rule(p_mapping_set_id, pr.rule, pr.value_mappings, array[p_product_id])
           end
      from mapping_rule_proposals pr
     where pr.mapping_set_id = any(v_chain)
       and (pr.status = 'PENDING' or (pr.status = 'ACCEPTED' and pr.kind = 'LEAVE_BLANK'));
end;
$$;

revoke execute on function mapping_reuse_by_name(uuid)   from public, anon;
revoke execute on function mapping_proposals(uuid, uuid) from public, anon;
grant  execute on function mapping_reuse_by_name(uuid)   to authenticated;
grant  execute on function mapping_proposals(uuid, uuid) to authenticated;
