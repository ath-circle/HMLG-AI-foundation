-- =============================================================
-- 161_erp_payload_set_based.sql · erp_catalog_payload grows linearly with the number of models
--
-- The previous body looked up each model's values with correlated subqueries over one shared list, so the time
-- grew with the square of the number of models: 1600 lines took 6s and a 4400-model upload made erp_diff() (which
-- builds the payload of every pending model in one call) run into the 8s statement limit. The values are now
-- aggregated per model once and joined. Same output as before.
-- =============================================================

create or replace function erp_catalog_payload(p_ids uuid[]) returns jsonb
language sql
stable
as $$
  with pick as (
    -- the same model can have several lines (standalone, and under each set it belongs to); one carries the product facts
    select distinct on (r.model_number) r.model_number, r.raw
    from erp_catalog_raw r
    where r.id = any (p_ids)
    order by r.model_number, (r.row_kind = 'SINGLE') desc, r.last_changed_at desc
  ), vals as (
    select p.model_number, m.target_key, m.slot,
           coalesce(vm.to_value, p.raw->>m.erp_column) as v
    from pick p
    join erp_field_map m on m.active
    left join erp_value_map vm on vm.erp_column = m.erp_column and vm.from_value = p.raw->>m.erp_column
    where nullif(btrim(coalesce(vm.to_value, p.raw->>m.erp_column)), '') is not null
  ), scalars as (
    select model_number, jsonb_object_agg(target_key, btrim(v)) as j from vals where slot is null group by model_number
  ), feats as (
    select model_number, jsonb_agg(btrim(v) order by slot) as j from vals where target_key = 'features' group by model_number
  ), dims as (
    select model_number, jsonb_agg(btrim(v) order by slot) as j from vals where target_key = 'additional_dimensions' group by model_number
  )
  select coalesce(jsonb_agg(
      jsonb_build_object('model', p.model_number)
      || coalesce(s.j, '{}'::jsonb)
      || jsonb_build_object(
           'features', coalesce(f.j, '[]'::jsonb),
           'additional_dimensions', coalesce(d.j, '[]'::jsonb))
      || coalesce((
           -- UPC_Code and UPC Code Type are parallel " / " lists; the HMLG entry is the product's own barcode.
           select jsonb_build_object('upc', btrim(u.val))
           from unnest(string_to_array(p.raw->>'UPC_Code', '/')) with ordinality as u(val, i)
           join unnest(string_to_array(p.raw->>'UPC Code Type', '/')) with ordinality as t(typ, j) on t.j = u.i
           where btrim(t.typ) = 'HMLG' and btrim(u.val) <> ''
           limit 1), '{}'::jsonb)
      || jsonb_build_object('upcs', coalesce((
           -- every (type, code) pair, for product_upc_codes
           select jsonb_agg(distinct jsonb_build_object('type', btrim(t.typ), 'upc', btrim(u.val)))
           from unnest(string_to_array(p.raw->>'UPC_Code', '/')) with ordinality as u(val, i)
           join unnest(string_to_array(p.raw->>'UPC Code Type', '/')) with ordinality as t(typ, j) on t.j = u.i
           where btrim(u.val) <> '' and btrim(t.typ) <> ''), '[]'::jsonb))
    ), '[]'::jsonb)
  from pick p
  left join scalars s on s.model_number = p.model_number
  left join feats f on f.model_number = p.model_number
  left join dims d on d.model_number = p.model_number;
$$;
