-- =============================================================
-- 59_ensure_marketplace.sql · Auto-register a test marketplace on first use
--
-- wf2_prepare_batch and prompt_publish both hard-fail with "Unknown
-- marketplace" when marketplaces has no row for the given marketplace_code —
-- a deliberate safety net for the 6 real marketplaces (catches a typo before
-- it does something wrong). The web form's "Other" option and an ad hoc
-- Airtable Marketplace value need the opposite: a brand-new code should just
-- start working, so a person can test new prompts without a schema change.
--
-- This is *only* called for a marketplace name that isn't in
-- _shared/marketplaces.ts's MARKETPLACE_CODE map (see resolveMarketplaceCode)
-- — the 6 known marketplaces never reach this function, so their behavior
-- (and the safety net for a typo'd real name) is unchanged.
--
-- Generation itself doesn't need anything beyond this row: since
-- sql/45_decouple_generation_from_mapping.sql, wf2_next_items resolves a
-- prompt directly (resolve_prompt_version) and listing-api writes Product
-- Name/Romance Copy/Feature Bullets straight from the parsed AI response —
-- neither needs a marketplace_categories/mapping_sets/template_versions row.
-- Those exist for a not-yet-built "export to marketplace's official
-- template" step, orthogonal to today's generate-into-Airtable pipeline.
-- =============================================================

create or replace function wf0_ensure_marketplace(
  p_marketplace_code text,
  p_marketplace_name text
) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into marketplaces (marketplace_code, marketplace_name, notes)
  values (p_marketplace_code, p_marketplace_name, 'Auto-registered test marketplace')
  on conflict (marketplace_code) do nothing
  returning id into v_id;

  if v_id is null then
    select id into v_id from marketplaces where marketplace_code = p_marketplace_code;
  end if;

  return v_id;
end;
$$;

revoke all on function wf0_ensure_marketplace(text, text) from public, anon, authenticated;
grant execute on function wf0_ensure_marketplace(text, text) to service_role;
