-- =============================================================
-- 134_extract_data.sql · "Extract Data": a marketplace with no AI call that hands back a model's raw data as JSON
--
-- Like Website (sql/69) it never resolves a prompt or calls OpenAI. For each model of a batch it returns
--   { "facts": {...}, "attributes": {...}, "image_link": "..." }
-- as one compact JSON text (stored where Product Description normally goes, so the batch's CSV has it in one cell).
--
-- WHAT goes into the JSON is set by an admin on the Listing Generator's "Extract Data" tab and kept in the single
-- row of extract_data_config:
--   fact_fields        v_product_for_ai columns (the same names a prompt's "Fact for AI" can use)
--   attribute_fields   v_product_facts attributes (the same names a prompt's "Attributes for AI" can use)
--   include_image_link the model's R2 photo as the resized link (r2_photo_key(), same photo the AI is shown)
-- Names are checked against prompt_ref_fact_fields / prompt_ref_attribute_fields so the list stays the one the
-- prompts already use. marketplace_collection_name is not offered: it is resolved per marketplace and this
-- marketplace has no collection names of its own.
--
-- All functions are service_role only; listing-api (admin gate) is the one caller.
-- =============================================================

insert into marketplaces (marketplace_code, marketplace_name)
values ('EXTRACT', 'Extract Data')
on conflict (marketplace_code) do nothing;

create table if not exists extract_data_config (
  id                 boolean primary key default true check (id),   -- one row only
  fact_fields        text[]  not null default '{}',
  attribute_fields   text[]  not null default '{}',
  include_image_link boolean not null default true,
  updated_at         timestamptz not null default now(),
  updated_by         text
);
alter table extract_data_config enable row level security;   -- no policies: service_role only

insert into extract_data_config (id, fact_fields, attribute_fields, include_image_link)
select true,
       array['description','long_description','features','product_type','product_style','setup_size_raw',
             'fabric_color','fabric_content','fabric_type'],
       (select coalesce(array_agg(name order by name), '{}') from prompt_ref_attribute_fields),
       true
on conflict (id) do nothing;

-- Current setting plus every name an admin may pick.
create or replace function extract_config_get()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'fact_fields',        to_jsonb(c.fact_fields),
    'attribute_fields',   to_jsonb(c.attribute_fields),
    'include_image_link', c.include_image_link,
    'updated_at',         c.updated_at,
    'updated_by',         c.updated_by,
    'fact_options',       (select coalesce(jsonb_agg(name order by name), '[]'::jsonb)
                           from prompt_ref_fact_fields where name <> 'marketplace_collection_name'),
    'attribute_options',  (select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from prompt_ref_attribute_fields)
  )
  from extract_data_config c
  where c.id
$$;

-- Saves the setting. Unknown names are an error (a typo would otherwise silently extract nothing).
create or replace function extract_config_save(
  p_fact_fields text[], p_attribute_fields text[], p_include_image_link boolean, p_updated_by text
) returns jsonb
language plpgsql
as $$
declare
  v_bad text[];
begin
  select array_agg(n) into v_bad
  from unnest(coalesce(p_fact_fields, '{}')) n
  where n not in (select name from prompt_ref_fact_fields where name <> 'marketplace_collection_name');
  if v_bad is not null then
    raise exception 'Unknown fact field(s): %', array_to_string(v_bad, ', ');
  end if;

  select array_agg(n) into v_bad
  from unnest(coalesce(p_attribute_fields, '{}')) n
  where n not in (select name from prompt_ref_attribute_fields);
  if v_bad is not null then
    raise exception 'Unknown attribute field(s): %', array_to_string(v_bad, ', ');
  end if;

  update extract_data_config
     set fact_fields        = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(coalesce(p_fact_fields, '{}')) n),
         attribute_fields   = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(coalesce(p_attribute_fields, '{}')) n),
         include_image_link = coalesce(p_include_image_link, true),
         updated_at         = now(),
         updated_by         = nullif(btrim(p_updated_by), '')
   where id;
  return extract_config_get();
end;
$$;

-- The data of the batch's still-pending models, picked by the setting. Empty/null values are left out, as in
-- the prompts' fact payload. photo_key is the model's own R2 file (listing-api turns it into the resized link).
create or replace function wf2_extract_data(p_batch_id uuid, p_limit int default 500)
returns jsonb
language sql
stable
as $$
  with cfg as (select * from extract_data_config where id),
  picked as (
    select bi.id, bi.model_number, bi.product_id
    from batch_items bi
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by coalesce(bi.input_position, 2147483647), bi.created_at
    limit p_limit
  ),
  pf as materialized (
    select f.product_id, f.attributes
    from v_product_facts f
    where f.product_id = any(array(select product_id from picked))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'batch_item_id', pk.id,
           'model_number',  pk.model_number,
           'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                              from jsonb_each(to_jsonb(v)) e
                              where e.key = any (cfg.fact_fields)
                                and e.value is not null and e.value <> 'null'::jsonb
                                and e.value not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb)), '{}'::jsonb),
           'attributes', coalesce((select jsonb_object_agg(a.key, a.value)
                                   from jsonb_each(coalesce(f.attributes, '{}'::jsonb)) a
                                   where a.key = any (cfg.attribute_fields)), '{}'::jsonb),
           'photo_key', case when cfg.include_image_link then r2_photo_key(pk.model_number) end,
           'include_image_link', cfg.include_image_link
         ) order by coalesce(bi2.input_position, 2147483647)), '[]'::jsonb)
  from picked pk
  cross join cfg
  join batch_items bi2 on bi2.id = pk.id
  left join v_product_for_ai v on v.id = pk.product_id
  left join pf f on f.product_id = pk.product_id
$$;

revoke all on function extract_config_get() from public, anon, authenticated;
revoke all on function extract_config_save(text[], text[], boolean, text) from public, anon, authenticated;
revoke all on function wf2_extract_data(uuid, int) from public, anon, authenticated;
grant execute on function extract_config_get() to service_role;
grant execute on function extract_config_save(text[], text[], boolean, text) to service_role;
grant execute on function wf2_extract_data(uuid, int) to service_role;
