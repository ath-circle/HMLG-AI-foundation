-- =============================================================
-- 144_field_prompt_drafts.sql · Draft / publish / version history / rollback / test for the field prompts
--
--   public.*  (the four config tables of sql/137, 138, 142)   = PUBLISHED. listing-api reads only these.
--   fp_draft.* (same tables, same columns)                    = DRAFT. The Field Prompt Manager page edits these.
--   field_prompt_versions                                     = every publish / rollback, with the whole config
--
--   Save     writes the draft (field_prompts_save, sql/143, now pointed at fp_draft).
--   Publish  copies the draft over the published tables and records a new version (field_prompts_publish).
--   Rollback puts an older version's config into BOTH the published tables and the draft, as a new version
--            (field_prompts_rollback), so history only grows.
--   Test     runs the draft's rules on one model without touching anything (field_test_context_draft; listing-api
--            action field_test builds the prompts and calls the model).
--
-- The draft schema has its own copy of the resolver functions (same text, SET search_path = fp_draft, public), made by
-- fp_draft_sync_functions(). RUN IT AGAIN whenever one of these public functions changes:
--   field_rule_platform_keys, field_rules_resolve, selection_rules_text, brand_voice_text,
--   taxonomy_preference_json, field_test_context
-- compliance_rules is not versioned (not edited on the page); the draft functions read the public one.
-- =============================================================

create schema if not exists fp_draft;

do $$
begin
  if to_regclass('fp_draft.field_prompt_rules') is null then
    create table fp_draft.field_prompt_rules (like public.field_prompt_rules including all);
    insert into fp_draft.field_prompt_rules select * from public.field_prompt_rules;
  end if;
  if to_regclass('fp_draft.marketplace_selection_rules') is null then
    create table fp_draft.marketplace_selection_rules (like public.marketplace_selection_rules including all);
    insert into fp_draft.marketplace_selection_rules select * from public.marketplace_selection_rules;
  end if;
  if to_regclass('fp_draft.marketplace_brand_voice') is null then
    create table fp_draft.marketplace_brand_voice (like public.marketplace_brand_voice including all);
    insert into fp_draft.marketplace_brand_voice select * from public.marketplace_brand_voice;
  end if;
  if to_regclass('fp_draft.taxonomy_preferences') is null then
    create table fp_draft.taxonomy_preferences (like public.taxonomy_preferences including all);
    insert into fp_draft.taxonomy_preferences select * from public.taxonomy_preferences;
  end if;
end $$;

create table if not exists field_prompt_versions (
  version      int primary key,
  kind         text not null default 'publish' check (kind in ('baseline', 'publish', 'rollback')),
  note         text,
  doc          jsonb not null,
  published_by text,
  published_at timestamptz not null default now()
);
alter table field_prompt_versions enable row level security;

-- ---------- the whole config as one document (without timestamps, so two documents compare equal) ----------
create or replace function field_prompts_doc(p_source text default 'live')
returns jsonb
language plpgsql
stable
as $$
declare s text := case when p_source = 'draft' then 'fp_draft' else 'public' end; r jsonb;
begin
  execute format($f$
    select jsonb_build_object(
      'rules', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'category', category,
                 'item_type', item_type, 'field', field, 'settings', settings)
                 order by coalesce(marketplace_code, ''), coalesce(category, ''), coalesce(item_type, ''), field)
               from %1$I.field_prompt_rules), '[]'::jsonb),
      'selection', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'rules', rules)
                 order by marketplace_code) from %1$I.marketplace_selection_rules), '[]'::jsonb),
      'voices', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'brand', brand, 'goal', goal,
                 'shopper', shopper, 'rewards', rewards, 'emphasize', emphasize, 'sound', sound, 'rules', rules,
                 'writing_style', writing_style) order by marketplace_code) from %1$I.marketplace_brand_voice), '[]'::jsonb),
      'preferences', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'item_type', item_type,
                 'features', features, 'keywords', keywords, 'inherit', inherit, 'guidance', guidance)
                 order by coalesce(category, ''), coalesce(item_type, '')) from %1$I.taxonomy_preferences), '[]'::jsonb))
  $f$, s) into r;
  return r;
end
$$;

-- replace one side (published or draft) by a document
create or replace function field_prompts_apply_doc(p_doc jsonb, p_target text, p_by text)
returns void
language plpgsql
as $$
declare s text := case when p_target = 'draft' then 'fp_draft' else 'public' end;
begin
  execute format('delete from %I.field_prompt_rules where true', s);   -- the API role refuses a DELETE without WHERE (pg-safeupdate)
  execute format($f$insert into %1$I.field_prompt_rules (marketplace_code, category, item_type, field, settings, updated_by)
    select marketplace_code, category, item_type, field, settings, %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'rules') as x(marketplace_code text, category text, item_type text, field text, settings jsonb)$f$,
    s, p_by, p_doc::text);
  execute format('delete from %I.marketplace_selection_rules where true', s);   -- the API role refuses a DELETE without WHERE (pg-safeupdate)
  execute format($f$insert into %1$I.marketplace_selection_rules (marketplace_code, rules, updated_by)
    select marketplace_code, rules, %2$L from jsonb_to_recordset(%3$L::jsonb -> 'selection') as x(marketplace_code text, rules text)$f$,
    s, p_by, p_doc::text);
  execute format('delete from %I.marketplace_brand_voice where true', s);   -- the API role refuses a DELETE without WHERE (pg-safeupdate)
  execute format($f$insert into %1$I.marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style, updated_by)
    select marketplace_code, coalesce(brand, ''), coalesce(goal, ''), coalesce(shopper, '{}'), coalesce(rewards, '{}'),
           coalesce(emphasize, '{}'), coalesce(sound, '{}'), coalesce(rules, '{}'), coalesce(writing_style, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'voices') as x(marketplace_code text, brand text, goal text, shopper text[], rewards text[],
         emphasize text[], sound text[], rules text[], writing_style text)$f$, s, p_by, p_doc::text);
  execute format('delete from %I.taxonomy_preferences where true', s);   -- the API role refuses a DELETE without WHERE (pg-safeupdate)
  execute format($f$insert into %1$I.taxonomy_preferences (category, item_type, features, keywords, inherit, guidance, updated_by)
    select category, item_type, coalesce(features, '{}'::jsonb), coalesce(keywords, '{}'), coalesce(inherit, true), coalesce(guidance, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'preferences') as x(category text, item_type text, features jsonb, keywords text[], inherit boolean, guidance text)$f$,
    s, p_by, p_doc::text);
end
$$;

-- baseline: the config as it is now is version 1
insert into field_prompt_versions (version, kind, note, doc, published_by)
select 1, 'baseline', 'Baseline: the rules before drafts and versions existed', field_prompts_doc('live'), 'system'
where not exists (select 1 from field_prompt_versions);

-- ---------- publish / rollback ----------
create or replace function field_prompts_publish(p_by text, p_note text default null)
returns jsonb
language plpgsql
as $$
declare d jsonb := field_prompts_doc('draft'); v int;
begin
  lock table field_prompt_versions in exclusive mode;
  if d = field_prompts_doc('live') then raise exception 'Nothing to publish: the draft is the same as the published rules'; end if;
  perform field_prompts_apply_doc(d, 'live', p_by);
  insert into field_prompt_versions (version, kind, note, doc, published_by)
  values ((select coalesce(max(version), 0) + 1 from field_prompt_versions), 'publish', nullif(btrim(coalesce(p_note, '')), ''), d, p_by)
  returning version into v;
  return jsonb_build_object('version', v);
end
$$;

create or replace function field_prompts_rollback(p_version int, p_by text)
returns jsonb
language plpgsql
as $$
declare d jsonb; v int;
begin
  lock table field_prompt_versions in exclusive mode;
  select doc into d from field_prompt_versions where version = p_version;
  if d is null then raise exception 'There is no version %', p_version; end if;
  perform field_prompts_apply_doc(d, 'live', p_by);
  perform field_prompts_apply_doc(d, 'draft', p_by);
  insert into field_prompt_versions (version, kind, note, doc, published_by)
  values ((select max(version) + 1 from field_prompt_versions), 'rollback', 'Rollback to v' || p_version, d, p_by)
  returning version into v;
  return jsonb_build_object('version', v, 'restored', p_version);
end
$$;

-- throw the draft away: back to what is published
create or replace function field_prompts_discard_draft(p_by text)
returns void
language sql
as $$ select field_prompts_apply_doc(field_prompts_doc('live'), 'draft', p_by) $$;

-- version number, who published it, how much of the draft is not published yet, and which production switches it flips
create or replace function field_prompts_status()
returns jsonb
language sql
stable
as $$
  select jsonb_build_object(
    'version',      (select max(version) from field_prompt_versions),
    'published_at', (select published_at from field_prompt_versions order by version desc limit 1),
    'published_by', (select published_by from field_prompt_versions order by version desc limit 1),
    'pending', jsonb_build_object(
      'rules',
        (select count(*) from (select marketplace_code, category, item_type, field, settings from fp_draft.field_prompt_rules
                               except select marketplace_code, category, item_type, field, settings from public.field_prompt_rules) a)
        + (select count(*) from (select marketplace_code, category, item_type, field from public.field_prompt_rules
                                 except select marketplace_code, category, item_type, field from fp_draft.field_prompt_rules) b),
      'selection',
        (select count(*) from (select marketplace_code, rules from fp_draft.marketplace_selection_rules
                               except select marketplace_code, rules from public.marketplace_selection_rules) a)
        + (select count(*) from (select marketplace_code from public.marketplace_selection_rules
                                 except select marketplace_code from fp_draft.marketplace_selection_rules) b),
      'voices',
        (select count(*) from (select marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style from fp_draft.marketplace_brand_voice
                               except select marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style from public.marketplace_brand_voice) a)
        + (select count(*) from (select marketplace_code from public.marketplace_brand_voice
                                 except select marketplace_code from fp_draft.marketplace_brand_voice) b),
      'preferences',
        (select count(*) from (select category, item_type, features, keywords, inherit, guidance from fp_draft.taxonomy_preferences
                               except select category, item_type, features, keywords, inherit, guidance from public.taxonomy_preferences) a)
        + (select count(*) from (select category, item_type from public.taxonomy_preferences
                                 except select category, item_type from fp_draft.taxonomy_preferences) b)),
    'switches', coalesce((
      select jsonb_agg(jsonb_build_object('code', c.code, 'on', s.d))
      from (values ('WFAIR'), ('AMZLEX'), ('HD'), ('OVSTK'), ('WMDV'), ('website-wholesale')) c(code)
      cross join lateral (select
          coalesce((select (settings ->> 'use_field_prompts')::boolean from fp_draft.field_prompt_rules
                    where marketplace_code = c.code and category is null and item_type is null and field = '*'), false) as d,
          coalesce((select (settings ->> 'use_field_prompts')::boolean from public.field_prompt_rules
                    where marketplace_code = c.code and category is null and item_type is null and field = '*'), false) as l) s
      where s.d <> s.l), '[]'::jsonb))
$$;

-- ---------- test: the context of one model for one marketplace (no batch needed) ----------
create or replace function field_test_context(p_marketplace_code text, p_model_number text)
returns jsonb
language sql
stable
as $$
  with b as (
    select m.id as marketplace_id, m.marketplace_code, pm.marketplace_code as parent_code
    from marketplaces m left join marketplaces pm on pm.id = m.parent_marketplace_id
    where m.marketplace_code = p_marketplace_code
  ),
  p as (select * from product_info_master where model_number = p_model_number limit 1),
  it as (
    select p.id as product_id, p.model_number, p.internal_category, p.internal_item_type, p.collection_name, b.marketplace_id,
           b.marketplace_code, b.parent_code,
           field_rules_resolve(b.marketplace_code, p.internal_category, p.internal_item_type) as cfg
    from p cross join b
  )
  select jsonb_build_object(
    'model_number', it.model_number,
    'category',     it.internal_category,
    'item_type',    it.internal_item_type,
    'photo_key',    r2_photo_key(it.model_number),
    'config',       it.cfg,
    'brand_voice',
      case
        when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'boolean' and not (it.cfg #>> '{fields,*,brand_voice}')::boolean then null
        when jsonb_typeof(it.cfg #> '{fields,*,brand_voice}') = 'string' then brand_voice_text(it.cfg #>> '{fields,*,brand_voice}')
        when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.marketplace_code) then brand_voice_text(it.marketplace_code)
        when exists (select 1 from marketplace_brand_voice v where v.marketplace_code = it.parent_code) then brand_voice_text(it.parent_code)
        else brand_voice_text('')
      end,
    'selection_rules',
      case
        when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'boolean' and not (it.cfg #>> '{fields,*,selection_rules}')::boolean then null
        when jsonb_typeof(it.cfg #> '{fields,*,selection_rules}') = 'string' then selection_rules_text(it.cfg #>> '{fields,*,selection_rules}')
        when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.marketplace_code) then selection_rules_text(it.marketplace_code)
        when exists (select 1 from marketplace_selection_rules r where r.marketplace_code = it.parent_code) then selection_rules_text(it.parent_code)
        else selection_rules_text('')
      end,
    'taxonomy_preference', taxonomy_preference_json(it.internal_category, it.internal_item_type),
    'facts', coalesce((select jsonb_object_agg(e.key, e.value)
                       from jsonb_each(to_jsonb(v) || jsonb_build_object('marketplace_collection_name',
                              to_jsonb(coalesce(cmn.final_name, '【collection name placeholder】')))) e
                       where e.value is not null and e.value <> 'null'::jsonb), '{}'::jsonb),
    'attributes', coalesce(f.attributes, '{}'::jsonb))
  from it
  left join v_product_for_ai v on v.id = it.product_id
  left join v_product_facts f on f.product_id = it.product_id
  left join collection_marketplace_names cmn
         on cmn.collection_name = it.collection_name and cmn.marketplace_id = it.marketplace_id and cmn.final_name is not null
$$;

-- ---------- the draft copies of the resolver functions ----------
create or replace function fp_draft_sync_functions()
returns void
language plpgsql
as $$
declare r record; def text;
begin
  for r in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('field_rule_platform_keys', 'field_rules_resolve', 'selection_rules_text', 'brand_voice_text',
                        'taxonomy_preference_json', 'field_test_context')
  loop
    def := pg_get_functiondef(r.oid);
    def := replace(def, 'FUNCTION public.', 'FUNCTION fp_draft.');
    def := replace(def, E'\nAS $function$', E'\n SET search_path TO fp_draft, public\nAS $function$');
    execute def;
  end loop;
  execute 'grant usage on schema fp_draft to service_role';
  execute 'grant all on all tables in schema fp_draft to service_role';
  execute 'grant execute on all functions in schema fp_draft to service_role';
end
$$;

select fp_draft_sync_functions();

create or replace function field_test_context_draft(p_marketplace_code text, p_model_number text)
returns jsonb
language sql
stable
as $$ select fp_draft.field_test_context(p_marketplace_code, p_model_number) $$;

-- Save now writes the draft
alter function field_prompts_save(jsonb, text) set search_path = fp_draft, public;

-- everything is closed to the browser; only the service role (the Edge Functions) uses it
alter table fp_draft.field_prompt_rules enable row level security;
alter table fp_draft.marketplace_selection_rules enable row level security;
alter table fp_draft.marketplace_brand_voice enable row level security;
alter table fp_draft.taxonomy_preferences enable row level security;
revoke all on table field_prompt_versions from public, anon, authenticated;
grant all on table field_prompt_versions to service_role;
revoke all on function field_prompts_doc(text), field_prompts_apply_doc(jsonb, text, text), field_prompts_publish(text, text),
  field_prompts_rollback(int, text), field_prompts_discard_draft(text), field_prompts_status(), field_test_context(text, text),
  field_test_context_draft(text, text), fp_draft_sync_functions() from public, anon, authenticated;
grant execute on function field_prompts_doc(text), field_prompts_apply_doc(jsonb, text, text), field_prompts_publish(text, text),
  field_prompts_rollback(int, text), field_prompts_discard_draft(text), field_prompts_status(), field_test_context(text, text),
  field_test_context_draft(text, text), fp_draft_sync_functions() to service_role;

-- the published version number, recorded on every generated result (listing-api)
create or replace function field_rules_version()
returns int
language sql
stable
as $$ select coalesce(max(version), 0) from field_prompt_versions $$;
revoke all on function field_rules_version() from public, anon, authenticated;
grant execute on function field_rules_version() to service_role;
