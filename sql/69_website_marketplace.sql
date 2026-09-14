-- =============================================================
-- 69_website_marketplace.sql · "Website" — a marketplace with no AI call
--
-- Every other marketplace resolves a Prompt Manager row and runs two
-- OpenAI calls (Call 1 SELECT -> Content Plan -> Call 2 WRITE -> final
-- copy). Website skips both: it just copies product_info_master's own
-- long_description/features straight into Romance Copy/Feature Bullets,
-- because the point of this option is to reproduce what the official
-- website already shows, verbatim, not to have the AI rewrite it.
--
-- No prompt row exists for this marketplace and none is needed —
-- wf2_write_result() already takes p_prompt_version_id as nullable
-- (sql/58). Seeding a fake placeholder prompt just to satisfy
-- resolve_prompt_version() would be a more confusing path than simply
-- giving listing-api a separate, much simpler function to pull items from.
--
-- Title has no source in this schema at all (confirmed against a real
-- product: the desired title text doesn't match collection_name or
-- anything else here) - listing-api fills it with a literal "【collection】"
-- placeholder for a human to replace by hand, same idea as Overstock's
-- existing [FILL: ...] placeholders.
-- =============================================================

insert into marketplaces (marketplace_code, marketplace_name)
values ('WEB', 'Website')
on conflict (marketplace_code) do nothing;

create or replace function wf2_next_website_items(
  p_batch_id uuid,
  p_limit    int default 500
) returns jsonb
language sql
stable
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'batch_item_id',     x.id,
           'model_number',      x.model_number,
           'long_description',  x.long_description,
           'features',          to_jsonb(x.features)
         )), '[]'::jsonb)
  from (
    select bi.id, bi.model_number, p.long_description, p.features
    from batch_items bi
    join product_info_master p on p.id = bi.product_id
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ) x;
$$;

revoke all on function wf2_next_website_items(uuid, int) from public, anon, authenticated;
grant execute on function wf2_next_website_items(uuid, int) to service_role;
