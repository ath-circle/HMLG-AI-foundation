-- =============================================================
-- 163_erp_purge_orphans.sql · Remove the products the ERP does not list
--
-- erp_purge_orphans(p_dry_run, p_limit) removes products that have no line in erp_catalog_raw and nothing that
-- would be lost with them: no batch item (that foreign key is RESTRICT anyway), no generation item and no reviewed
-- listing. Products with such history stay and are counted in "kept_with_history".
--
-- A product that is a component of a set that stays is kept as well (its set would lose a piece); that is
-- worked out repeatedly until nothing changes. The set relations of the products that go are deleted first
-- (product_relations.child_product_id is RESTRICT). Attributes, identifiers and UPC codes follow by cascade;
-- template_filled_examples keep their row with product_id set to null.
--
-- p_dry_run (default true) only counts. A real run removes at most p_limit products; call it again while "remaining" > 0.
-- Only meaningful after a full ERP export is in erp_catalog_raw.
-- =============================================================

create or replace function erp_purge_orphans(p_dry_run boolean default true, p_limit int default 300)
returns jsonb
language plpgsql
as $$
declare
  v_ids       uuid[];
  v_total     int;
  v_rel       int := 0;
  v_deleted   int := 0;
  v_history   int;
  v_n         int;
begin
  create temporary table tmp_purge on commit drop as
  select p.id
  from product_info_master p
  where not exists (select 1 from erp_catalog_raw r where r.model_number = p.model_number)
    and not exists (select 1 from batch_items bi where bi.product_id = p.id)
    and not exists (select 1 from generation_items gi where gi.model_number = p.model_number)
    and not exists (select 1 from reviewed_listings rl where rl.model_number = p.model_number);

  -- a component of a set that stays has to stay
  loop
    delete from tmp_purge t
    using product_relations r
    where r.child_product_id = t.id and r.relation_type = 'COMPONENT'
      and r.parent_product_id not in (select id from tmp_purge);
    get diagnostics v_n = row_count;
    exit when v_n = 0;
  end loop;

  select count(*) into v_total from tmp_purge;
  -- the ones that stay: history, or a component of a set that stays
  select count(*) into v_history
  from product_info_master p
  where not exists (select 1 from erp_catalog_raw r where r.model_number = p.model_number)
    and p.id not in (select id from tmp_purge);

  if not p_dry_run then
    select array_agg(id) into v_ids from (select id from tmp_purge order by id limit greatest(p_limit, 1)) x;
    if v_ids is not null then
      delete from product_relations where parent_product_id = any (v_ids) or child_product_id = any (v_ids);
      get diagnostics v_rel = row_count;
      delete from product_info_master where id = any (v_ids);
      get diagnostics v_deleted = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'dry_run',            p_dry_run,
    'can_remove',         v_total,
    'removed',            v_deleted,
    'relations_removed',  v_rel,
    'remaining',          v_total - v_deleted,
    'kept_with_history',  v_history
  );
end;
$$;

revoke execute on function erp_purge_orphans(boolean, int) from public, anon, authenticated;
grant execute on function erp_purge_orphans(boolean, int) to service_role;
