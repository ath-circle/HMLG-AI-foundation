-- =============================================================
-- 110_collection_stage.sql · Call 0: collection name + collection copy (Wholesale)
--
-- A website-wholesale batch now starts with a collection stage, before any
-- model goes through Call 1 / Call 2:
--
--   1. The batch's models are grouped by their catalog collection_name
--      (product_info_master). A model whose collection_name is empty is a group
--      of its own.
--   2. Each group is sent to the AI once. It returns the collection's name
--      (only used when the catalog has none) and its Collection Marketing Copy.
--   3. The results are kept per batch in batch_collections. They are NOT written
--      to collection_copy or to products: that table is the record of copy that
--      was imported after a person checked it. A generated copy only reaches the
--      product database when its file comes back through Content Import.
--   4. Export Generated Content reads batch_collections to fill New Arrival
--      columns H (collection name) and I (collection copy), next to J / K.
--
-- The stage never blocks the models: if it fails the batch still generates J / K.
-- Nothing in this file touches an existing table, view or function except
-- replacing ci_export_generated() (sql/109) with a version that knows about the
-- collection groups.
-- =============================================================

-- ---------- 1) the shared prompt (one row, edited in place by an admin) ----------
create table if not exists collection_stage_prompt (
  id             int primary key default 1,
  system_prompt  text not null,
  user_template  text not null,
  updated_by     text,
  updated_at     timestamptz not null default now(),
  constraint ck_csp_single_row check (id = 1)
);

insert into collection_stage_prompt (id, system_prompt, user_template) values (1,
$sys$# ROLE

You write the internal "Collection Marketing Copy" for a furniture New Arrival sheet (Homelegance / Fremont & Park wholesale catalog). One call covers one collection. Wholesale buyers read it, and retailers reuse it as a factual source, so accuracy matters more than flourish.

# INPUT

- The catalog collection name (may be empty).
- The products of this collection that are in the current batch: model number, description (the product type, or a set's piece list such as "5pc Set (QB+NS+DR+MR+CH)"), item type, original features, the existing product description, and fabric color / type when known.
- A line that starts "5pc Set", "4pc Set", "2pc Power Set" and similar is a set of pieces already listed in the same collection. It is not an extra piece. Use it only to learn which pieces exist.

# SOURCES AND ACCURACY

Use only the supplied product information. Do not use outside knowledge about the brand or the collection.

- Say a feature only for the pieces that have it ("the nightstand adds USB-A and USB-C ports"). A feature listed on one piece is not a feature of the whole collection.
- Colors and finishes: only those named in the supplied text. If the data shows alternate finishes ("available in black or white"), say so once.
- Do not state any of these unless the supplied text says it explicitly: scratch / stain / heat / fade / water resistance, quiet or silent operation, soft-close, full-extension glides, solid wood (veneer and "wood and engineered wood" must be said as they are), genuine leather (faux leather is faux leather), handcrafted, washable, fast charging, dimmable or color-changing lights, casters, pet- or kid-friendly, any number that is not in the data.
- Do not turn a feature into a benefit it does not have (a push-back recliner is not "space-saving"; a wall-hugger needs the clearance number to be quoted).
- If two products contradict each other on a fact, leave that fact out.
- Leave out assembly, box spring or foundation requirements, prices and dimensions.

# COLLECTION COPY

- One paragraph, 70 to 100 words.
- Order: what the collection is and its style, then key materials and finish (including alternate finishes), then the pieces it includes with each piece's standout features, then the setting in one short clause.
- Name the pieces the collection contains in this batch (bed, nightstand, dresser, mirror, chest, sofa, love seat, chair, table...). Do not list model numbers.
- A collection with one product (for example one chair) still gets a paragraph. Write about the product's range: finishes or upholstery options and construction.
- Open with the collection and what it brings to the room. Do not open with "Elevate", "Transform", "Discover", "Introducing" or similar mood verbs, and do not end on a slogan.
- State facts directly. Never refer to the data itself ("the descriptions list", "the features say", "according to"). For another finish write "also available in ...".
- Do not name bed sizes (Queen, King, California king); say "bed".
- End on the last piece or feature. Do not close with a sentence about the look, the feel or "a practical choice", and do not repeat the style a second time.
- US English. Plain retail voice. No exclamation marks. No serial comma ("clothes, linens and accessories"). Inches as 2.5", weight as 300 lb.
- Use the word "collection" at most twice, and never write "Fremont & Park" or "Homelegance".

# COLLECTION NAME

- If a catalog collection name is given, return it exactly as given in collection_name.
- If it is empty, give the group a name: one or two words, Title Case, evocative but plain (a place, a person's first name or a short word), with no model codes and not the word "Collection". It must not be the name of a real brand. Use it in the copy when natural.

# OUTPUT

Return JSON only: collection_name and collection_copy.
$sys$,
$usr$Catalog collection name: {catalog_collection_name}

Products of this collection in the current batch:
{products}
$usr$)
on conflict (id) do nothing;

drop trigger if exists trg_csp_updated on collection_stage_prompt;
create trigger trg_csp_updated before update on collection_stage_prompt
  for each row execute function set_updated_at();

alter table collection_stage_prompt enable row level security;
revoke all on collection_stage_prompt from public, anon, authenticated;
grant all on collection_stage_prompt to service_role;

-- ---------- 2) one row per collection group of a batch ----------
create table if not exists batch_collections (
  id                  uuid primary key default gen_random_uuid(),
  batch_id            uuid not null references batches(id) on delete cascade,
  position            int  not null,           -- order of the group in the pasted list
  group_key           text not null,           -- lower(collection_name), or '#' || model for a model with none
  catalog_name        text,                    -- product_info_master.collection_name; null for a one-model group with none
  members             text[] not null,         -- model numbers, in the order they were entered
  status              text not null default 'PENDING'
                        constraint ck_bc_status check (status in ('PENDING', 'GENERATED', 'FAILED')),
  attempts            int  not null default 0,
  generated_name      text,
  collection_copy     text,
  error               text,                    -- why the last attempt was rejected
  raw_response        text,
  parsed_response     jsonb,
  sent_system_prompt  text,
  sent_user_message   text,
  model_config        jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint uk_bc_batch_group unique (batch_id, group_key)
);

create index if not exists ix_bc_batch on batch_collections (batch_id, position);

drop trigger if exists trg_bc_updated on batch_collections;
create trigger trg_bc_updated before update on batch_collections
  for each row execute function set_updated_at();

alter table batch_collections enable row level security;
revoke all on batch_collections from public, anon, authenticated;
grant all on batch_collections to service_role;

-- ---------- 3) grouping (safe to call every round) ----------
create or replace function wf2_prepare_collections(p_batch_id uuid)
returns int
language plpgsql as $$
declare n int;
begin
  if not exists (
    select 1 from batches b join marketplaces m on m.id = b.marketplace_id
    where b.id = p_batch_id and m.marketplace_code = 'website-wholesale'
  ) then
    return 0;
  end if;

  insert into batch_collections (batch_id, position, group_key, catalog_name, members)
  select p_batch_id,
         row_number() over (order by g.first_pos nulls last, g.group_key),
         g.group_key, g.catalog_name, g.members
  from (
    select case when nullif(btrim(p.collection_name), '') is null then '#' || bi.model_number
                else lower(btrim(p.collection_name)) end                     as group_key,
           max(nullif(btrim(p.collection_name), ''))                          as catalog_name,
           array_agg(bi.model_number order by bi.input_position nulls last, bi.model_number) as members,
           min(bi.input_position)                                              as first_pos
    from batch_items bi
    join product_info_master p on p.model_number = bi.model_number
    where bi.batch_id = p_batch_id
    group by 1
  ) g
  on conflict (batch_id, group_key) do nothing;

  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------- 4) the next group(s) to write, with their members' facts ----------
create or replace function wf2_next_collections(p_batch_id uuid, p_limit int default 1)
returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(z.x order by z.pos), '[]'::jsonb)
  from (
    select c.position as pos,
           jsonb_build_object(
             'id', c.id,
             'catalog_name', c.catalog_name,
             'last_error', c.error,
             'members', (
               select coalesce(jsonb_agg(jsonb_build_object(
                        'model', t.m,
                        'description', p.description,
                        'item_type', p.internal_item_type,
                        'features', to_jsonb(p.features),
                        'long_description', left(p.long_description, 500),
                        'fabric_color', p.fabric_color,
                        'fabric_type', p.fabric_type) order by t.o), '[]'::jsonb)
               from unnest(c.members) with ordinality as t(m, o)
               join product_info_master p on p.model_number = t.m)
           ) as x
    from batch_collections c
    where c.batch_id = p_batch_id and c.status = 'PENDING' and c.attempts < 3
    order by c.position
    limit greatest(p_limit, 1)
  ) z;
$$;

-- ---------- 5) record one attempt ----------
create or replace function wf2_write_collection(
  p_id uuid, p_ok boolean, p_name text, p_copy text,
  p_raw text, p_parsed jsonb, p_sent_system text, p_sent_user text,
  p_model_config jsonb, p_error text
) returns void
language sql as $$
  update batch_collections set
    attempts           = attempts + 1,
    status             = case when p_ok then 'GENERATED' when attempts + 1 >= 3 then 'FAILED' else 'PENDING' end,
    generated_name     = case when p_ok then p_name else generated_name end,
    collection_copy    = case when p_ok then p_copy else collection_copy end,
    error              = case when p_ok then null else p_error end,
    raw_response       = p_raw,
    parsed_response    = p_parsed,
    sent_system_prompt = p_sent_system,
    sent_user_message  = p_sent_user,
    model_config       = p_model_config
  where id = p_id;
$$;

create or replace function wf2_collection_progress(p_batch_id uuid)
returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'total',     count(*),
    'generated', count(*) filter (where status = 'GENERATED'),
    'failed',    count(*) filter (where status = 'FAILED'),
    'pending',   count(*) filter (where status = 'PENDING')
  ) from batch_collections where batch_id = p_batch_id;
$$;

-- the Payload Viewer's list of groups (without the long sent prompts)
create or replace function wf2_batch_collections(p_batch_id uuid)
returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'position', c.position, 'catalog_name', c.catalog_name, 'members', to_jsonb(c.members),
           'status', c.status, 'attempts', c.attempts, 'generated_name', c.generated_name,
           'collection_copy', c.collection_copy, 'error', c.error,
           'parsed_response', c.parsed_response, 'raw_response', c.raw_response,
           'sent_system_prompt', c.sent_system_prompt, 'sent_user_message', c.sent_user_message,
           'model_config', c.model_config) order by c.position), '[]'::jsonb)
  from batch_collections c where c.batch_id = p_batch_id;
$$;

-- ---------- 6) export: H / I from the collection groups ----------
-- Replaces the version in sql/109. Same output, plus: when the batch has collection
-- groups, each product carries its group's copy, the sheet's blocks are the groups
-- (named with the catalog name, or the AI's name when the catalog has none), and a
-- group that did not get a copy is reported in `collections_missing`.
create or replace function ci_export_generated(p_batch_id uuid)
returns jsonb
language plpgsql stable as $$
declare
  b          batches%rowtype;
  models     text[];
  base       jsonb;
  gen        jsonb;
  skipped    jsonb;
  has_groups boolean;
  missing    jsonb := '[]'::jsonb;
begin
  select * into b from batches where id = p_batch_id;
  if not found then raise exception 'batch not found: %', p_batch_id; end if;
  if not exists (select 1 from marketplaces m where m.id = b.marketplace_id and m.marketplace_code = 'website-wholesale') then
    raise exception 'batch % is not a Wholesale batch', b.batch_code;
  end if;

  with src as (
    select i.model_number, i.input_position,
           coalesce(i.ai_responses -> 'last_parsed' ->> 'product_description',
                    i.ai_responses -> 'last_parsed' ->> 'romance_copy') as descr,
           i.ai_responses -> 'last_parsed' -> 'feature_bullets' as bullets
    from batch_items i
    where i.batch_id = p_batch_id
      and i.workflow2_status = 'GENERATED'
      and coalesce(i.ai_responses -> 'last_selection_parsed' ->> 'status', '') <> 'review_required'
  )
  select coalesce(array_agg(model_number order by input_position nulls last, model_number), '{}'),
         coalesce(jsonb_object_agg(model_number, jsonb_build_object(
           'descr', descr,
           'bullets', case jsonb_typeof(bullets)
                        when 'array'  then bullets
                        when 'string' then (select coalesce(jsonb_agg(to_jsonb(btrim(l))), '[]'::jsonb)
                                            from unnest(string_to_array(bullets #>> '{}', E'\n')) l where btrim(l) <> '')
                        else '[]'::jsonb end)), '{}'::jsonb)
    into models, gen
  from src;

  base := ci_export('NEW_ARRIVAL', models, null);
  has_groups := exists (select 1 from batch_collections where batch_id = p_batch_id);

  base := jsonb_set(base, '{products}', coalesce((
    select jsonb_agg(
             p || jsonb_build_object('product_copy', g -> 'descr', 'selling_features', g -> 'bullets')
               || case when has_groups
                       then jsonb_build_object('collection_copy', (
                              select to_jsonb(c.collection_copy) from batch_collections c
                              where c.batch_id = p_batch_id and c.status = 'GENERATED'
                                and (p ->> 'model') = any (c.members)
                              limit 1))
                       else '{}'::jsonb end
             order by o)
    from jsonb_array_elements(base -> 'products') with ordinality as t(p, o)
    cross join lateral (select gen -> (p ->> 'model') as g) x
  ), '[]'::jsonb));

  if has_groups then
    base := jsonb_set(base, '{blocks}', coalesce((
      select jsonb_agg(jsonb_build_object('name', coalesce(c.catalog_name, c.generated_name), 'models', u.ms) order by c.position)
      from batch_collections c
      cross join lateral (
        select to_jsonb(coalesce(array_agg(t.m order by t.o), '{}')) as ms
        from unnest(c.members) with ordinality as t(m, o) where t.m = any (models)
      ) u
      where c.batch_id = p_batch_id and jsonb_array_length(u.ms) > 0
    ), '[]'::jsonb));

    select coalesce(jsonb_agg(jsonb_build_object(
             'name', coalesce(c.catalog_name, c.generated_name), 'models', to_jsonb(c.members),
             'status', c.status, 'error', c.error) order by c.position), '[]'::jsonb)
      into missing
    from batch_collections c
    where c.batch_id = p_batch_id and c.status <> 'GENERATED'
      and exists (select 1 from unnest(c.members) m where m = any (models));
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'model', i.model_number,
           'status', case when i.ai_responses -> 'last_selection_parsed' ->> 'status' = 'review_required' then 'REVIEW_REQUIRED'
                          else i.workflow2_status end,
           'reason', i.ai_responses -> 'last_selection_parsed' -> 'review_flags' ->> 0
         ) order by i.input_position nulls last, i.model_number), '[]'::jsonb)
    into skipped
  from batch_items i
  where i.batch_id = p_batch_id
    and not (i.model_number = any (models));

  return base || jsonb_build_object('batch_code', b.batch_code, 'skipped', skipped, 'collections_missing', missing);
end;
$$;

-- ---------- grants ----------
revoke all on function wf2_prepare_collections(uuid)   from public, anon, authenticated;
revoke all on function wf2_next_collections(uuid, int) from public, anon, authenticated;
revoke all on function wf2_write_collection(uuid, boolean, text, text, text, jsonb, text, text, jsonb, text) from public, anon, authenticated;
revoke all on function wf2_collection_progress(uuid)   from public, anon, authenticated;
revoke all on function wf2_batch_collections(uuid)     from public, anon, authenticated;
revoke all on function ci_export_generated(uuid)       from public, anon, authenticated;
grant execute on function wf2_prepare_collections(uuid)   to service_role;
grant execute on function wf2_next_collections(uuid, int) to service_role;
grant execute on function wf2_write_collection(uuid, boolean, text, text, text, jsonb, text, text, jsonb, text) to service_role;
grant execute on function wf2_collection_progress(uuid)   to service_role;
grant execute on function wf2_batch_collections(uuid)     to service_role;
grant execute on function ci_export_generated(uuid)       to service_role;
