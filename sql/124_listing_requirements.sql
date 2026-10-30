-- sql/124: Listing Requirements - the form a marketplace account manager fills in to say what a listing must look like.
--
-- Until now the account managers sent these requirements in chat, half-specified, and the prompt had to be
-- reverse-engineered from them. This is the structured version: one row per requirement sheet
-- (marketplace + taxonomies + voice + unit preferences + one block of format rules per listing section).
--
--   listing_requirements          one row per sheet; sections is a jsonb array (the page owns its shape)
--   listing_req_options()         the pick-lists the form needs (marketplaces, taxonomies, Fact / Attribute for AI names)
--   listing_req_example(model)    one product's fact + attribute values, so the form can show what a field looks like
--
-- Any active app_users row can read every sheet (so a colleague's sheet can be forked), create sheets, and change
-- its own. An admin can change any.
--
-- The reference lists come from the prompt_ref_* tables (sql/121), which stay closed to the browser; the two
-- functions below read them as the table owner after checking the caller is an active user.

create table if not exists listing_requirements (
  id               uuid primary key default gen_random_uuid(),
  title            text        not null default '',
  marketplace      text        not null default '',
  taxonomies       text[]      not null default '{}',
  brand_voice      text        not null default '',
  unit_pref        jsonb       not null default '{}',
  final_format     jsonb       not null default '{}',
  sections         jsonb       not null default '[]',
  status           text        not null default 'draft',
  forked_from      uuid references listing_requirements(id) on delete set null,
  created_by       uuid references auth.users(id) on delete set null default auth.uid(),
  created_by_name  text        not null default '',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint ck_listing_requirements_status check (status in ('draft', 'submitted')),
  constraint ck_listing_requirements_sections check (jsonb_typeof(sections) = 'array')
);

create index if not exists ix_listing_requirements_marketplace on listing_requirements (marketplace, updated_at desc);

drop trigger if exists trg_listing_requirements_updated on listing_requirements;
create trigger trg_listing_requirements_updated before update on listing_requirements
  for each row execute function set_updated_at();

alter table listing_requirements enable row level security;
revoke all on listing_requirements from public, anon;
grant select, insert, update, delete on listing_requirements to authenticated;
grant all on listing_requirements to service_role;

drop policy if exists listing_requirements_read   on listing_requirements;
drop policy if exists listing_requirements_insert on listing_requirements;
drop policy if exists listing_requirements_update on listing_requirements;
drop policy if exists listing_requirements_delete on listing_requirements;

create policy listing_requirements_read on listing_requirements
  for select to authenticated using (current_user_active());
create policy listing_requirements_insert on listing_requirements
  for insert to authenticated with check (current_user_active() and created_by = auth.uid());
create policy listing_requirements_update on listing_requirements
  for update to authenticated
  using (current_user_active() and (created_by = auth.uid() or current_role_is(array['admin'])))
  with check (current_user_active() and (created_by = auth.uid() or current_role_is(array['admin'])));
create policy listing_requirements_delete on listing_requirements
  for delete to authenticated
  using (current_user_active() and (created_by = auth.uid() or current_role_is(array['admin'])));


-- -------------------------------------------------------------
-- listing_req_options: the pick-lists
-- -------------------------------------------------------------
create or replace function listing_req_options()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not current_user_active() then
    raise exception 'NOT_SIGNED_IN' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'marketplaces', coalesce((
      select jsonb_agg(m.marketplace_name order by m.marketplace_name)
      from marketplaces m
      where m.active
    ), '[]'::jsonb),
    -- the REMOVE row is Prompt Manager's retire marker, not a category
    'taxonomies', coalesce((
      select jsonb_agg(jsonb_build_object('scope', t.scope, 'level', t.level, 'category', t.category, 'item_type', t.item_type)
                       order by t.scope)
      from prompt_ref_taxonomy t
      where t.scope not like 'REMOVE%'
    ), '[]'::jsonb),
    'facts', coalesce((
      select jsonb_agg(f.name order by f.name) from prompt_ref_fact_fields f
    ), '[]'::jsonb),
    'attributes', coalesce((
      select jsonb_agg(a.name order by a.name) from prompt_ref_attribute_fields a
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function listing_req_options() from public, anon;
grant execute on function listing_req_options() to authenticated, service_role;


-- -------------------------------------------------------------
-- listing_req_example: one product's values
-- Reads v_product_for_ai (the view that physically leaves out cost / supplier columns) and the product's
-- attributes. With no model number it picks the Seating product that has the most attributes, so the form
-- always opens on a well-filled example.
-- -------------------------------------------------------------
create or replace function listing_req_example(p_model text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id    uuid;
  v_model text;
begin
  if not current_user_active() then
    raise exception 'NOT_SIGNED_IN' using errcode = '42501';
  end if;

  if nullif(btrim(p_model), '') is not null then
    select p.id, p.model_number into v_id, v_model
    from product_info_master p
    where upper(p.model_number) = upper(btrim(p_model))
    limit 1;
    if v_id is null then
      return jsonb_build_object('found', false, 'model_number', btrim(p_model));
    end if;
  else
    select p.id, p.model_number into v_id, v_model
    from product_info_master p
    left join product_attributes pa on pa.product_id = p.id
    where p.internal_category = 'Seating'
    group by p.id, p.model_number
    order by count(pa.id) desc, p.model_number
    limit 1;
    if v_id is null then
      return jsonb_build_object('found', false, 'model_number', null);
    end if;
  end if;

  return jsonb_build_object(
    'found', true,
    'model_number', v_model,
    'facts', (select to_jsonb(v) - 'id' from v_product_for_ai v where v.id = v_id),
    'attributes', coalesce((
      select jsonb_object_agg(
               cf.field_code,
               coalesce(pa.value_text, pa.value_number::text, pa.value_boolean::text, pa.value_json::text)
                 || coalesce(' ' || pa.unit, ''))
      from product_attributes pa
      join canonical_fields cf on cf.id = pa.canonical_field_id
      where pa.product_id = v_id
        and coalesce(pa.value_text, pa.value_number::text, pa.value_boolean::text, pa.value_json::text) is not null
    ), '{}'::jsonb)
  );
end;
$$;

revoke all on function listing_req_example(text) from public, anon;
grant execute on function listing_req_example(text) to authenticated, service_role;
