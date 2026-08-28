-- =============================================================
-- 20_item_image.sql · Hand the main product photo to the review grid
--
-- Airtable can turn a public URL into an attachment, which is what makes the
-- photo visible in the grid rather than being a link someone has to click.
-- The URL comes from product_assets, which already holds 60k image rows
-- imported from the ERP.
--
-- "Main" photo = the lowest sequence_no that is still ACTIVE. In the source
-- data that is the plain product shot; the higher numbers are alternate
-- angles, cut-outs and detail crops.
-- =============================================================

create or replace function wf2_next_items(
  p_batch_id uuid,
  p_limit    int default 5
) returns jsonb
language plpgsql
stable
as $$
declare
  v_result jsonb;
begin
  with picked as (
    select bi.id, bi.model_number, bi.product_id, bi.mapping_set_id, bi.template_version_id
    from batch_items bi
    where bi.batch_id = p_batch_id
      and bi.workflow2_status = 'PENDING'
      and bi.product_id is not null
    order by bi.created_at
    limit p_limit
  ),
  rules as (
    select pk.id as item_id,
           r.rule_id, r.target_sheet, r.target_field_key, r.target_field_instance,
           r.output_path, r.prompt_version_id,
           mf.id as marketplace_field_id, mf.display_name
    from picked pk
    cross join lateral effective_mapping_rules(pk.mapping_set_id) r
    left join marketplace_fields mf
           on mf.template_version_id = pk.template_version_id
          and mf.field_key           = r.target_field_key
          and mf.field_instance      = r.target_field_instance
    where r.source_type = 'GENERATED'
  ),
  prompt as (
    select distinct on (rr.item_id)
           rr.item_id, pv.id as prompt_version_id, pv.prompt_code, pv.version,
           -- Assembled here, never stored. system_prompt and
           -- optimization_preferences are each a single source of truth, and
           -- assemble_system_message() is shared with the Airtable preview so
           -- what is previewed cannot drift from what is sent.
           assemble_system_message(pv.system_prompt, pv.optimization_preferences)
             as system_prompt,
           pv.user_template, pv.input_schema, pv.output_schema, pv.model_config
    from rules rr
    join prompt_versions pv on pv.id = rr.prompt_version_id
    where pv.status = 'ACTIVE'
  ),
  -- Fact whitelist. Only keys listed in input_schema.fact_whitelist are
  -- selected, so additional_product_info / internal_only_info cannot reach
  -- the model no matter how the caller behaves.
  facts as (
    select pk.id as item_id,
           coalesce(
             (select jsonb_object_agg(e.key, e.value)
              from jsonb_each(to_jsonb(v)) e
              where e.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'fact_whitelist')
              ) and e.value is not null and e.value <> 'null'::jsonb),
             '{}'::jsonb
           ) as fact_payload,
           coalesce(
             (select jsonb_object_agg(a.key, a.value)
              from jsonb_each(vf.attributes) a
              where a.key in (
                select jsonb_array_elements_text(pr.input_schema -> 'attribute_whitelist')
              )),
             '{}'::jsonb
           ) as attribute_payload
    from picked pk
    join prompt pr on pr.item_id = pk.id
    left join v_product_for_ai v on v.id = pk.product_id
    left join v_product_facts vf on vf.product_id = pk.product_id
  )
  select jsonb_agg(jsonb_build_object(
           'batch_item_id',   pk.id,
           'model_number',    pk.model_number,
           'prompt', jsonb_build_object(
             'prompt_version_id', pr.prompt_version_id,
             'prompt_code',       pr.prompt_code,
             'version',           pr.version,
             'system_prompt',     pr.system_prompt,
             'user_template',     pr.user_template,
             'output_schema',     pr.output_schema,
             'model_config',      pr.model_config
           ),
           'facts',      f.fact_payload,
           'attributes', f.attribute_payload,
           -- For the reviewer, not for the model: the photo is never part of
           -- the prompt, it just goes into the Airtable row so a person can
           -- see what the copy is describing.
           'image_url', (
             -- sequence_no is import order, not importance: for one product
             -- the hero shot sits at #1, for another at #6 behind a back view.
             -- The filename is the reliable signal, so rank on that and fall
             -- back to sequence_no only to break ties.
             select a.source_url
             from product_assets a
             where a.product_id = pk.product_id
               and a.status = 'ACTIVE'
               and a.source_url is not null
             order by
               case
                 -- "4208CAM-1.jpg" — the plain catalogue shot
                 when lower(split_part(a.source_url, '/', -1))
                      = lower(pk.model_number) || '.jpg'            then 1
                 when lower(a.source_url) like '%\_nobg\_front%'    then 2
                 when lower(a.source_url) like '%\_front%'          then 3
                 -- Fabric swatches and unnamed hash files are last resorts:
                 -- a close-up of upholstery tells a reviewer nothing about
                 -- whether the copy matches the product.
                 when lower(a.source_url) like '%swatch%'           then 90
                 when split_part(a.source_url, '/', -1) ~ '^[0-9a-f]{20,}\.'  then 95
                 else 50
               end,
               a.sequence_no
             limit 1
           ),
           'has_required_facts', (
             select bool_or(f.fact_payload ? req)
             from jsonb_array_elements_text(
                    coalesce(pr.input_schema -> 'required_any_of', '[]'::jsonb)
                  ) req
           ),
           'rules', (
             select jsonb_agg(jsonb_build_object(
                      'rule_id',              rr.rule_id,
                      'output_path',          rr.output_path,
                      'target_sheet',         rr.target_sheet,
                      'target_field_key',     rr.target_field_key,
                      'target_field_instance',rr.target_field_instance,
                      'marketplace_field_id', rr.marketplace_field_id,
                      'display_name',         rr.display_name
                    ) order by rr.target_field_instance)
             from rules rr where rr.item_id = pk.id
           )
         ))
  into v_result
  from picked pk
  join prompt pr on pr.item_id = pk.id
  join facts  f  on f.item_id  = pk.id;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

grant execute on function wf2_next_items(uuid, int) to service_role;
