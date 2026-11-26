-- =============================================================
-- 192_review_na_writes.sql · Copy Table: a cell written by another field's call is not N/A
--
-- A field can have the setting "writes": one call that writes several cells (Wholesale's item_highlight call writes
-- product_description and feature_bullets). review_na_fields marks the copy cells the published rules do not write;
--   - a cell is written when its own field is on, or when some field that is on lists it under "writes";
--   - a field that is on but "writes" other cells (not itself) leaves its own cell empty, so that cell is N/A.
-- =============================================================

create or replace function review_na_fields(p_marketplace_code text, p_category text, p_item_type text)
returns jsonb
language sql
stable
as $$
  with c as (select field_rules_resolve(p_marketplace_code, p_category, p_item_type) -> 'fields' as f)
  select case
    when coalesce((c.f #>> '{*,use_field_prompts}')::boolean, false) then
      coalesce((select jsonb_agg(x.n order by x.n)
                from (select n from unnest(array['product_name', 'item_highlight', 'product_description', 'feature_bullets']) n
                      where not exists (select 1 from jsonb_each(c.f) e
                                         where e.key <> '*' and coalesce((e.value ->> 'enabled')::boolean, true)
                                           and (case when jsonb_typeof(e.value -> 'writes') = 'array'
                                                     then e.value -> 'writes' ? n
                                                     else e.key = n end))) x), '[]'::jsonb)
    else '[]'::jsonb end
  from c
$$;

revoke all on function review_na_fields(text, text, text) from public, anon, authenticated;
grant execute on function review_na_fields(text, text, text) to service_role;
