-- =============================================================
-- 188_field_rules_marketplace_only.sql · field prompts are set per marketplace x field only
--
-- The Field Prompt Manager no longer has category / item-type rows. Category differences live in the category
-- preference (taxonomy_preferences), which listing-api adds to every call by the product's category.
-- The category and item-type rows that existed are kept in field_prompt_rules_archive (not read by anything),
-- then removed from the draft; publishing the scopes puts the change live (field_prompts_publish).
-- =============================================================
create table if not exists field_prompt_rules_archive (like public.field_prompt_rules including defaults);
alter table field_prompt_rules_archive add column if not exists archived_at timestamptz not null default now();
alter table field_prompt_rules_archive enable row level security;
insert into field_prompt_rules_archive
  select r.*, now() from public.field_prompt_rules r
  where r.category is not null
    and not exists (select 1 from field_prompt_rules_archive a where a.id = r.id);
delete from fp_draft.field_prompt_rules where category is not null;
