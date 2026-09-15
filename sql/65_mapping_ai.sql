-- =============================================================
-- 65 · 字段对照：AI 起草 + 类目路由表
--
-- 目标：46 个类目不用逐格手填。AI 按模板字段 + 产品资料起草规则，
-- 人在字段对照页上逐条「采用 / 修改 / 不要」。AI 只写建议表，
-- 真正的 mapping_rules 只有人点了采用才会写入。
--
-- 同一平台各类目共有的字段（同一个字段码）只起草、审核一次：
-- 建议默认写进「平台通用」映射集，所有类目继承；只在一个类目出现、
-- 或各类目允许值不一样的字段，才写进类目自己的映射集。
--
-- 顺带修三件事（都是 AI 起草的前提）：
--   A. 单工作表模板的 sheets 被存成了对象（PowerShell 把单元素数组拆包），
--      导出时 jsonb_array_elements 直接报错 —— Wayfair 以外的平台全中。
--   B. GENERATED 规则必须挂 prompt_version_id 的约束：文案早就改成从
--      reviewed_listings 读（sql/45 起生成也不再依赖映射规则），
--      这条约束只剩一个作用：让页面上保存「AI 文案」类规则失败。
--   C. 路由：marketplace_categories 上的一对 (internal_category,
--      internal_item_type) 只能表达一对一，而 Amazon 的 Chair 要接住
--      Accent Chairs / Chairs / Recliners……；并且「两列都空 = 平台兜底」
--      让 46 个还没配路由的类目全都变成了兜底，产品会随机落到其中一个。
--      改成独立的路由表，一个平台类目可以接多个内部分类，没配路由就不参与。
-- =============================================================


-- -------------------------------------------------------------
-- A. sheets 统一成数组
-- 已启用的模板有 trg_tv_guard 保护不许改。这里改的只是存储形状
-- （同一个工作表从「对象」包成「只有一项的数组」），内容不变，
-- 所以在同一个事务里临时关掉保护，改完立刻恢复。
-- -------------------------------------------------------------
alter table template_versions disable trigger trg_tv_guard;
update template_versions
   set sheets = jsonb_build_array(sheets)
 where jsonb_typeof(sheets) = 'object';
alter table template_versions enable trigger trg_tv_guard;


-- -------------------------------------------------------------
-- B. GENERATED 不再要求 prompt
-- -------------------------------------------------------------
alter table mapping_rules drop constraint if exists ck_mr_generated_needs_prompt;


-- -------------------------------------------------------------
-- C. 类目路由表
-- -------------------------------------------------------------
create table if not exists marketplace_category_routes (
  id                      uuid primary key default gen_random_uuid(),
  marketplace_id          uuid not null references marketplaces(id) on delete cascade,
  marketplace_category_id uuid not null references marketplace_categories(id) on delete cascade,
  internal_category       text,
  internal_item_type      text,
  notes                   text,
  created_by              uuid references app_users(user_id) on delete set null,
  created_at              timestamptz not null default now(),
  constraint ck_mcr_type_needs_cat check (internal_item_type is null or internal_category is not null)
);

-- 同一平台里，一个内部分类只能指向一个模板类目
create unique index if not exists uk_mcr_pair
  on marketplace_category_routes (marketplace_id, coalesce(internal_category, ''), coalesce(internal_item_type, ''));
create index if not exists ix_mcr_category on marketplace_category_routes (marketplace_category_id);

comment on table marketplace_category_routes is
  '内部分类 → 平台模板类目。一行一个内部分类：
   两列都填 = Item Type 级；只填 internal_category = 整个大类；两列都空 = 平台兜底（要显式建）。';

-- 页面只传类目，平台从类目上取，避免两边对不上
create or replace function _mcr_fill_marketplace()
returns trigger
language plpgsql
as $$
begin
  select mc.marketplace_id into new.marketplace_id
    from marketplace_categories mc where mc.id = new.marketplace_category_id;
  new.created_by := coalesce(new.created_by, auth.uid());
  return new;
end;
$$;

drop trigger if exists trg_mcr_fill on marketplace_category_routes;
create trigger trg_mcr_fill
  before insert or update on marketplace_category_routes
  for each row execute function _mcr_fill_marketplace();

alter table marketplace_category_routes enable row level security;

drop policy if exists mcr_read on marketplace_category_routes;
create policy mcr_read on marketplace_category_routes
  for select to authenticated using (current_user_active());

drop policy if exists mcr_ins on marketplace_category_routes;
create policy mcr_ins on marketplace_category_routes
  for insert to authenticated with check (current_role_is(array['editor','admin']));

-- 路由是勾选式配置，编辑也要能取消勾选，所以删除不限 admin
drop policy if exists mcr_del on marketplace_category_routes;
create policy mcr_del on marketplace_category_routes
  for delete to authenticated using (current_role_is(array['editor','admin']));

grant select, insert, delete on marketplace_category_routes to authenticated;

-- 旧的一对一路由搬过来
insert into marketplace_category_routes (marketplace_category_id, internal_category, internal_item_type, notes)
select mc.id, mc.internal_category, mc.internal_item_type, '从 marketplace_categories 旧列迁移'
  from marketplace_categories mc
 where mc.internal_category is not null
on conflict do nothing;

comment on column marketplace_categories.internal_category is
  '已停用：路由改看 marketplace_category_routes（sql/65）。';
comment on column marketplace_categories.internal_item_type is
  '已停用：路由改看 marketplace_category_routes（sql/65）。';

-- 路由初稿：只放有把握的对应；拿不准的（Kids Chair、Living Room Sets、
-- Toy Box、Adj Bed Frame 等）留给人在页面上勾
insert into marketplace_category_routes (marketplace_category_id, internal_category, internal_item_type, notes)
select mc.id, v.ic, v.it, '路由初稿（sql/65），请在字段对照页确认'
  from (values
    ('WFAIR',  'Accent Chairs',        'Seating',    'Chairs'),
    ('WFAIR',  'Sofas',                'Seating',    'Sofas'),
    ('WFAIR',  'Sectionals',           'Seating',    'Sectionals'),
    ('WFAIR',  'Recliners',            'Seating',    'Recliners'),
    ('WFAIR',  'Recliners',            'Seating',    'Lift Chairs'),

    ('OVSTK',  'Accent Chair',         'Seating',    'Accent Chairs'),
    ('OVSTK',  'Accent Chair',         'Seating',    'Chairs'),
    ('OVSTK',  'Bunk bed',             'Youth',      'Bunk & Loft Beds'),
    ('OVSTK',  'Counter Height Chair', 'Dining',     'Counter & Bar Height Chairs'),
    ('OVSTK',  'Counter Height Chair', 'Dining',     'Counter & Bar Height Stools'),
    ('OVSTK',  'Counter Height Table', 'Dining',     'Counter & Bar Height Tables'),
    ('OVSTK',  'Dining Bench',         'Dining',     'Dining Benches'),
    ('OVSTK',  'Dining Bench',         'Dining',     'Counter & Bar Height Benches'),
    ('OVSTK',  'Dining Chair',         'Dining',     'Dining Room Chairs'),
    ('OVSTK',  'Dining Sets',          'Dining',     'Dining Sets'),
    ('OVSTK',  'Dining Table',         'Dining',     'Dining Room Tables'),
    ('OVSTK',  'Dining Table',         'Dining',     'Dining Tables'),
    ('OVSTK',  'Loveseats',            'Seating',    'Love Seats'),
    ('OVSTK',  'Nightstand',           'Bedroom',    'Night Stands'),
    ('OVSTK',  'Nightstand',           'Youth',      'Youth Night Stands'),
    ('OVSTK',  'Pillows',              'Mattress',   'Pillows'),
    ('OVSTK',  'Recliners',            'Seating',    'Recliners'),
    ('OVSTK',  'Recliners',            'Seating',    'Lift Chairs'),
    ('OVSTK',  'Sectionals',           'Seating',    'Sectionals'),
    ('OVSTK',  'Sofas',                'Seating',    'Sofas'),

    ('AMZLEX', 'Bed Frame',            'Bedroom',    'Beds'),
    ('AMZLEX', 'Bed Frame',            'Youth',      'Beds'),
    ('AMZLEX', 'Bed Frame',            'Youth',      'Daybeds & Trundle Beds'),
    ('AMZLEX', 'Bench',                'Dining',     'Dining Benches'),
    ('AMZLEX', 'Bench',                'Dining',     'Counter & Bar Height Benches'),
    ('AMZLEX', 'Bench',                'Bedroom',    'Stools & Benches'),
    ('AMZLEX', 'Bookcase',             'Office',     'Bookcases & Shelves'),
    ('AMZLEX', 'Bookcase',             'Media',      'Bookcases & Shelves'),
    ('AMZLEX', 'Chair',                'Seating',    'Accent Chairs'),
    ('AMZLEX', 'Chair',                'Seating',    'Chairs'),
    ('AMZLEX', 'Chair',                'Seating',    'Recliners'),
    ('AMZLEX', 'Chair',                'Seating',    'Lift Chairs'),
    ('AMZLEX', 'Chair',                'Dining',     'Dining Room Chairs'),
    ('AMZLEX', 'Dining Set',           'Dining',     'Dining Sets'),
    ('AMZLEX', 'Pillow',               'Mattress',   'Pillows'),
    ('AMZLEX', 'Sofa',                 'Seating',    'Sofas'),
    ('AMZLEX', 'Sofa',                 'Seating',    'Love Seats'),
    ('AMZLEX', 'Sofa',                 'Seating',    'Sectionals'),
    ('AMZLEX', 'Sofa',                 'Seating',    'Futons & Click-Clacks'),
    ('AMZLEX', 'Stool',                'Dining',     'Counter & Bar Height Stools'),
    ('AMZLEX', 'Stool',                'Dining',     'Counter & Bar Height Chairs'),
    ('AMZLEX', 'Table',                'Dining',     'Dining Room Tables'),
    ('AMZLEX', 'Table',                'Dining',     'Dining Tables'),
    ('AMZLEX', 'Table',                'Dining',     'Counter & Bar Height Tables'),
    ('AMZLEX', 'Table',                'Occasional', 'Cocktail Tables'),
    ('AMZLEX', 'Table',                'Occasional', 'End & Side Tables'),
    ('AMZLEX', 'Table',                'Occasional', 'Sofa Tables'),

    ('WMDV',   'Chair',                'Seating',    'Accent Chairs'),
    ('WMDV',   'Chair',                'Seating',    'Chairs'),
    ('WMDV',   'Dining Chair',         'Dining',     'Dining Room Chairs'),
    ('WMDV',   'Dining Set',           'Dining',     'Dining Sets'),
    ('WMDV',   'Recliner',             'Seating',    'Recliners'),
    ('WMDV',   'Recliner',             'Seating',    'Lift Chairs'),
    ('WMDV',   'Sofa',                 'Seating',    'Sofas'),
    ('WMDV',   'Sofa',                 'Seating',    'Love Seats'),
    ('WMDV',   'Stool',                'Dining',     'Counter & Bar Height Stools'),
    ('WMDV',   'Stool',                'Dining',     'Counter & Bar Height Chairs'),
    ('WMDV',   'Table',                'Dining',     'Dining Room Tables'),
    ('WMDV',   'Table',                'Dining',     'Dining Tables'),
    ('WMDV',   'Table',                'Dining',     'Counter & Bar Height Tables'),

    ('HD',     'Arm Chair',            'Seating',    'Accent Chairs'),
    ('HD',     'Arm Chair',            'Seating',    'Chairs'),
    ('HD',     'Loveseats',            'Seating',    'Love Seats'),
    ('HD',     'Recliners',            'Seating',    'Recliners'),
    ('HD',     'Recliners',            'Seating',    'Lift Chairs'),
    ('HD',     'Sectionals',           'Seating',    'Sectionals'),
    ('HD',     'Sofas',                'Seating',    'Sofas')
  ) as v(mp, cat, ic, it)
  join marketplaces m on m.marketplace_code = v.mp
  join marketplace_categories mc on mc.marketplace_id = m.id and mc.category_name = v.cat
on conflict do nothing;


-- 三级 fallback 不变（Item Type > Category > 平台兜底），只是改看路由表
create or replace function resolve_marketplace_category(
  p_product_id     uuid,
  p_marketplace_id uuid
) returns uuid
language sql
stable
as $$
  select r.marketplace_category_id
  from product_info_master p
  join marketplace_category_routes r on r.marketplace_id = p_marketplace_id
  join marketplace_categories mc on mc.id = r.marketplace_category_id and mc.active
  where p.id = p_product_id
    and (
          (r.internal_category = p.internal_category and r.internal_item_type = p.internal_item_type)
       or (r.internal_category = p.internal_category and r.internal_item_type is null)
       or (r.internal_category is null and r.internal_item_type is null)
    )
  order by
    case
      when r.internal_item_type is not null then 1
      when r.internal_category  is not null then 2
      else 3
    end
  limit 1;
$$;

comment on function resolve_marketplace_category is
  '产品 → 该平台用哪个模板类目。看 marketplace_category_routes；
   三级 fallback 与 Airtable Taxonomy Fields 的 Level(All / Category / Item Type) 语义一致。
   没有任何路由接住就返回 null，执行器会记 CATEGORY_UNMAPPED 停下。';


-- -------------------------------------------------------------
-- 映射集：每个平台一套「平台通用」，每个有模板的类目一套，类目继承平台
-- 空的映射集是安全的：导出时类目集继承平台集，结果和原来一样
-- -------------------------------------------------------------
insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id,
                          parent_mapping_set_id, status, notes, activated_at)
select case m.marketplace_code when 'WFAIR' then 'WF' else m.marketplace_code end || '_COMMON',
       1, 'CANONICAL_TO_MARKETPLACE', m.id, null, null, 'ACTIVE',
       '平台通用规则：这个平台的所有类目都继承', now()
  from marketplaces m
 where exists (select 1 from template_versions tv where tv.marketplace_id = m.id and tv.status = 'ACTIVE')
   and not exists (select 1 from mapping_sets ms
                    where ms.marketplace_id = m.id and ms.marketplace_category_id is null and ms.status = 'ACTIVE')
on conflict (mapping_code, version) do nothing;

insert into mapping_sets (mapping_code, version, mapping_type, marketplace_id, marketplace_category_id,
                          parent_mapping_set_id, status, notes, activated_at)
select case m.marketplace_code when 'WFAIR' then 'WF' else m.marketplace_code end || '_'
         || btrim(upper(regexp_replace(mc.category_name, '[^A-Za-z0-9]+', '_', 'g')), '_'),
       1, 'CANONICAL_TO_MARKETPLACE', m.id, mc.id, common.id, 'ACTIVE',
       '类目规则：只写和平台通用不同的部分', now()
  from marketplace_categories mc
  join marketplaces m on m.id = mc.marketplace_id
  join lateral (select ms.id from mapping_sets ms
                 where ms.marketplace_id = m.id and ms.marketplace_category_id is null and ms.status = 'ACTIVE'
                 order by ms.version desc limit 1) common on true
 where exists (select 1 from template_versions tv where tv.marketplace_category_id = mc.id and tv.status = 'ACTIVE')
   and not exists (select 1 from mapping_sets ms where ms.marketplace_category_id = mc.id)
on conflict (mapping_code, version) do nothing;


-- -------------------------------------------------------------
-- AI 建议表
-- -------------------------------------------------------------
create table if not exists mapping_rule_proposals (
  id                    uuid primary key default gen_random_uuid(),
  -- 采用后规则写进哪个映射集（平台通用或类目）
  mapping_set_id        uuid not null references mapping_sets(id) on delete cascade,
  -- 在哪个类目页起草的（样品、例子都从这个类目取）
  origin_set_id         uuid references mapping_sets(id) on delete set null,
  target_sheet          text not null,
  target_field_key      text not null,
  target_field_instance int  not null default 1,

  -- RULE        一条规则（rule 和 mapping_rules 同形状）
  -- LEAVE_BLANK AI 认为没有数据可填，建议留空
  -- VALUES      已有「查对照表」规则，只补对照表里缺的写法
  kind                  text not null,
  rule                  jsonb,
  -- [{source_value, target_value(null=平台选项里找不到合适的), products}]
  -- LOOKUP 规则建议上为 null 表示对照表还没起草
  value_mappings        jsonb,
  confidence            text not null default 'MEDIUM',
  rationale             text,
  -- 用几个样品试算的结果 {tried, ok, errors:{code:n}, sample}
  checks                jsonb,
  model                 text,

  status                text not null default 'PENDING',
  created_by            uuid references app_users(user_id) on delete set null,
  created_at            timestamptz not null default now(),
  decided_by            uuid references app_users(user_id) on delete set null,
  decided_at            timestamptz,

  constraint ck_mrp_kind       check (kind in ('RULE','LEAVE_BLANK','VALUES')),
  constraint ck_mrp_confidence check (confidence in ('HIGH','MEDIUM','LOW')),
  constraint ck_mrp_status     check (status in ('PENDING','ACCEPTED','REJECTED')),
  constraint ck_mrp_rule       check (kind <> 'RULE' or rule is not null)
);

create unique index if not exists uk_mrp_pending
  on mapping_rule_proposals (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
  where status = 'PENDING';
create index if not exists ix_mrp_target
  on mapping_rule_proposals (target_field_key, target_field_instance);

alter table mapping_rule_proposals enable row level security;

-- 只读；写入全部走下面的函数（里面查编辑权限）
drop policy if exists mrp_read on mapping_rule_proposals;
create policy mrp_read on mapping_rule_proposals
  for select to authenticated using (current_user_active());
grant select on mapping_rule_proposals to authenticated;


-- -------------------------------------------------------------
-- 内部小工具
-- -------------------------------------------------------------
create or replace function _mapping_chain(p_mapping_set_id uuid)
returns uuid[]
language sql
stable
as $$
  with recursive chain as (
    select id, parent_mapping_set_id, 0 as depth from mapping_sets where id = p_mapping_set_id
    union all
    select ms.id, ms.parent_mapping_set_id, c.depth + 1
      from mapping_sets ms join chain c on ms.id = c.parent_mapping_set_id
  )
  select array_agg(id order by depth) from chain;
$$;

-- 这个类目映射集对应哪些产品（和导出时的路由完全一致）
create or replace function _mapping_set_products(p_mapping_set_id uuid, p_limit int default 100000)
returns setof uuid
language sql
stable
as $$
  select p.id
  from mapping_sets ms
  join product_info_master p
    on exists (select 1 from marketplace_category_routes r
                where r.marketplace_category_id = ms.marketplace_category_id
                  and (r.internal_category is null
                       or (r.internal_category = p.internal_category
                           and (r.internal_item_type is null or r.internal_item_type = p.internal_item_type))))
  where ms.id = p_mapping_set_id
    and resolve_marketplace_category(p.id, ms.marketplace_id) = ms.marketplace_category_id
  order by p.model_number
  limit greatest(p_limit, 1);
$$;

-- 页面上「这个平台的逻辑工作表名」：主表记成 PRIMARY
create or replace function _mapping_primary_sheet(p_template_version_id uuid)
returns text
language sql
stable
as $$
  select s->>'name'
    from template_versions tv, jsonb_array_elements(tv.sheets) s
   where tv.id = p_template_version_id and s->>'role' = 'PRIMARY'
   limit 1;
$$;

-- 用几个样品试算一条规则；LOOKUP 先用建议里的对照表补上
create or replace function _mapping_try_rule(p_mapping_set_id uuid, p_rule jsonb, p_pairs jsonb, p_products uuid[])
returns jsonb
language plpgsql
stable
as $$
declare
  v_pid    uuid;
  v_res    jsonb;
  v_tried  int := 0;
  v_ok     int := 0;
  v_errs   jsonb := '{}'::jsonb;
  v_sample text;
  v_code   text;
  v_hit    text;
begin
  foreach v_pid in array coalesce(p_products, '{}') loop
    v_res := _mapping_eval_rule(v_pid, p_mapping_set_id, p_rule, null);
    if v_res->>'error' = 'VALUE_UNMAPPED' and p_pairs is not null then
      select x->>'target_value' into v_hit
        from jsonb_array_elements(p_pairs) x
       where upper(btrim(x->>'source_value')) = upper(btrim(v_res->>'detail'))
         and nullif(x->>'target_value', '') is not null
       limit 1;
      if v_hit is not null then
        v_res := jsonb_build_object('value', v_hit, 'facts', v_res->'facts');
      end if;
    end if;
    v_tried := v_tried + 1;
    if v_res->>'error' is null then
      v_ok := v_ok + 1;
      v_sample := coalesce(v_sample, left(v_res->>'value', 200));
    else
      v_code := v_res->>'error';
      v_errs := v_errs || jsonb_build_object(v_code, coalesce((v_errs->>v_code)::int, 0) + 1);
    end if;
  end loop;
  return jsonb_build_object('tried', v_tried, 'ok', v_ok, 'errors', v_errs, 'sample', v_sample);
end;
$$;

-- 规则 jsonb → mapping_rules 一行（插入或覆盖同一格已有的规则）
create or replace function _mapping_write_rule(p_mapping_set_id uuid, p_rule jsonb)
returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into mapping_rules (mapping_set_id, target_sheet, target_field_key, target_field_instance,
                             source_type, source_refs, source_config, transform_code, transform_config,
                             static_value, output_path, expand_config, active)
  values (p_mapping_set_id,
          p_rule->>'target_sheet', p_rule->>'target_field_key',
          coalesce((p_rule->>'target_field_instance')::int, 1),
          p_rule->>'source_type',
          coalesce(p_rule->'source_refs', '[]'::jsonb),
          coalesce(p_rule->'source_config', '{}'::jsonb),
          coalesce(nullif(p_rule->>'transform_code', ''), 'PASSTHROUGH'),
          coalesce(p_rule->'transform_config', '{}'::jsonb),
          nullif(p_rule->>'static_value', ''),
          nullif(p_rule->>'output_path', ''),
          case when jsonb_typeof(p_rule->'expand_config') = 'object' then p_rule->'expand_config' end,
          true)
  on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance) do update set
    source_type      = excluded.source_type,
    source_refs      = excluded.source_refs,
    source_config    = excluded.source_config,
    transform_code   = excluded.transform_code,
    transform_config = excluded.transform_config,
    static_value     = excluded.static_value,
    output_path      = excluded.output_path,
    expand_config    = excluded.expand_config,
    active           = true,
    updated_at       = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- 对照表写入：只加新的写法，已有的不动（人改过的优先）
create or replace function _mapping_write_values(p_mapping_set_id uuid, p_field_key text, p_field_code text, p_pairs jsonb)
returns int
language plpgsql
as $$
declare
  v_n int;
begin
  insert into value_mappings (mapping_set_id, canonical_field_id, target_field_key, match_type,
                              source_value, target_value, notes)
  select p_mapping_set_id,
         (select cf.id from canonical_fields cf where cf.field_code = p_field_code),
         p_field_key, 'NORMALIZED', x->>'source_value', x->>'target_value', 'AI 建议，人工采用'
    from jsonb_array_elements(coalesce(p_pairs, '[]'::jsonb)) x
   where nullif(btrim(x->>'source_value'), '') is not null
     and nullif(btrim(x->>'target_value'), '') is not null
     and not exists (select 1 from value_mappings vm
                      where vm.mapping_set_id = p_mapping_set_id
                        and vm.target_field_key = p_field_key
                        and upper(btrim(vm.source_value)) = upper(btrim(x->>'source_value')))
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;


-- -------------------------------------------------------------
-- 样品 / 对照表写法：改成按路由表找这个类目的产品
-- -------------------------------------------------------------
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
    select p.id, p.model_number,
           exists (select 1 from reviewed_listings rl
                     join batch_items bi on bi.id = rl.batch_item_id
                     join batches b on b.id = bi.batch_id
                    where bi.product_id = p.id and b.marketplace_id = _listing_marketplace(ms.marketplace_id)) as has_listing
    from _mapping_set_products(p_mapping_set_id) sp(id)
    join product_info_master p on p.id = sp.id
    cross join (select marketplace_id from mapping_sets where id = p_mapping_set_id) ms
    where p_search is null or p.model_number ilike '%' || p_search || '%'
    order by 3 desc, p.model_number
    limit greatest(p_limit, 1);
end;
$$;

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
    select v, count(*)
    from (select nullif(btrim(_product_fact(sp.id, p_field_code)), '') as v
            from _mapping_set_products(p_mapping_set_id) sp(id)) x
    where v is not null
    group by v
    order by 2 desc, 1
    limit greatest(p_limit, 1);
end;
$$;


-- -------------------------------------------------------------
-- 路由：页面上勾选「我们的哪些分类用这个模板」
-- -------------------------------------------------------------
create or replace function mapping_internal_taxonomy(p_mapping_set_id uuid)
returns table (internal_category text, internal_item_type text, products bigint,
               route_id uuid, routed_category text, routed_here boolean)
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
    with ms as (select marketplace_id, marketplace_category_id from mapping_sets where id = p_mapping_set_id),
    pairs as (
      select p.internal_category ic, p.internal_item_type it, count(*) n
        from product_info_master p
       where p.internal_category is not null
       group by 1, 2
      union all
      -- 整个大类（Item Type 留空）也是一种选择
      select p.internal_category, null, count(*)
        from product_info_master p
       where p.internal_category is not null
       group by 1
    )
    select pr.ic, pr.it, pr.n, r.id, mc.category_name, r.marketplace_category_id = ms.marketplace_category_id
      from pairs pr
      cross join ms
      left join marketplace_category_routes r
        on r.marketplace_id = ms.marketplace_id
       and r.internal_category = pr.ic
       and r.internal_item_type is not distinct from pr.it
      left join marketplace_categories mc on mc.id = r.marketplace_category_id
     order by pr.ic, pr.it nulls first;
end;
$$;


-- -------------------------------------------------------------
-- AI 起草：给 Edge Function 的上下文（用调用者自己的登录身份，要编辑权限）
-- -------------------------------------------------------------
create or replace function mapping_ai_context(p_mapping_set_id uuid, p_limit int default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
  select count(distinct pa.product_id) into v_imgs
    from product_assets pa
   where pa.product_id = any(v_prods) and pa.asset_type = 'PRODUCT' and pa.status = 'ACTIVE';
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
$$;


-- 保存 AI 起草的规则建议，并用几个样品试算
-- p_items: [{target_set_id, sheet, key, inst, kind, rule, confidence, rationale}]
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
  -- 试算用：有审核文案的样品排前面，否则 AI 文案类规则全是 NO_LISTING
  v_prods := array(select s.product_id from mapping_sample_products(p_mapping_set_id, null, 5) s);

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
                                        rationale, checks, model, created_by)
    values (v_target, p_mapping_set_id, v_it->>'sheet', v_it->>'key', coalesce((v_it->>'inst')::int, 1),
            v_kind, v_rule,
            case when v_rule->>'transform_code' = 'LOOKUP' then null else '[]'::jsonb end,
            coalesce(v_it->>'confidence', 'MEDIUM'), left(v_it->>'rationale', 1000),
            case when v_rule is not null then _mapping_try_rule(p_mapping_set_id, v_rule, null, v_prods) end,
            p_model, auth.uid())
    on conflict (mapping_set_id, target_sheet, target_field_key, target_field_instance, kind)
      where status = 'PENDING' do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return jsonb_build_object('saved', v_n);
end;
$$;


-- 查对照表的待办：① 查对照表的规则建议还没起草对照；② 已有的查对照表规则，
-- 这个类目的产品里出现了对照表没有的写法
create or replace function mapping_ai_value_queue(p_mapping_set_id uuid, p_limit int default 3)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_chain   uuid[];
  v_tv      uuid;
  v_primary text;
  v_items   jsonb;
  v_remain  int;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  v_chain := _mapping_chain(p_mapping_set_id);
  select tv.id into v_tv
    from template_versions tv join mapping_sets ms on ms.marketplace_category_id = tv.marketplace_category_id
   where ms.id = p_mapping_set_id and tv.status = 'ACTIVE'
   order by tv.version desc limit 1;
  v_primary := _mapping_primary_sheet(v_tv);

  with prods as (select _mapping_set_products(p_mapping_set_id, 2000) as id),
  -- 链上所有「查对照表」：未起草对照的建议 + 已生效的规则
  lk as (
    select 'P' as src, pr.id as proposal_id, pr.mapping_set_id as target_set_id,
           pr.target_sheet, pr.target_field_key, pr.target_field_instance,
           pr.rule->'source_refs'->>0 as field_code
      from mapping_rule_proposals pr
     where pr.mapping_set_id = any(v_chain) and pr.status = 'PENDING' and pr.kind = 'RULE'
       and pr.rule->>'transform_code' = 'LOOKUP' and pr.value_mappings is null
    union all
    select 'R', null, er.from_set_id, er.target_sheet, er.target_field_key, er.target_field_instance,
           er.source_refs->>0
      from effective_mapping_rules(p_mapping_set_id) er
     where er.source_type = 'CANONICAL' and er.transform_code = 'LOOKUP'
  ),
  withvals as (
    select lk.*,
           (select coalesce(jsonb_agg(jsonb_build_object('v', v.v, 'n', v.n) order by v.n desc, v.v), '[]'::jsonb)
              from (select nullif(btrim(_product_fact(prods.id, lk.field_code)), '') as v, count(*) as n
                      from prods group by 1) v
             where v.v is not null
               -- 已有规则只列缺的写法：链上对照表没有、也不在待审的补对照建议里
               and (lk.src = 'P' or (
                     not exists (select 1 from value_mappings vm
                                  where vm.mapping_set_id = any(v_chain) and vm.active
                                    and vm.target_field_key = lk.target_field_key
                                    and upper(btrim(vm.source_value)) = upper(v.v))
                 and not exists (select 1 from mapping_rule_proposals pv, jsonb_array_elements(pv.value_mappings) x
                                  where pv.mapping_set_id = any(v_chain) and pv.kind = 'VALUES'
                                    and pv.status = 'PENDING'
                                    and pv.target_field_key = lk.target_field_key
                                    and upper(btrim(x->>'source_value')) = upper(v.v))))
           ) as vals
      from lk
  ),
  work as (
    select w.*,
           (select mf.allowed_values from marketplace_fields mf
             where mf.template_version_id = v_tv and mf.field_key = w.target_field_key
               and mf.field_instance = w.target_field_instance
               and (case when mf.sheet_name = v_primary then 'PRIMARY' else mf.sheet_name end) = w.target_sheet
             limit 1) as allowed,
           (select mf.display_name from marketplace_fields mf
             where mf.template_version_id = v_tv and mf.field_key = w.target_field_key limit 1) as name
      from withvals w
     where w.src = 'P' or jsonb_array_length(w.vals) > 0
  )
  select (select count(*) from work),
         (select coalesce(jsonb_agg(jsonb_build_object(
                   'src', src, 'proposal_id', proposal_id, 'target_set_id', target_set_id,
                   'sheet', target_sheet, 'key', target_field_key, 'inst', target_field_instance,
                   'name', name, 'field_code', field_code,
                   'allowed', coalesce(allowed, '[]'::jsonb), 'values', vals)), '[]'::jsonb)
            from (select * from work order by src, target_field_key limit greatest(p_limit, 0)) w2)
    into v_remain, v_items;

  return jsonb_build_object('items', v_items, 'remaining', v_remain);
end;
$$;


-- 保存对照表建议
-- p_items: [{src:'P'|'R', proposal_id, target_set_id, sheet, key, inst, pairs:[{source_value,target_value,products}]}]
create or replace function mapping_ai_save_values(p_mapping_set_id uuid, p_items jsonb, p_model text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chain uuid[];
  v_prods uuid[];
  v_it    jsonb;
  v_pairs jsonb;
  v_prop  record;
  v_n     int := 0;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  v_chain := _mapping_chain(p_mapping_set_id);
  v_prods := array(select s.product_id from mapping_sample_products(p_mapping_set_id, null, 5) s);

  for v_it in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_pairs := coalesce(v_it->'pairs', '[]'::jsonb);
    if v_it->>'src' = 'P' then
      select * into v_prop from mapping_rule_proposals
       where id = (v_it->>'proposal_id')::uuid and status = 'PENDING' and mapping_set_id = any(v_chain);
      if v_prop.id is null then continue; end if;
      update mapping_rule_proposals
         set value_mappings = v_pairs,
             checks = _mapping_try_rule(p_mapping_set_id, rule, v_pairs, v_prods)
       where id = v_prop.id;
      v_n := v_n + 1;
    else
      if not (v_it->>'target_set_id')::uuid = any(v_chain) then continue; end if;
      -- 同一格已有待审的补对照建议就并进去
      update mapping_rule_proposals pr
         set value_mappings = coalesce(pr.value_mappings, '[]'::jsonb) || v_pairs
       where pr.mapping_set_id = (v_it->>'target_set_id')::uuid and pr.kind = 'VALUES' and pr.status = 'PENDING'
         and pr.target_sheet = v_it->>'sheet' and pr.target_field_key = v_it->>'key'
         and pr.target_field_instance = coalesce((v_it->>'inst')::int, 1);
      if not found then
        insert into mapping_rule_proposals (mapping_set_id, origin_set_id, target_sheet, target_field_key,
                                            target_field_instance, kind, value_mappings, confidence,
                                            rationale, model, created_by)
        values ((v_it->>'target_set_id')::uuid, p_mapping_set_id, v_it->>'sheet', v_it->>'key',
                coalesce((v_it->>'inst')::int, 1), 'VALUES', v_pairs, 'MEDIUM',
                '这个类目的产品里有对照表没有的写法', p_model, auth.uid());
      end if;
      v_n := v_n + 1;
    end if;
  end loop;
  return jsonb_build_object('saved', v_n);
end;
$$;


-- -------------------------------------------------------------
-- 页面：列出建议（带当前样品的例子）
-- -------------------------------------------------------------
-- sql/66 给返回列加了 origin；先删再建，这个文件重跑时才不会卡住（重跑后要接着跑 66）
drop function if exists mapping_proposals(uuid, uuid);
create function mapping_proposals(p_mapping_set_id uuid, p_product_id uuid default null)
returns table (id uuid, mapping_set_id uuid, is_common boolean, target_sheet text, target_field_key text,
               target_field_instance int, kind text, rule jsonb, value_mappings jsonb, confidence text,
               rationale text, checks jsonb, status text, example jsonb)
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
           pr.value_mappings, pr.confidence, pr.rationale, pr.checks, pr.status,
           case when p_product_id is not null and pr.kind = 'RULE'
                then _mapping_try_rule(p_mapping_set_id, pr.rule, pr.value_mappings, array[p_product_id])
           end
      from mapping_rule_proposals pr
     where pr.mapping_set_id = any(v_chain)
       and (pr.status = 'PENDING' or (pr.status = 'ACCEPTED' and pr.kind = 'LEAVE_BLANK'));
end;
$$;


-- 采用 / 不要 / 已手动处理
--   ACCEPT  规则写进映射集（p_scope 可改：COMMON=平台通用，CATEGORY=只这个类目），对照表一起写
--   REJECT  不要
--   DONE    人在编辑框里改过并保存了，建议本身只标记为已处理
create or replace function mapping_decide_proposals(p_mapping_set_id uuid, p_ids uuid[], p_decision text,
                                                    p_scope text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chain  uuid[];
  v_parent uuid;
  v_pr     record;
  v_target uuid;
  v_rules  int := 0;
  v_vals   int := 0;
  v_n      int := 0;
begin
  if not current_role_is(array['editor','admin']) then
    raise exception '需要编辑权限' using errcode = '42501';
  end if;
  if p_decision not in ('ACCEPT','REJECT','DONE') then
    raise exception '未知操作 %', p_decision using errcode = '22023';
  end if;
  v_chain := _mapping_chain(p_mapping_set_id);
  select parent_mapping_set_id into v_parent from mapping_sets where id = p_mapping_set_id;

  for v_pr in
    select * from mapping_rule_proposals
     where id = any(p_ids) and status = 'PENDING' and mapping_set_id = any(v_chain)
  loop
    if p_decision = 'ACCEPT' then
      v_target := case p_scope
                    when 'CATEGORY' then p_mapping_set_id
                    when 'COMMON'   then coalesce(v_parent, v_pr.mapping_set_id)
                    else v_pr.mapping_set_id
                  end;
      if v_pr.kind = 'RULE' then
        perform _mapping_write_rule(v_target, v_pr.rule);
        v_rules := v_rules + 1;
        v_vals := v_vals + _mapping_write_values(v_target, v_pr.target_field_key,
                                                 v_pr.rule->'source_refs'->>0, v_pr.value_mappings);
      elsif v_pr.kind = 'VALUES' then
        v_vals := v_vals + _mapping_write_values(v_target, v_pr.target_field_key,
          (select er.source_refs->>0 from effective_mapping_rules(p_mapping_set_id) er
            where er.target_sheet = v_pr.target_sheet and er.target_field_key = v_pr.target_field_key
              and er.target_field_instance = v_pr.target_field_instance limit 1),
          v_pr.value_mappings);
      end if;
    end if;
    update mapping_rule_proposals
       set status = case p_decision when 'REJECT' then 'REJECTED' else 'ACCEPTED' end,
           decided_by = auth.uid(), decided_at = now()
     where id = v_pr.id;
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('decided', v_n, 'rules', v_rules, 'values', v_vals);
end;
$$;


-- -------------------------------------------------------------
-- 权限
-- -------------------------------------------------------------
revoke execute on function _mapping_chain(uuid)                          from public, anon, authenticated;
revoke execute on function _mapping_set_products(uuid, int)              from public, anon, authenticated;
revoke execute on function _mapping_primary_sheet(uuid)                  from public, anon, authenticated;
revoke execute on function _mapping_try_rule(uuid, jsonb, jsonb, uuid[]) from public, anon, authenticated;
revoke execute on function _mapping_write_rule(uuid, jsonb)              from public, anon, authenticated;
revoke execute on function _mapping_write_values(uuid, text, text, jsonb) from public, anon, authenticated;
revoke execute on function _mcr_fill_marketplace()                       from public, anon, authenticated;

revoke execute on function mapping_sample_products(uuid, text, int)          from public, anon;
revoke execute on function mapping_field_values(uuid, text, int)             from public, anon;
revoke execute on function mapping_internal_taxonomy(uuid)                   from public, anon;
revoke execute on function mapping_ai_context(uuid, int)                     from public, anon;
revoke execute on function mapping_ai_save(uuid, jsonb, text)                from public, anon;
revoke execute on function mapping_ai_value_queue(uuid, int)                 from public, anon;
revoke execute on function mapping_ai_save_values(uuid, jsonb, text)         from public, anon;
revoke execute on function mapping_proposals(uuid, uuid)                     from public, anon;
revoke execute on function mapping_decide_proposals(uuid, uuid[], text, text) from public, anon;

grant execute on function mapping_sample_products(uuid, text, int)          to authenticated;
grant execute on function mapping_field_values(uuid, text, int)             to authenticated;
grant execute on function mapping_internal_taxonomy(uuid)                   to authenticated;
grant execute on function mapping_ai_context(uuid, int)                     to authenticated;
grant execute on function mapping_ai_save(uuid, jsonb, text)                to authenticated;
grant execute on function mapping_ai_value_queue(uuid, int)                 to authenticated;
grant execute on function mapping_ai_save_values(uuid, jsonb, text)         to authenticated;
grant execute on function mapping_proposals(uuid, uuid)                     to authenticated;
grant execute on function mapping_decide_proposals(uuid, uuid[], text, text) to authenticated;
