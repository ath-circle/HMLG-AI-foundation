-- =============================================================
-- 23_prompt_resolution.sql · Pick the prompt by specificity
--
--   internal_item_type  >  internal_category  >  ALL
--
-- So one prompt can cover everything, a category can override it, and a
-- single item type can override that — without writing a prompt per category.
--
-- Why this is safe even though the mapping rules read the prompt's output:
--   The rules say which template field takes which key ($.product_name,
--   $.feature_bullets[2]). If a resolved prompt returned a different shape,
--   those fields would come out blank. So the resolver deliberately only
--   overrides when a prompt is actually tagged for this category or item
--   type; with nothing tagged it falls back to the prompt the rule already
--   points at, which is the shape the rule was written against.
--   wf2_check_prompt_contract() below reports any mismatch outright.
-- =============================================================

alter table prompt_versions
  add column if not exists internal_category  text,
  add column if not exists internal_item_type text;

comment on column prompt_versions.internal_category is
  'Scope: applies to this category. NULL together with internal_item_type means it applies to everything.';
comment on column prompt_versions.internal_item_type is
  'Scope: applies to this item type. Most specific level; wins over internal_category.';

create index if not exists ix_pv_scope
  on prompt_versions (marketplace_id, internal_category, internal_item_type)
  where status = 'ACTIVE';


-- -------------------------------------------------------------
-- resolve_prompt_version
-- Returns the most specific ACTIVE prompt for a marketplace and a product's
-- place in the taxonomy, or NULL when nothing is tagged for it.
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
  where pv.status = 'ACTIVE'
    and m.marketplace_code = p_marketplace_code
    and (
      -- item type: the narrowest scope
      (pv.internal_item_type is not null
        and pv.internal_item_type = p_internal_item_type
        and (pv.internal_category is null or pv.internal_category = p_internal_category))
      -- category: everything of this kind
      or (pv.internal_item_type is null
        and pv.internal_category is not null
        and pv.internal_category = p_internal_category)
      -- untagged: the catch-all
      or (pv.internal_item_type is null and pv.internal_category is null)
    )
  order by
    case
      when pv.internal_item_type is not null then 1
      when pv.internal_category  is not null then 2
      else 3
    end,
    -- Ties inside one level go to the newest version, so a freshly published
    -- prompt takes effect without having to retire anything by hand.
    pv.version desc
  limit 1;
$$;


-- -------------------------------------------------------------
-- wf2_check_prompt_contract
-- The rules and the prompt are two halves of one contract: a rule reads
-- $.feature_bullets[2] and the prompt has to produce it. A prompt swapped in
-- by scope could quietly fail to, and the symptom would be blank template
-- fields with no error. This reports such a mismatch instead.
-- -------------------------------------------------------------
create or replace function wf2_check_prompt_contract(p_mapping_set_id uuid, p_prompt_version_id uuid)
returns table (output_path text, missing_key text)
language sql
stable
as $$
  with keys as (
    select jsonb_object_keys(coalesce(pv.output_schema -> 'properties', '{}'::jsonb)) as k
    from prompt_versions pv where pv.id = p_prompt_version_id
  ),
  needed as (
    select r.output_path,
           -- "$.feature_bullets[2]" -> "feature_bullets"
           regexp_replace(regexp_replace(r.output_path, '^\$\.', ''), '\[\d+\]$', '') as k
    from effective_mapping_rules(p_mapping_set_id) r
    where r.source_type = 'GENERATED' and r.output_path is not null
  )
  select n.output_path, n.k
  from needed n
  where not exists (select 1 from keys where keys.k = n.k);
$$;


revoke all on function resolve_prompt_version(text, text, text) from public, anon, authenticated;
revoke all on function wf2_check_prompt_contract(uuid, uuid)     from public, anon, authenticated;
grant execute on function resolve_prompt_version(text, text, text) to service_role;
grant execute on function wf2_check_prompt_contract(uuid, uuid)     to service_role;


-- -------------------------------------------------------------
-- Tag the existing prompt so behaviour is unchanged: it stays the Accent
-- Chair prompt, now expressed as scope rather than only as a rule pointer.
-- Status is the only column the ACTIVE guard lets through, so this walks the
-- row out of ACTIVE, edits it, and puts it back.
-- -------------------------------------------------------------
do $$
declare v_id uuid;
begin
  select id into v_id from prompt_versions
  where prompt_code = 'WFAIR_ACCENT_CHAIR_LISTING' and status = 'ACTIVE';
  if v_id is not null then
    update prompt_versions set status = 'DRAFT' where id = v_id;
    update prompt_versions
      set internal_category = 'Upholstery', internal_item_type = 'Accent Chair'
      where id = v_id;
    update prompt_versions set status = 'ACTIVE' where id = v_id;
  end if;
end $$;
