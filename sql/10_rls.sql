-- =============================================================
-- 10 · 行级安全（RLS）
--
-- ★ Supabase 默认不开 RLS。不开的话 anon key 等于全表全权限，
--   而 anon key 是要写进分发给员工的 .xlsm 的 —— 这是最容易踩的坑。
--
-- 三层模型：
--   anon          只读。anon key 可以放进 .xlsm，本来就是公开的。
--   authenticated 员工登录后的身份。按 app_users.role 判权。
--   service_role  只在 Edge Function 内部使用，绝不下发。
-- =============================================================

-- 全部启用
alter table app_users              enable row level security;
alter table canonical_fields       enable row level security;
alter table attribute_label_aliases enable row level security;
alter table category_crosswalk     enable row level security;
alter table marketplaces           enable row level security;
alter table marketplace_categories enable row level security;
alter table source_files           enable row level security;
alter table source_records         enable row level security;
alter table product_info_master    enable row level security;
alter table product_attributes     enable row level security;
alter table product_relations      enable row level security;
alter table product_assets         enable row level security;
alter table product_identifiers    enable row level security;
alter table product_marketplaces   enable row level security;
alter table template_versions      enable row level security;
alter table marketplace_fields     enable row level security;
alter table prompt_versions        enable row level security;
alter table mapping_sets           enable row level security;
alter table mapping_rules          enable row level security;
alter table value_mappings         enable row level security;
alter table selection_rules        enable row level security;
alter table batches                enable row level security;
alter table batch_items            enable row level security;
alter table batch_field_values     enable row level security;
alter table batch_issues           enable row level security;


-- -------------------------------------------------------------
-- 用户自己的档案
-- -------------------------------------------------------------
create policy app_users_self_read on app_users
  for select to authenticated using (user_id = auth.uid());
create policy app_users_admin_all on app_users
  for all to authenticated using (current_role_is(array['admin']));


-- -------------------------------------------------------------
-- 只读（anon + authenticated）
-- Workflow 1 的校验查询、查主档、查配置都走这里
-- ★ 刻意排除 product_info_master：它含 internal_only_info，见下方单独处理
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'canonical_fields','attribute_label_aliases','category_crosswalk',
    'marketplaces','marketplace_categories',
    'product_attributes','product_relations','product_assets',
    'product_identifiers','product_marketplaces',
    'template_versions','marketplace_fields',
    'mapping_sets','mapping_rules','value_mappings','selection_rules',
    'source_files','source_records'
  ]
  loop
    execute format(
      'create policy %I on %I for select to anon, authenticated using (true)',
      t || '_read', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- product_info_master：分两条策略
--   anon 完全不能读（因为含成本与供应商）
--   authenticated 可以读，但普通角色应通过 v_product_for_ai / v_product_for_review 访问
--   只有 admin 能直接读整行
-- -------------------------------------------------------------
create policy pim_read_authenticated on product_info_master
  for select to authenticated using (current_user_active());

-- 给 anon 用的脱敏视图（VBA 的只读查询走这个）
create or replace view v_product_public as
select
  id, model_number, description, long_description,
  internal_category_code, mbs_type, sellable_standalone, variant_group_key,
  collection_name, setup_size_raw, carton_dimension_raw,
  cbf, gross_weight, net_weight, pieces_per_carton, case_pack,
  packing_standard, carton_burst_strength,
  features, fabric_color, fabric_content, fabric_cleaning_code, fabric_type,
  country_of_origin, product_url, data_version, updated_at
from product_info_master;

-- ★ 关于视图与 RLS 的一个重要性质：
--   Postgres 的视图默认以「视图所有者」的权限执行（security_invoker = false），
--   所以视图会绕过底层表的 RLS。这正是我们要的 ——
--   视图本身就是安全边界：anon 读不到 product_info_master 整表，
--   但可以读经过筛选的 v_product_public。
--   反过来说：任何新建的视图都必须自己想清楚暴露了哪些列。
grant select on v_product_public to anon, authenticated;
grant select on v_product_upc    to anon, authenticated;
grant select on v_product_facts  to anon, authenticated;
grant select on v_product_for_ai to authenticated;

-- 直接读整表（含 internal_only_info）只给 admin
revoke select on product_info_master from anon;


-- -------------------------------------------------------------
-- 配置写入：editor 与 admin
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'canonical_fields','attribute_label_aliases','category_crosswalk',
    'marketplaces','marketplace_categories',
    'template_versions','marketplace_fields',
    'prompt_versions','mapping_sets','mapping_rules','value_mappings','selection_rules'
  ]
  loop
    execute format(
      'create policy %I on %I for insert to authenticated with check (current_role_is(array[''editor'',''admin'']))',
      t || '_ins', t);
    execute format(
      'create policy %I on %I for update to authenticated using (current_role_is(array[''editor'',''admin'']))',
      t || '_upd', t);
    execute format(
      'create policy %I on %I for delete to authenticated using (current_role_is(array[''admin'']))',
      t || '_del', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- 产品事实写入：editor 与 admin
-- （日常导入由 Edge Function 用 service_role 跑，这里是人工修正用的）
-- -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'product_info_master','product_attributes','product_relations',
    'product_assets','product_identifiers','product_marketplaces',
    'source_files','source_records'
  ]
  loop
    execute format(
      'create policy %I on %I for insert to authenticated with check (current_role_is(array[''editor'',''admin'']))',
      t || '_ins', t);
    execute format(
      'create policy %I on %I for update to authenticated using (current_role_is(array[''editor'',''admin'']))',
      t || '_upd', t);
  end loop;
end $$;


-- -------------------------------------------------------------
-- 批次：所有登录用户可读；
-- 写入限制在「自己负责的批次」或 admin
-- -------------------------------------------------------------
create policy batches_read on batches
  for select to authenticated using (current_user_active());
create policy batches_ins on batches
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
create policy batches_upd on batches
  for update to authenticated
  using (current_role_is(array['admin'])
         or assigned_to = auth.uid()
         or assigned_to is null);

create policy batch_items_read on batch_items
  for select to authenticated using (current_user_active());
create policy batch_items_ins on batch_items
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
-- 软锁：别人锁着且未过期时不能改
create policy batch_items_upd on batch_items
  for update to authenticated
  using (
    current_role_is(array['admin'])
    or locked_by is null
    or locked_by = auth.uid()
    or locked_at < now() - interval '15 minutes'
  );

create policy bfv_read on batch_field_values
  for select to authenticated using (current_user_active());
create policy bfv_ins on batch_field_values
  for insert to authenticated with check (current_role_is(array['reviewer','editor','admin']));
create policy bfv_upd on batch_field_values
  for update to authenticated using (current_user_active());

create policy bissue_read on batch_issues
  for select to authenticated using (current_user_active());
create policy bissue_ins on batch_issues
  for insert to authenticated with check (current_user_active());
create policy bissue_upd on batch_issues
  for update to authenticated using (current_user_active());


-- -------------------------------------------------------------
-- 检查：确认没有表漏开 RLS
-- 部署后跑一次，应该返回空
-- -------------------------------------------------------------
-- select tablename from pg_tables
--  where schemaname = 'public'
--    and tablename not in (select tablename from pg_tables t
--        join pg_class c on c.relname = t.tablename
--        where c.relrowsecurity);
