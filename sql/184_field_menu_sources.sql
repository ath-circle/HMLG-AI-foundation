-- =============================================================
-- 184_field_menu_sources.sql · Where each Fact / Attribute for AI comes from, for the menus
--
-- Field Prompt Manager ("which data to read") and the Extract Data tab list the Fact / Attribute names. Those names are
-- the PIM's own; this adds, next to each, the ERP column it is filled from (or why it is not an ERP column).
--
--   source_kind   erp           one ERP column (or a numbered run of them) maps straight onto it
--                 erp_parsed    read out of ERP text (Additional Dimension "Label: value", Bullet Point wording)
--                 erp_computed  worked out at read time from ERP's set structure (set_pieces)
--                 table         its own table (collection names, collection copy)
--                 import        New Arrival / New Template import, not ERP
--                 legacy        old data no ERP column feeds
--                 derived       the PIM works it out itself
--                 empty         nothing fills it any more
--   erp_target_key  the erp_field_map target the label is read from (so a change in the map shows up here)
--   erp_column      the label itself, for a column erp_field_map does not carry
-- The label of a numbered run reads "Bullet Point 1–15".
-- =============================================================

alter table prompt_ref_fact_fields      add column if not exists source_kind text, add column if not exists erp_target_key text, add column if not exists erp_column text;
alter table prompt_ref_attribute_fields add column if not exists source_kind text, add column if not exists erp_target_key text, add column if not exists erp_column text;

create or replace function erp_source_label(p_target_key text)
returns text
language sql
stable
as $$
  select case when count(*) = 0 then null
              when count(*) = 1 then min(erp_column)
              else regexp_replace(min(erp_column order by slot), '\s*\d+$', '') || ' ' || min(slot) || '–' || max(slot) end
  from erp_field_map
  where target_key = p_target_key and active
$$;

-- Facts. (features is renamed bullet_points by sql/185; both names are covered so the order of the two files does not matter.)
update prompt_ref_fact_fields f
   set source_kind = v.kind, erp_target_key = v.tk, erp_column = v.col
  from (values
    ('model_number',               'erp',          null,                  'Master / Single'),
    ('description',                'erp',          'description',         null),
    ('long_description',           'erp',          'long_description',    null),
    ('features',                   'erp',          'features',            null),
    ('bullet_points',              'erp',          'features',            null),
    ('collection_name',            'erp',          'collection',          null),
    ('country_of_origin',          'erp',          'country',             null),
    ('setup_size_raw',             'erp',          'setup_size',          null),
    ('carton_dimension_raw',       'erp',          'carton_dimension',    null),
    ('cbf',                        'erp',          'cbf',                 null),
    ('gross_weight',               'erp',          'gross_weight',        null),
    ('net_weight',                 'erp',          'net_weight',          null),
    ('fabric_type',                'erp',          'fabric_type',         null),
    ('fabric_color',               'erp',          'fabric_color',        null),
    ('fabric_content',             'erp',          'fabric_content',      null),
    ('fabric_cleaning_code',       'erp',          'fabric_cleaning_code', null),
    ('set_pieces',                 'erp_computed', null,                  'Single (2) + the set''s components'),
    ('marketplace_collection_name','table',        null,                  null),
    ('collection_marketing_copy',  'table',        null,                  null),
    ('selling_features',           'legacy',       null,                  null),
    ('internal_category_code',     'legacy',       null,                  null),
    ('variant_group_key',          'derived',      null,                  null),
    ('sellable_standalone',        'derived',      null,                  null),
    ('mbs_type',                   'empty',        null,                  null),
    ('product_style',              'empty',        null,                  null),
    ('product_type',               'empty',        null,                  null),
    ('pieces_per_carton',          'empty',        null,                  null),
    ('case_pack',                  'empty',        null,                  null)
  ) as v(name, kind, tk, col)
 where f.name = v.name;

-- Attributes. 21 dimension-style ones are read out of "Additional Dimension 1-10"; swivel and weight_capacity out of the
-- Bullet Point wording; assembly_required is ERP's Need Assembled; the filter_* ones come from the New Arrival / New Template imports.
update prompt_ref_attribute_fields set source_kind = 'erp_parsed', erp_target_key = 'additional_dimensions', erp_column = null;
update prompt_ref_attribute_fields set erp_target_key = 'features' where name = 'swivel';
-- weight_capacity: the Additional Dimension text first, the Bullet Point wording where that has none
update prompt_ref_attribute_fields set erp_target_key = null, erp_column = 'Additional Dimension 1–10 / Bullet Point 1–15' where name = 'weight_capacity';
update prompt_ref_attribute_fields set source_kind = 'erp', erp_target_key = null, erp_column = 'Need Assembled'
 where name = 'assembly_required';
update prompt_ref_attribute_fields set source_kind = 'import', erp_target_key = null, erp_column = null
 where name like 'filter\_%';

-- name -> {kind, erp} for the page. erp is the label ("Product Romance", "Bullet Point 1–15"), null when none.
create or replace function field_menu_sources()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'facts', coalesce((select jsonb_object_agg(name, jsonb_build_object('kind', source_kind,
                              'erp', coalesce(erp_column, erp_source_label(erp_target_key)))) from prompt_ref_fact_fields), '{}'::jsonb),
    'attributes', coalesce((select jsonb_object_agg(name, jsonb_build_object('kind', source_kind,
                              'erp', coalesce(erp_column, erp_source_label(erp_target_key)))) from prompt_ref_attribute_fields), '{}'::jsonb))
$$;

-- Extract Data's own option lists carry the same map.
create or replace function extract_config_get()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'fact_fields',        to_jsonb(c.fact_fields),
    'attribute_fields',   to_jsonb(c.attribute_fields),
    'include_image_link', c.include_image_link,
    'collection_marketplaces', to_jsonb(c.collection_marketplaces),
    'updated_at',         c.updated_at,
    'updated_by',         c.updated_by,
    'fact_options',       (select coalesce(jsonb_agg(name order by name), '[]'::jsonb)
                           from prompt_ref_fact_fields where name <> 'marketplace_collection_name'),
    'attribute_options',  (select coalesce(jsonb_agg(name order by name), '[]'::jsonb) from prompt_ref_attribute_fields),
    'collection_options', (select coalesce(jsonb_agg(m.marketplace_name order by m.marketplace_name), '[]'::jsonb)
                           from marketplaces m
                           where m.marketplace_name not ilike '%-test%'
                             and exists (select 1 from collection_marketplace_names n where n.marketplace_id = m.id)),
    'sources',            field_menu_sources()
  )
  from extract_data_config c
  where c.id
$$;

revoke all on function erp_source_label(text) from public, anon, authenticated;
revoke all on function field_menu_sources() from public, anon, authenticated;
revoke all on function extract_config_get() from public, anon, authenticated;
grant execute on function erp_source_label(text) to service_role;
grant execute on function field_menu_sources() to service_role;
grant execute on function extract_config_get() to service_role;
