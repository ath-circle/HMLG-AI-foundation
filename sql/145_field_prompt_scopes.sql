-- =============================================================
-- 145_field_prompt_scopes.sql · Publish, roll back and version each marketplace on its own
--
-- A SCOPE is one marketplace code (WFAIR, AMZLEX, HD, ...) or 'shared'. Which scope a row belongs to:
--   field_prompt_rules           coalesce(marketplace_code, 'shared')            (Global rows are shared)
--   marketplace_selection_rules  marketplace_code, '' (the general text) = shared
--   marketplace_brand_voice      marketplace_code, '' (the general voice) = shared
--   taxonomy_preferences         always shared (they apply to every marketplace)
-- The draft stays ONE copy (fp_draft). Publish / Rollback / Discard work on chosen scopes only; every scope has its
-- own version counter and history (field_prompt_scope_versions). A marketplace builds on 'shared', so publishing
-- a marketplace alone leaves it inheriting the published shared rules.
--
-- Also: the test can run on the draft PLUS unsaved edits without saving anything (field_test_context_run), or on the
-- published rules.
-- =============================================================

create table if not exists field_prompt_scope_versions (
  scope        text not null,
  version      int  not null,
  kind         text not null default 'publish' check (kind in ('baseline', 'publish', 'rollback')),
  note         text,
  doc          jsonb not null,                 -- that scope's slice of the config
  published_by text,
  published_at timestamptz not null default now(),
  primary key (scope, version)
);
alter table field_prompt_scope_versions enable row level security;

drop function if exists field_prompts_publish(text, text);
drop function if exists field_prompts_rollback(int, text);
drop function if exists field_prompts_discard_draft(text);
drop function if exists field_prompts_apply_doc(jsonb, text, text);
drop function if exists field_prompts_doc(text);
drop function if exists field_prompts_status();

-- the config (or one scope of it) as one document
create or replace function field_prompts_doc(p_source text default 'live', p_scope text default null)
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
               from %1$I.field_prompt_rules where (%2$L::text is null or coalesce(marketplace_code, 'shared') = %2$L)), '[]'::jsonb),
      'selection', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'rules', rules)
                 order by marketplace_code) from %1$I.marketplace_selection_rules
                 where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)), '[]'::jsonb),
      'voices', coalesce((select jsonb_agg(jsonb_build_object('marketplace_code', marketplace_code, 'brand', brand, 'goal', goal,
                 'shopper', shopper, 'rewards', rewards, 'emphasize', emphasize, 'sound', sound, 'rules', rules,
                 'writing_style', writing_style) order by marketplace_code) from %1$I.marketplace_brand_voice
                 where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)), '[]'::jsonb),
      'preferences', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'item_type', item_type,
                 'features', features, 'keywords', keywords, 'inherit', inherit, 'guidance', guidance)
                 order by coalesce(category, ''), coalesce(item_type, '')) from %1$I.taxonomy_preferences
                 where (%2$L::text is null or %2$L = 'shared')), '[]'::jsonb))
  $f$, s, p_scope) into r;
  return r;
end
$$;

-- replace one side (published or draft), for one scope or (p_scope null) everything, by a document
create or replace function field_prompts_apply_doc(p_doc jsonb, p_target text, p_by text, p_scope text default null)
returns void
language plpgsql
as $$
declare s text := case when p_target = 'draft' then 'fp_draft' else 'public' end;
begin
  execute format($f$delete from %1$I.field_prompt_rules where (%2$L::text is null or coalesce(marketplace_code, 'shared') = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.field_prompt_rules (marketplace_code, category, item_type, field, settings, updated_by)
    select marketplace_code, category, item_type, field, settings, %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'rules') as x(marketplace_code text, category text, item_type text, field text, settings jsonb)$f$,
    s, p_by, p_doc::text);
  execute format($f$delete from %1$I.marketplace_selection_rules
    where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.marketplace_selection_rules (marketplace_code, rules, updated_by)
    select marketplace_code, rules, %2$L from jsonb_to_recordset(%3$L::jsonb -> 'selection') as x(marketplace_code text, rules text)$f$,
    s, p_by, p_doc::text);
  execute format($f$delete from %1$I.marketplace_brand_voice
    where (%2$L::text is null or (case when marketplace_code = '' then 'shared' else marketplace_code end) = %2$L)$f$, s, p_scope);
  execute format($f$insert into %1$I.marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style, updated_by)
    select marketplace_code, coalesce(brand, ''), coalesce(goal, ''), coalesce(shopper, '{}'), coalesce(rewards, '{}'),
           coalesce(emphasize, '{}'), coalesce(sound, '{}'), coalesce(rules, '{}'), coalesce(writing_style, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'voices') as x(marketplace_code text, brand text, goal text, shopper text[], rewards text[],
         emphasize text[], sound text[], rules text[], writing_style text)$f$, s, p_by, p_doc::text);
  execute format($f$delete from %1$I.taxonomy_preferences where (%2$L::text is null or %2$L = 'shared')$f$, s, p_scope);
  execute format($f$insert into %1$I.taxonomy_preferences (category, item_type, features, keywords, inherit, guidance, updated_by)
    select category, item_type, coalesce(features, '{}'::jsonb), coalesce(keywords, '{}'), coalesce(inherit, true), coalesce(guidance, ''), %2$L
    from jsonb_to_recordset(%3$L::jsonb -> 'preferences') as x(category text, item_type text, features jsonb, keywords text[], inherit boolean, guidance text)$f$,
    s, p_by, p_doc::text);
end
$$;

-- every scope there is: shared, the production marketplaces, and any marketplace with rows in the draft or the published tables
create or replace function fp_scopes()
returns text[]
language sql
stable
as $$
  select array_agg(distinct s order by s) from (
    select coalesce(marketplace_code, 'shared') s from public.field_prompt_rules
    union all select coalesce(marketplace_code, 'shared') from fp_draft.field_prompt_rules
    union all select case when marketplace_code = '' then 'shared' else marketplace_code end from public.marketplace_selection_rules
    union all select case when marketplace_code = '' then 'shared' else marketplace_code end from fp_draft.marketplace_selection_rules
    union all select case when marketplace_code = '' then 'shared' else marketplace_code end from public.marketplace_brand_voice
    union all select case when marketplace_code = '' then 'shared' else marketplace_code end from fp_draft.marketplace_brand_voice
    union all select unnest(array['shared', 'WFAIR', 'AMZLEX', 'HD', 'OVSTK', 'WMDV', 'website-wholesale'])
  ) x
$$;

-- baseline: each scope's published rules as they are now are its version 1
insert into field_prompt_scope_versions (scope, version, kind, note, doc, published_by)
select sc, 1, 'baseline', 'Baseline: the rules before per-marketplace versions existed', field_prompts_doc('live', sc), 'system'
from unnest(fp_scopes()) sc
where not exists (select 1 from field_prompt_scope_versions v where v.scope = sc);

-- how many elements of the draft differ from the published ones (changed or new, plus the ones that are gone)
create or replace function fp_diff_count(p_d jsonb, p_l jsonb, p_keys text[])
returns int
language sql
immutable
as $$
  select ((select count(*) from jsonb_array_elements(p_d) de
           where not exists (select 1 from jsonb_array_elements(p_l) le where le = de))
        + (select count(*) from jsonb_array_elements(p_l) le
           where not exists (select 1 from jsonb_array_elements(p_d) de
                             where (select bool_and(de -> k = le -> k) from unnest(p_keys) k))))::int
$$;

-- per scope: version, who published it, how much of the draft is not published, and the production switch (draft vs published)
create or replace function field_prompts_status()
returns jsonb
language plpgsql
stable
as $$
declare s text; d jsonb; l jsonb; out jsonb := '{}'::jsonb; n_r int; n_s int; n_v int; n_p int; sw_d boolean; sw_l boolean;
begin
  foreach s in array fp_scopes() loop
    d := field_prompts_doc('draft', s);
    l := field_prompts_doc('live', s);
    n_r := fp_diff_count(d -> 'rules', l -> 'rules', array['marketplace_code', 'category', 'item_type', 'field']);
    n_s := fp_diff_count(d -> 'selection', l -> 'selection', array['marketplace_code']);
    n_v := fp_diff_count(d -> 'voices', l -> 'voices', array['marketplace_code']);
    n_p := fp_diff_count(d -> 'preferences', l -> 'preferences', array['category', 'item_type']);
    sw_d := null; sw_l := null;
    if s <> 'shared' then
      select (e -> 'settings' ->> 'use_field_prompts')::boolean into sw_d from jsonb_array_elements(d -> 'rules') e
        where e ->> 'field' = '*' and e -> 'category' = 'null'::jsonb and e -> 'item_type' = 'null'::jsonb limit 1;
      select (e -> 'settings' ->> 'use_field_prompts')::boolean into sw_l from jsonb_array_elements(l -> 'rules') e
        where e ->> 'field' = '*' and e -> 'category' = 'null'::jsonb and e -> 'item_type' = 'null'::jsonb limit 1;
    end if;
    out := out || jsonb_build_object(s, jsonb_build_object(
      'version',      coalesce((select max(version) from field_prompt_scope_versions where scope = s), 0),
      'published_at', (select published_at from field_prompt_scope_versions where scope = s order by version desc limit 1),
      'published_by', (select published_by from field_prompt_scope_versions where scope = s order by version desc limit 1),
      'pending', jsonb_build_object('rules', n_r, 'selection', n_s, 'voices', n_v, 'preferences', n_p, 'total', n_r + n_s + n_v + n_p),
      'switch', jsonb_build_object('draft', coalesce(sw_d, false), 'live', coalesce(sw_l, false))));
  end loop;
  return jsonb_build_object('scopes', out);
end
$$;

-- publish the draft of the chosen scopes; scopes without a difference are skipped
create or replace function field_prompts_publish(p_scopes text[], p_by text, p_note text default null)
returns jsonb
language plpgsql
as $$
declare s text; d jsonb; v int; done jsonb := '{}'::jsonb;
begin
  lock table field_prompt_scope_versions in exclusive mode;
  if p_scopes is null or coalesce(array_length(p_scopes, 1), 0) = 0 then raise exception 'Pick what to publish'; end if;
  foreach s in array p_scopes loop
    d := field_prompts_doc('draft', s);
    if d = field_prompts_doc('live', s) then continue; end if;
    perform field_prompts_apply_doc(d, 'live', p_by, s);
    insert into field_prompt_scope_versions (scope, version, kind, note, doc, published_by)
    values (s, (select coalesce(max(version), 0) + 1 from field_prompt_scope_versions where scope = s), 'publish',
            nullif(btrim(coalesce(p_note, '')), ''), d, p_by)
    returning version into v;
    done := done || jsonb_build_object(s, v);
  end loop;
  if done = '{}'::jsonb then raise exception 'Nothing to publish: the draft is the same as the published rules'; end if;
  return done;
end
$$;

-- put one scope back to one of its earlier versions (published rules AND draft); recorded as a new version
create or replace function field_prompts_rollback(p_scope text, p_version int, p_by text)
returns jsonb
language plpgsql
as $$
declare d jsonb; v int;
begin
  lock table field_prompt_scope_versions in exclusive mode;
  select doc into d from field_prompt_scope_versions where scope = p_scope and version = p_version;
  if d is null then raise exception 'There is no version % of %', p_version, p_scope; end if;
  perform field_prompts_apply_doc(d, 'live', p_by, p_scope);
  perform field_prompts_apply_doc(d, 'draft', p_by, p_scope);
  insert into field_prompt_scope_versions (scope, version, kind, note, doc, published_by)
  values (p_scope, (select max(version) + 1 from field_prompt_scope_versions where scope = p_scope), 'rollback', 'Rollback to v' || p_version, d, p_by)
  returning version into v;
  return jsonb_build_object('scope', p_scope, 'version', v, 'restored', p_version);
end
$$;

-- throw the draft of the chosen scope away: back to what is published (null = everything)
create or replace function field_prompts_discard_draft(p_scope text, p_by text)
returns void
language sql
as $$ select field_prompts_apply_doc(field_prompts_doc('live', p_scope), 'draft', p_by, p_scope) $$;

-- versions by scope, for listing-api to record on each result
create or replace function field_rules_versions()
returns jsonb
language sql
stable
as $$ select coalesce(jsonb_object_agg(scope, v), '{}'::jsonb) from (select scope, max(version) v from field_prompt_scope_versions group by scope) x $$;

-- the old single number (listing-api before this change calls it)
create or replace function field_rules_version()
returns int
language sql
stable
as $$ select coalesce(max(version), 0) from field_prompt_scope_versions $$;

-- ---------- test: the draft plus unsaved edits (never stored), or the published rules ----------
create or replace function field_test_context_run(p_marketplace_code text, p_model_number text, p_changes jsonb default null, p_source text default 'draft')
returns jsonb
language plpgsql
as $$
declare ctx jsonb;
begin
  if p_source = 'live' then
    return public.field_test_context(p_marketplace_code, p_model_number);
  end if;
  begin
    if p_changes is not null and p_changes <> '{}'::jsonb then
      perform field_prompts_save(p_changes, 'test');           -- writes the draft tables ...
    end if;
    ctx := fp_draft.field_test_context(p_marketplace_code, p_model_number);
    raise exception using errcode = 'FP999', message = 'fp_test_undo';   -- ... and this takes the temporary edits back
  exception when sqlstate 'FP999' then
    null;
  end;
  return ctx;
end
$$;

revoke all on table field_prompt_scope_versions from public, anon, authenticated;
grant all on table field_prompt_scope_versions to service_role;
revoke all on function field_prompts_doc(text, text), field_prompts_apply_doc(jsonb, text, text, text), fp_scopes(), fp_diff_count(jsonb, jsonb, text[]),
  field_prompts_status(), field_prompts_publish(text[], text, text), field_prompts_rollback(text, int, text), field_prompts_discard_draft(text, text),
  field_rules_versions(), field_rules_version(), field_test_context_run(text, text, jsonb, text) from public, anon, authenticated;
grant execute on function field_prompts_doc(text, text), field_prompts_apply_doc(jsonb, text, text, text), fp_scopes(), fp_diff_count(jsonb, jsonb, text[]),
  field_prompts_status(), field_prompts_publish(text[], text, text), field_prompts_rollback(text, int, text), field_prompts_discard_draft(text, text),
  field_rules_versions(), field_rules_version(), field_test_context_run(text, text, jsonb, text) to service_role;
notify pgrst, 'reload schema';
