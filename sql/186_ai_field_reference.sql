-- =============================================================
-- 186_ai_field_reference.sql · One list of every Fact / Attribute for AI: where it comes from and where to read it
--
-- For a person or an agent on the Supabase MCP: select * from ai_field_reference order by kind, name;
--   kind         fact | attribute | extra
--   source_kind  erp / erp_parsed / erp_computed / table / import / legacy / derived / empty   (see sql/184)
--   erp_column   the ERP column it is filled from (null when it is not an ERP column)
--   read_from    how to read it in SQL
-- Service role only, like the tables it reads.
-- =============================================================

create or replace view ai_field_reference as
  select 'fact'::text as kind, f.name, f.source_kind,
         coalesce(f.erp_column, erp_source_label(f.erp_target_key)) as erp_column,
         case f.name
           when 'set_pieces' then 'not a column: ai_facts_fill(v.id, to_jsonb(v)) -> ''set_pieces'' (sets only)'
           when 'marketplace_collection_name' then 'not a column: collection_marketplace_names.final_name for the product''s collection and the marketplace'
           else 'v_product_for_ai.' || f.name
         end as read_from
    from prompt_ref_fact_fields f
  union all
  select 'attribute', a.name, a.source_kind,
         coalesce(a.erp_column, erp_source_label(a.erp_target_key)),
         'v_product_facts.attributes -> ''' || a.name || ''''
    from prompt_ref_attribute_fields a
  union all
  select 'extra', 'photo_url', 'table', null, 'v_product_for_ai.photo_url (r2_media_files; null = no photo)';

revoke all on ai_field_reference from public, anon, authenticated;
grant select on ai_field_reference to service_role;

comment on view ai_field_reference is 'Every Fact / Attribute for AI: source (ERP column or why not) and how to read it. See the Field Prompt Manager guide, section 07.';
