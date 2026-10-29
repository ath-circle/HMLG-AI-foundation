-- sql/122: where the Prompt Assistant reads and writes prompt rows (phase 2).
--
--   prompt_settings   key/value switches. ('prompt_source', 'airtable' | 'supabase'):
--                     'airtable' (default) = the Prompt Assistant works on Airtable's Prompt Manager as before;
--                     'supabase' = it works on prompt_rows (sql/121) and publishes straight from there.
--                     Flip it with:  update prompt_settings set value = 'supabase' where key = 'prompt_source';
--                     and back the same way. Rows are not moved by the switch: run scripts/import_prompt_rows.py
--                     first so prompt_rows holds what Airtable holds.
--   prompt_taxonomy_products()   how many products each Scope choice covers (Airtable showed this as "Products")

create table if not exists prompt_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
insert into prompt_settings (key, value) values ('prompt_source', 'airtable') on conflict (key) do nothing;
alter table prompt_settings enable row level security;
revoke all on prompt_settings from public, anon, authenticated;
grant all on prompt_settings to service_role;

create or replace function prompt_taxonomy_products()
returns table (scope text, products bigint)
language sql stable as $$
  select t.scope,
         case t.level
           when 'All'       then (select count(*) from product_info_master)
           when 'Category'  then (select count(*) from product_info_master p where p.internal_category = t.category)
           when 'Item Type' then (select count(*) from product_info_master p where p.internal_category = t.category and p.internal_item_type = t.item_type)
           else 0 end
  from prompt_ref_taxonomy t;
$$;
revoke all on function prompt_taxonomy_products() from public, anon, authenticated;
grant execute on function prompt_taxonomy_products() to service_role;
