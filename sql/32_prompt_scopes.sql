-- =============================================================
-- 32_prompt_scopes.sql · One prompt, many scopes
--
-- Airtable's Scope is a linked-record field, and linked records are naturally
-- multi-select: the grid happily lets you attach five taxonomy rows. The
-- reader took scopeIds[0] and dropped the rest without a word, so a prompt
-- tagged for five categories quietly served one - and not necessarily the one
-- you meant, since Airtable's link order is not the order you clicked.
--
-- The single scope column was the wrong shape, not the wrong idea. Scope moves
-- to its own table: one row per scope, many rows per prompt version. Airtable
-- stays multi-select, and every link you make now means something.
--
-- The resolver's ranking is unchanged - item type beats category beats ALL,
-- inside one marketplace. It now ranks scope rows instead of prompt rows, so a
-- prompt scoped to both "Seating | Accent Chairs" and "Accent" competes at
-- each level on its own merit.
-- =============================================================

create table if not exists prompt_version_scopes (
  id                 uuid primary key default gen_random_uuid(),
  prompt_version_id  uuid not null references prompt_versions(id) on delete cascade,
  internal_category  text,
  internal_item_type text,
  created_at         timestamptz not null default now()
);

comment on table prompt_version_scopes is
  'Which products a prompt version applies to. No rows means it applies to nothing; a row with both columns null is the catch-all.';

-- A plain UNIQUE would not dedupe the catch-all row, because NULL is never
-- equal to NULL. Compare on a sentinel so a prompt cannot carry the same
-- scope twice.
create unique index if not exists ux_pvs_scope
  on prompt_version_scopes (
    prompt_version_id,
    coalesce(internal_category,  '*'),
    coalesce(internal_item_type, '*')
  );

create index if not exists ix_pvs_lookup
  on prompt_version_scopes (internal_category, internal_item_type);


-- Move what the columns already held. Prompts with no scope at all become the
-- catch-all row, which is what a null pair meant before.
insert into prompt_version_scopes (prompt_version_id, internal_category, internal_item_type)
select pv.id, pv.internal_category, pv.internal_item_type
from prompt_versions pv
where not exists (
  select 1 from prompt_version_scopes s where s.prompt_version_id = pv.id
);


-- -------------------------------------------------------------
-- resolve_prompt_version · same three levels, now ranked over scope rows
-- -------------------------------------------------------------
create or replace function resolve_prompt_version(
  p_marketplace_code   text,
  p_internal_category  text,
  p_internal_item_type text
) returns uuid
language sql
stable
as $$
  select pv.id
  from prompt_versions pv
  join marketplaces m on m.id = pv.marketplace_id
  join prompt_version_scopes s on s.prompt_version_id = pv.id
  where pv.status = 'ACTIVE'
    and m.marketplace_code = p_marketplace_code
    and (
      -- item type: the narrowest scope
      (s.internal_item_type is not null
        and s.internal_item_type = p_internal_item_type
        and (s.internal_category is null or s.internal_category = p_internal_category))
      -- category: everything of this kind
      or (s.internal_item_type is null
        and s.internal_category is not null
        and s.internal_category = p_internal_category)
      -- ALL: the catch-all
      or (s.internal_item_type is null and s.internal_category is null)
    )
  order by
    case
      when s.internal_item_type is not null then 1
      when s.internal_category  is not null then 2
      else 3
    end,
    -- Ties inside one level go to the newest version, so a freshly published
    -- prompt takes effect without having to retire anything by hand.
    pv.version desc
  limit 1;
$$;


-- -------------------------------------------------------------
-- Read the scopes back for display. Used by prompt_current and by
-- wf2_next_items, so the two never describe the same prompt differently.
-- -------------------------------------------------------------
create or replace function prompt_scope_label(p_prompt_version_id uuid)
returns text
language sql
stable
as $$
  select coalesce(string_agg(label, ', ' order by sort_key, label), 'nothing')
  from (
    select case
             when s.internal_item_type is not null
               then coalesce(s.internal_category || ' | ', '') || s.internal_item_type
             when s.internal_category is not null then s.internal_category
             else 'ALL categories'
           end as label,
           case
             when s.internal_item_type is not null then 1
             when s.internal_category  is not null then 2
             else 3
           end as sort_key
    from prompt_version_scopes s
    where s.prompt_version_id = p_prompt_version_id
  ) t;
$$;

revoke all on function resolve_prompt_version(text, text, text) from public, anon, authenticated;
revoke all on function prompt_scope_label(uuid)                  from public, anon, authenticated;
grant execute on function resolve_prompt_version(text, text, text) to service_role;
grant execute on function prompt_scope_label(uuid)                 to service_role;

alter table prompt_version_scopes enable row level security;
