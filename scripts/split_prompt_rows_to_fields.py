"""Split the live one-call prompt rows (prompt_rows) into per-field rules (field_prompt_rules, sql/137, 141, 142).

    python scripts/split_prompt_rows_to_fields.py              dry run: writes the rules to a JSON file, touches nothing
    python scripts/split_prompt_rows_to_fields.py --write      upsert them into field_prompt_rules

Every field gets its own Call 1 and Call 2 (mode 'plan', 2 calls). The shared parts are modules now, not copied
into the cells: selection rules and brand voice per marketplace, category preference per category (sql/142;
scripts/seed_prompt_modules.py filled them from these rows once). Production marketplaces are written with the
switch OFF (use_field_prompts = false on the ALL cell). The Overstock-test1030 pilot is rebuilt too, keeping its
switch, its borrowed modules and its photo setting. Re-running overwrites the cells it writes, so hand edits to a
split cell are lost on a re-run — edit the prompt row, or stop re-running.

How one prompt row becomes cells:
  scopes     "ALL — ..." -> (marketplace, Default, Default); "Seating" -> category; "Seating | Sofas" -> item type
  '*'        plan_system_prompt = Call 1 "SET / MULTI-PIECE PRODUCT" and system_prompt = Call 2 "SET COPY RULES"
             (set cells only, otherwise empty); Call 1 user template / facts / attributes / required / model /
             photo and the Call 2 model as defaults
  a field    plan_system_prompt = its Call 1 section(s), plan_output_schema = its part of Call 1's schema,
             system_prompt = its Call 2 section, validation, bullet count
               TITLE -> product_name   ITEM HIGHLIGHT -> item_highlight   FEATURE BULLETS -> feature_bullets
               DESCRIPTION, PRODUCT DIMENSIONS, CARE INSTRUCTION -> product_description
  attributes Wholesale only: 1 call from the facts, returns status / review_flags / attributes (plan_record, so the
             exports keep reading them where they did); its prompt = FILTER ATTRIBUTES + HOW THE TEAM HAS LABELLED
             PAST PRODUCTS (the selection rules are put in front by listing-api)
  dropped    Call 1 ROLE / GLOBAL SELECTION LOGIC / SOURCE & ACCURACY RULES (-> selection rules), Optimization
             Preferences (-> category preference), Call 2 ROLE (-> brand voice), GENERAL WRITING STYLE and OUTPUT
             (-> Wholesale brand voice), Overstock's "PRODUCT DESCRIPTION HTML" (built in code from 'assembly')
The old shared 'plan' cells of the marketplaces written here are deleted.
"""
import copy
import json
import os
import re
import sys
import urllib.error
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "scripts", "fixtures", "split_field_rules.json")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')

# prompt_rows.marketplace -> marketplaces.marketplace_code (same as _shared/marketplaces.ts)
MARKETPLACE_CODE = {"Wayfair": "WFAIR", "Amazon": "AMZLEX", "Home Depot": "HD", "Overstock": "OVSTK",
                    "Walmart": "WMDV", "website-wholesale": "website-wholesale",
                    "Overstock-test1030": "Overstock-test1030"}
PILOT = "Overstock-test1030"
PHOTO_ATTEMPTS = {"Always attach": 2, "First attempt only": 1, "Never attach": 0}
COPY_FIELDS = ("product_name", "item_highlight", "product_description", "feature_bullets")
# Call 1 schema keys -> the field whose plan holds them
SCHEMA_FIELD = {"title": "product_name", "item_highlight": "item_highlight", "description": "product_description",
                "product_dimensions": "product_description", "care_code": "product_description",
                "feature_bullets": "feature_bullets",
                "status": "attributes", "review_flags": "attributes", "attributes": "attributes"}


def sql(q):
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json",
                 "User-Agent": "curl/8"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=120).read())
    except urllib.error.HTTPError as e:
        sys.exit(f"SQL error: {e.read().decode()[:800]}")


def lit(obj):
    text = json.dumps(obj, ensure_ascii=False)
    assert "$sp$" not in text
    return "$sp$" + text + "$sp$::jsonb"


def as_json(v):
    if v is None or v == "":
        return None
    if isinstance(v, str):
        try:
            return json.loads(v)
        except json.JSONDecodeError:
            return None
    return v


def sections(text):
    """[(heading or None, full section text)] from the level-1 headings."""
    out = []
    for part in re.split(r"(?m)^(?=# )", text or ""):
        if part.strip():
            m = re.match(r"# (.+)", part)
            out.append((m.group(1).strip() if m else None, part.strip()))
    return out


def call1_target(h):
    h = (h or "").lower()
    # The marketplace's selection rules (sql/142) replace these
    if h.startswith(("role", "global selection", "source & accuracy")): return None
    if h.startswith("title"): return "product_name"
    if h.startswith("item highlight"): return "item_highlight"
    if h.startswith(("description", "product dimensions", "care instruction")): return "product_description"
    if h.startswith("feature bullets"): return "feature_bullets"
    if h.startswith(("filter attributes", "how the team has labelled")): return "attributes"
    return "*"


def call2_target(h):
    h = (h or "").lower()
    # The brand voice replaces ROLE; Wholesale's writing style and output rule are in its brand voice now;
    # Overstock's HTML is built from 'assembly'.
    if h.startswith(("role", "general writing style", "output", "product description html")): return None
    if h.startswith("product title"): return "product_name"
    if h.startswith("item highlight"): return "item_highlight"
    if h.startswith(("product description", "product_description")): return "product_description"
    if h.startswith(("feature bullets", "feature_bullets")): return "feature_bullets"
    return "*"


def group(text, target):
    out, dropped = {}, []
    for h, body in sections(text):
        t = target(h)
        if t is None:
            dropped.append(h)
            continue
        out[t] = (out.get(t, "") + "\n\n" + body).strip()
    return out, dropped


def sub_schema(schema, field):
    props = {k: v for k, v in (schema.get("properties") or {}).items() if SCHEMA_FIELD.get(k) == field}
    if not props:
        return None
    return {"type": "object", "properties": props,
            "required": [k for k in (schema.get("required") or list(props)) if k in props],
            "additionalProperties": False}


def scope_cells(scopes):
    for s in scopes or []:
        if s.upper().startswith("ALL"):
            yield None, None
        elif "|" in s:
            c, i = [x.strip() for x in s.split("|", 1)]
            yield c, i
        else:
            yield s.strip(), None


def main():
    write = "--write" in sys.argv
    rows = sql("select * from prompt_rows order by prompt_code::int")
    pilot = {r["field"]: r["settings"] for r in sql(
        f"select field, settings from field_prompt_rules where marketplace_code = '{PILOT}' "
        "and category is null and item_type is null")}
    pilot_assembly = (pilot.get("product_description") or {}).get("assembly")
    if pilot_assembly:
        pilot_assembly = pilot_assembly.replace("plan.title.marketplace_collection_name", "facts.marketplace_collection_name")

    cells, problems, report = {}, [], []
    for r in rows:
        mp = r["marketplace"]
        if "test" in mp.lower() and mp != PILOT:
            continue
        code = MARKETPLACE_CODE.get(mp)
        if not code:
            problems.append(f"row {r['prompt_code']} {r['name']}: unknown marketplace {mp!r}")
            continue
        overstock = code in ("OVSTK", PILOT)
        c1, dropped1 = group(r["call1_system_prompt"], call1_target)
        c2, dropped = group(r["call2_system_prompt"], call2_target)
        dropped = dropped1 + dropped
        c1_schema = as_json(r["call1_output_schema"]) or {}
        valid = as_json(r["call2_validation_rules"]) or {}
        photo = PHOTO_ATTEMPTS.get(r["call1_photo"] or "", 1)
        # The old Optimization Preferences (REFERENCE) are not carried over: the category preference replaces them
        # (Wholesale's category priorities were moved there by scripts/seed_prompt_modules.py).

        star = {
            "mode": "plan",
            "system_prompt": c2.get("*", ""),          # set copy rules on set cells, otherwise empty
            "model": r["call2_model"] or "gpt-6-luna",
            "plan_system_prompt": c1.get("*", ""),     # set rules on set cells, otherwise empty
            "plan_user_template": r["call1_user_template"] or "",
            "plan_facts": r["call1_fact_for_ai"] or [],
            "plan_attributes": r["call1_attributes_for_ai"] or [],
            "plan_required_any_of": r["call1_required_any_of"] or [],
            "plan_model": r["call1_model"] or "gpt-6.1-terra",
            "plan_image_attempts": photo,
        }
        fields = {}
        for f in COPY_FIELDS:
            if f not in c2:
                continue
            s = {"enabled": True, "mode": "plan", "system_prompt": c2[f],
                 "plan_system_prompt": c1.get(f, ""), "plan_output_schema": sub_schema(c1_schema, f) or {}}
            if not s["plan_system_prompt"]:
                problems.append(f"row {r['prompt_code']} {r['name']}: no Call 1 section for {f}")
            if overstock:
                for k in ("validation", "items", "lookups"):
                    if k in pilot.get(f, {}):
                        s[k] = pilot[f][k]
                if f == "product_description" and pilot_assembly:
                    s["assembly"] = pilot_assembly
            elif isinstance(valid.get(f), dict):
                s["validation"] = valid[f]
            if f == "feature_bullets" and "items" not in s:
                n = (s.get("validation") or {}).get("exact_items")
                fb = (c1_schema.get("properties") or {}).get("feature_bullets") or {}
                if not n and fb.get("minItems") and fb.get("minItems") == fb.get("maxItems"):
                    n = fb["minItems"]
                if n:
                    s["items"] = n
            fields[f] = s
        attr_schema = sub_schema(c1_schema, "attributes")
        if attr_schema:
            fields["attributes"] = {
                "enabled": True, "mode": "direct", "use_shared_rules": False, "taxonomy_preference": False,
                "plan_record": True, "output": "object", "output_schema": attr_schema,
                "label": "attributes and review flags",
                "system_prompt": "\n\n".join(x for x in (c1.get("attributes", ""),
                    "Return only the fields in the output schema: the review status and flags"
                    + (" and the filter attributes." if "attributes" in attr_schema["properties"] else ".")) if x),
                "user_template": r["call1_user_template"] or "",
                "facts": r["call1_fact_for_ai"] or [], "attributes": r["call1_attributes_for_ai"] or [],
                "required_any_of": r["call1_required_any_of"] or [],
                "model": r["call1_model"] or "gpt-6.1-terra", "image_attempts": photo,
            }

        names = list(COPY_FIELDS) + (["attributes"] if attr_schema else [])
        for cat, it in scope_cells(r["scopes"]):
            # Every field is named on every cell, on or off, so a Global default never adds a field this
            # marketplace does not have (Amazon's item highlight elsewhere, a title on Wholesale).
            per_field = {f: fields.get(f, {"enabled": False}) for f in names}
            for field, settings in [("*", star), *per_field.items()]:
                s = copy.deepcopy(settings)
                if field == "*" and cat is None:
                    s["use_field_prompts"] = code == PILOT
                    if code == PILOT:   # keep the pilot's borrowed modules (Overstock's) and its photo setting
                        for k in ("brand_voice", "selection_rules", "plan_image_attempts"):
                            if k in pilot.get("*", {}):
                                s[k] = pilot["*"][k]
                        s.setdefault("selection_rules", s.get("brand_voice", "OVSTK"))
                key = (code, cat, it, field)
                if key in cells:
                    problems.append(f"row {r['prompt_code']} {r['name']}: cell {key} already written by {cells[key]['notes']}")
                    continue
                cells[key] = {"marketplace_code": code, "category": cat, "item_type": it, "field": field,
                              "settings": s, "notes": f"Split from {r['name']} ({r['prompt_code']})"}
        report.append(f"{r['prompt_code']:>3} {r['name']:<28} -> {code:<18} scopes={len(r['scopes'] or [])} "
                      f"fields={','.join(f for f in names if f in fields)} dropped={dropped}")

    cells[(None, None, None, "item_highlight")] = {
        "marketplace_code": None, "category": None, "item_type": None, "field": "item_highlight",
        "settings": {"label": "item highlight", "output": "text", "plan_keys": ["item_highlight"], "enabled": False},
        "notes": "Global defaults for item_highlight (split script)"}

    print("\n".join(report))
    print(f"\n{len(cells)} cells")
    for p in problems:
        print("PROBLEM:", p)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(list(cells.values()), open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"written to {os.path.relpath(OUT, ROOT)}")
    if problems:
        sys.exit("Fix the problems above first; nothing was written to the database.")
    if not write:
        print("dry run: nothing written to the database (add --write)")
        return

    codes = sorted({c[0] for c in cells if c[0]})
    sql(f"""
      delete from field_prompt_rules where field = 'plan' and marketplace_code in ({",".join(repr(c) for c in codes)});
      insert into field_prompt_rules (marketplace_code, category, item_type, field, settings, notes, updated_by)
      select marketplace_code, category, item_type, field, settings, notes, 'split_prompt_rows_to_fields'
      from jsonb_to_recordset({lit(list(cells.values()))})
           as x(marketplace_code text, category text, item_type text, field text, settings jsonb, notes text)
      on conflict ((coalesce(marketplace_code, '')), (coalesce(category, '')), (coalesce(item_type, '')), field)
      do update set settings = excluded.settings, notes = excluded.notes,
                    updated_at = now(), updated_by = excluded.updated_by
    """)
    print(sql("select coalesce(marketplace_code, 'Global') m, count(*) n from field_prompt_rules group by 1 order by 1"))


if __name__ == "__main__":
    main()
