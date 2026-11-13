-- =============================================================
-- 135_extract_data_collection_names.sql · Extract Data: marketplace collection names as an extra option
--
-- extract_data_config.collection_marketplaces = the marketplaces whose own (confirmed) collection name goes into the
-- JSON, as  "collection_names": {"Overstock": "...", "Walmart": "..."}  (null when that marketplace has none for the
-- model's collection). Empty list = the key is left out.
-- Options offered = marketplaces that have collection names (test copies like "Home Depot-test..." left out).
-- Saving is open to every active account (listing-api checks), not just admin.
-- =============================================================

alter table extract_data_config add column if not exists collection_marketplaces text[] not null default '{}';

drop function if exists extract_config_save(text[], text[], boolean, text);

create or replace function extract_config_get()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'fact_fields',        to_jsonb(c.fact_fields),
    'attribute_fields',   to_jsonb(c.attribute_fields),
    'include_image_link', c.include_image_link,
    'collection_marketplaces', to_jsonb(c.collection_marketplaces),
    'updated_at',         c.updated_at,
    'updated_by',         c.updated_by,
    'fact_options',       (select coalesce(jsonb_agg(name order by name), '[]'::jsonb)
                           from prompt_ref_fact_fields where name <> 'marketplace_collection_name'),
    'attribute_options',  (select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from prompt_ref_attribute_fields),
    'collection_options', (select coalesce(jsonb_agg(m.marketplace_name order by m.marketplace_name), '[]'::jsonb)
                           from marketplaces m
                           where m.marketplace_name not ilike '%-test%'
                             and exists (select 1 from collection_marketplace_names n where n.marketplace_id = m.id))
  )
  from extract_data_config c
  where c.id
$$;

create or replace function extract_config_save(
  p_fact_fields text[], p_attribute_fields text[], p_include_image_link boolean,
  p_collection_marketplaces text[], p_updated_by text
) returns jsonb
language plpgsql
as $$
declare
  v_bad text[];
begin
  select array_agg(n) into v_bad
  from unnest(coalesce(p_fact_fields, '{}')) n
  where n not in (select name from prompt_ref_fact_fields where name <> 'marketplace_collection_name');
  if v_bad is not null then raise exception 'Unknown fact field(s): %', array_to_string(v_bad, ', '); end if;

  select array_agg(n) into v_bad
  from unnest(coalesce(p_attribute_fields, '{}')) n
  where n not in (select name from prompt_ref_attribute_fields);
  if v_bad is not null then raise exception 'Unknown attribute field(s): %', array_to_string(v_bad, ', '); end if;

  select array_agg(n) into v_bad
  from unnest(coalesce(p_collection_marketplaces, '{}')) n
  where n not in (select marketplace_name from marketplaces);
  if v_bad is not null then raise exception 'Unknown marketplace(s): %', array_to_string(v_bad, ', '); end if;

  update extract_data_config
     set fact_fields        = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(coalesce(p_fact_fields, '{}')) n),
         attribute_fields   = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(coalesce(p_attribute_fields, '{}')) n),
         include_image_link = coalesce(p_include_image_link, true),
         collection_marketplaces = (select coalesce(array_agg(distinct n order by n), '{}') from unnest(coalesce(p_collection_marketplaces, '{}')) n),
         updated_at         = now(),
         updated_by         = nullif(btrim(p_updated_by), '')
   where id;
  return extract_config_get();
end;
$$;

create or replace function wf2_extract_data(p_batch_id uuid, p_limit int default 500)
returns jsonb
language sql
stable
as $$
  with cfg as (select * from extract_data_config where id),
  picked as (
    select bi.id, bi.model_number, bi.product_id, coalesce(bi.input_position, 2147483647) as pos, bi.created_at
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
           'collection_names', case when cardinality(cfg.collection_marketplaces) = 0 then null else (
              select jsonb_object_agg(mn, (select n.final_name
                                           from collection_marketplace_names n
                                           join marketplaces m on m.id = n.marketplace_id
                                           where m.marketplace_name = mn
                                             and n.collection_name = v.collection_name
                                             and n.final_name is not null
                                           limit 1))
              from unnest(cfg.collection_marketplaces) mn) end,
           'photo_key', case when cfg.include_image_link then r2_photo_key(pk.model_number) end,
           'include_image_link', cfg.include_image_link
         ) order by pk.pos, pk.created_at), '[]'::jsonb)
  from picked pk
  cross join cfg
  left join v_product_for_ai v on v.id = pk.product_id
  left join pf f on f.product_id = pk.product_id
$$;

revoke all on function extract_config_get() from public, anon, authenticated;
revoke all on function extract_config_save(text[], text[], boolean, text[], text) from public, anon, authenticated;
revoke all on function wf2_extract_data(uuid, int) from public, anon, authenticated;
grant execute on function extract_config_get() to service_role;
grant execute on function extract_config_save(text[], text[], boolean, text[], text) to service_role;
grant execute on function wf2_extract_data(uuid, int) to service_role;
