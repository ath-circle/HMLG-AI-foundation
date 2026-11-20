-- =============================================================
-- 143_field_prompts_save.sql · One transaction for every save of the Field Prompt Manager page
--
-- The page (web/field-prompts/) talks only to the Edge Function field-prompts, which checks the caller's
-- role (admin writes, editor reads) and then calls this with the service key. One call = one save:
--   p_changes = {
--     "rules":       [{"marketplace_code", "category", "item_type", "field", "settings"}]   settings {} = delete the cell
--     "selection":   [{"marketplace_code", "rules"}]
--     "voices":      [{"marketplace_code", "brand", "goal", "shopper", "rewards", "emphasize", "sound", "rules", "writing_style"}]
--     "preferences": [{"category", "item_type", "features", "keywords", "inherit", "guidance", "delete"?}]
--   }
-- Every row it writes gets updated_by = p_by. Returns how many rows of each kind changed.
-- =============================================================

create or replace function field_prompts_save(p_changes jsonb, p_by text)
returns jsonb
language plpgsql
as $$
declare
  n_rules int := 0; n_deleted int := 0; n_sel int := 0; n_voice int := 0; n_pref int := 0; c int;
  r jsonb;
begin
  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'rules', '[]'::jsonb)) loop
    if jsonb_typeof(r -> 'settings') <> 'object' then
      raise exception 'rules: settings must be an object';
    end if;
    if r ->> 'item_type' is not null and r ->> 'category' is null then
      raise exception 'rules: an item type needs a category';
    end if;
    if r -> 'settings' = '{}'::jsonb then
      delete from field_prompt_rules
       where coalesce(marketplace_code, '') = coalesce(r ->> 'marketplace_code', '')
         and coalesce(category, '') = coalesce(r ->> 'category', '')
         and coalesce(item_type, '') = coalesce(r ->> 'item_type', '')
         and field = r ->> 'field';
      get diagnostics c = row_count; n_deleted := n_deleted + c;
    else
      insert into field_prompt_rules (marketplace_code, category, item_type, field, settings, updated_by)
      values (r ->> 'marketplace_code', r ->> 'category', r ->> 'item_type', r ->> 'field', r -> 'settings', p_by)
      on conflict ((coalesce(marketplace_code, '')), (coalesce(category, '')), (coalesce(item_type, '')), field)
      do update set settings = excluded.settings, updated_at = now(), updated_by = excluded.updated_by;
      n_rules := n_rules + 1;
    end if;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'selection', '[]'::jsonb)) loop
    insert into marketplace_selection_rules (marketplace_code, rules, updated_by)
    values (coalesce(r ->> 'marketplace_code', ''), coalesce(r ->> 'rules', ''), p_by)
    on conflict (marketplace_code) do update set rules = excluded.rules, updated_at = now(), updated_by = excluded.updated_by;
    n_sel := n_sel + 1;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'voices', '[]'::jsonb)) loop
    insert into marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, writing_style, updated_by)
    select coalesce(r ->> 'marketplace_code', ''), coalesce(x.brand, ''), coalesce(x.goal, ''),
           coalesce(x.shopper, '{}'), coalesce(x.rewards, '{}'), coalesce(x.emphasize, '{}'), coalesce(x.sound, '{}'),
           coalesce(x.rules, '{}'), coalesce(x.writing_style, ''), p_by
    from jsonb_to_record(r) as x(brand text, goal text, shopper text[], rewards text[], emphasize text[], sound text[],
                                 rules text[], writing_style text)
    on conflict (marketplace_code) do update set
      brand = excluded.brand, goal = excluded.goal, shopper = excluded.shopper, rewards = excluded.rewards,
      emphasize = excluded.emphasize, sound = excluded.sound, rules = excluded.rules,
      writing_style = excluded.writing_style, updated_at = now(), updated_by = excluded.updated_by;
    n_voice := n_voice + 1;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_changes -> 'preferences', '[]'::jsonb)) loop
    if coalesce((r ->> 'delete')::boolean, false) then
      delete from taxonomy_preferences
       where coalesce(category, '') = coalesce(r ->> 'category', '') and coalesce(item_type, '') = coalesce(r ->> 'item_type', '');
    else
      insert into taxonomy_preferences (category, item_type, features, keywords, inherit, guidance, updated_by)
      select r ->> 'category', r ->> 'item_type', coalesce(r -> 'features', '{}'::jsonb),
             coalesce(x.keywords, '{}'), coalesce((r ->> 'inherit')::boolean, true), coalesce(r ->> 'guidance', ''), p_by
      from jsonb_to_record(r) as x(keywords text[])
      on conflict ((coalesce(category, '')), (coalesce(item_type, ''))) do update set
        features = excluded.features, keywords = excluded.keywords, inherit = excluded.inherit,
        guidance = excluded.guidance, updated_at = now(), updated_by = excluded.updated_by;
    end if;
    n_pref := n_pref + 1;
  end loop;

  return jsonb_build_object('rules', n_rules, 'rules_deleted', n_deleted, 'selection', n_sel, 'voices', n_voice, 'preferences', n_pref);
end
$$;

revoke all on function field_prompts_save(jsonb, text) from public, anon, authenticated;
grant execute on function field_prompts_save(jsonb, text) to service_role;
