-- =============================================================
-- 136_extract_lookup.sql · Extract Data tab: look up one model's values
--
-- Returns EVERY fact / attribute / collection name the tab offers for one model (not only the ticked ones), so the page
-- can show each option's value next to it in grey. Read-only, service_role only (listing-api, any signed-in role).
-- =============================================================

create or replace function extract_lookup(p_model text)
returns jsonb
language sql
stable
as $$
  with p as (
    select v.*, pi.id as pid
    from v_product_for_ai v
    join product_info_master pi on pi.id = v.id
    where upper(pi.model_number) = upper(btrim(p_model))
    limit 1
  )
  select case when not exists (select 1 from p) then jsonb_build_object('found', false) else jsonb_build_object(
    'found', true,
    'model_number', (select model_number from p),
    'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                       from p, jsonb_each(to_jsonb(p) - 'pid') e
                       where e.key in (select name from prompt_ref_fact_fields where name <> 'marketplace_collection_name')
                         and e.value is not null and e.value <> 'null'::jsonb
                         and e.value not in ('[]'::jsonb, '{}'::jsonb, '""'::jsonb)), '{}'::jsonb),
    'attributes', coalesce((select jsonb_object_agg(a.key, a.value)
                            from p
                            join v_product_facts f on f.product_id = p.pid
                            cross join lateral jsonb_each(coalesce(f.attributes, '{}'::jsonb)) a), '{}'::jsonb),
    'collection_names', coalesce((select jsonb_object_agg(m.marketplace_name, n.final_name)
                                  from p
                                  join collection_marketplace_names n on n.collection_name = p.collection_name and n.final_name is not null
                                  join marketplaces m on m.id = n.marketplace_id
                                  where m.marketplace_name not ilike '%-test%'), '{}'::jsonb),
    'photo_key', r2_photo_key((select model_number from p))
  ) end
$$;

revoke all on function extract_lookup(text) from public, anon, authenticated;
grant execute on function extract_lookup(text) to service_role;
