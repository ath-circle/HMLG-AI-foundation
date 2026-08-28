-- =============================================================
-- 01 · 基础设施
-- 扩展 / 公共函数 / 用户角色表
-- =============================================================

create extension if not exists pgcrypto;   -- gen_random_uuid()
create extension if not exists pg_trgm;    -- 字典去重时的相似度查询


-- -------------------------------------------------------------
-- 公共函数：自动维护 updated_at
-- 所有可被人工编辑的表都挂这个触发器，同时它也是乐观锁的依据
-- -------------------------------------------------------------
create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;


-- -------------------------------------------------------------
-- 公共函数：已启用的配置不可修改
-- 挂在 mapping_sets / prompt_versions / template_versions 上
-- 只允许改 status 本身（启用 / 停用），其余列一律拒绝
-- 这是「跑过的批次能复现」的唯一保证
-- -------------------------------------------------------------
create or replace function guard_active_config()
returns trigger
language plpgsql
as $$
begin
  if old.status = 'ACTIVE' then
    -- 允许的变更：仅 status 与 updated_at
    if to_jsonb(new) - 'status' - 'updated_at' - 'retired_at'
       is distinct from
       to_jsonb(old) - 'status' - 'updated_at' - 'retired_at'
    then
      raise exception
        '% 已启用，不可修改。请复制成新版本后再改。(id=%)',
        tg_table_name, old.id
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;


-- -------------------------------------------------------------
-- 用户与角色
-- VBA 用 Supabase Auth 登录，这张表把 auth.uid() 映射到业务角色
-- -------------------------------------------------------------
create table app_users (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  display_name text        not null,
  email        text,
  role         text        not null default 'reviewer',   -- reviewer / editor / admin
  active       boolean     not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint ck_app_users_role check (role in ('reviewer','editor','admin'))
);

create trigger trg_app_users_updated
  before update on app_users
  for each row execute function set_updated_at();

comment on table app_users is
  'VBA 登录用户与业务角色。reviewer 只能审核，editor 可改配置，admin 可跑特权操作。';


-- -------------------------------------------------------------
-- 角色判定函数（RLS 里到处要用）
-- -------------------------------------------------------------
create or replace function current_role_is(required text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from app_users
    where user_id = auth.uid()
      and active
      and role = any(required)
  );
$$;

create or replace function current_user_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from app_users where user_id = auth.uid() and active);
$$;
