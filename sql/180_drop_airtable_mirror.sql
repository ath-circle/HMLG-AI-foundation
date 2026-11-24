-- =============================================================
-- 180_drop_airtable_mirror.sql · The Airtable mirror tables are gone
--
-- Airtable is not used any more (user, 2026-11-24). listing-api (v136) no longer writes generation_items /
-- generation_batches and no page links to Airtable. This migration:
--   1. keeps a copy of both mirror tables, _bak_generation_items_20261124 and _bak_generation_batches_20261124
--      (RLS on, service_role only) - drop them whenever you are sure nobody wants the old Airtable-era rows;
--   2. makes erp_orphans() and erp_purge_orphans() stop looking at generation_items (their "history" check now uses
--      batch_items, reviewed_listings and r2_media_files only; erp_orphans() loses its generation_items column);
--   3. drops wf3_save_reviewed_listings() (its only caller was the "Save reviewed record" action, removed in v136);
--   4. drops generation_items and generation_batches (nothing else referenced them: no view, no foreign key, no function).
--
-- Left alone on purpose: the airtable_record_id columns (reviewed_listings.airtable_record_id is the key Copy Table
-- writes its 'rv:<item>' rows under; collection_marketplace_names.airtable_record_id is just an unused column) and
-- wf2_claim_failed_items() (listing-api still calls it).
--
-- Rollback: create table generation_items as table _bak_generation_items_20261124 (same for the batches) and restore
-- the two function bodies from sql/160 and sql/163. Nothing needs the tables to exist.
-- =============================================================

create table if not exists _bak_generation_batches_20261124 as select * from generation_batches;
create table if not exists _bak_generation_items_20261124 as select * from generation_items;
alter table _bak_generation_batches_20261124 enable row level security;
alter table _bak_generation_items_20261124 enable row level security;
revoke all on _bak_generation_batches_20261124, _bak_generation_items_20261124 from public, anon, authenticated;

-- erp_orphans(): the output columns change, so the function is replaced, not altered
drop function if exists erp_orphans();
create function erp_orphans()
returns table(model_number text, batch_items bigint, relations bigint, reviewed bigint, r2_files bigint, created_at timestamp with time zone)
language sql stable as $$
  select p.model_number,
         (select count(*) from batch_items bi where bi.product_id = p.id),
         (select count(*) from product_relations r where r.parent_product_id = p.id or r.child_product_id = p.id),
         (select count(*) from reviewed_listings rl where rl.model_number = p.model_number),
         (select count(*) from r2_media_files r2 where r2.model_number = p.model_number),
         p.created_at
  from product_info_master p
  where not exists (select 1 from erp_catalog_raw r where r.model_number = p.model_number)
  order by p.model_number;
$$;
revoke execute on function erp_orphans() from public, anon, authenticated;
grant execute on function erp_orphans() to service_role;

create or replace function erp_purge_orphans(p_dry_run boolean default true, p_limit integer default 300) returns jsonb
language plpgsql as $$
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

drop function if exists wf3_save_reviewed_listings(jsonb);

drop table if exists generation_items;
drop table if exists generation_batches;
