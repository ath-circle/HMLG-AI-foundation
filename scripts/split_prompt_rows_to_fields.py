"""Split the live one-call prompt rows (prompt_rows) into per-field rules (field_prompt_rules, sql/137).

    python scripts/split_prompt_rows_to_fields.py              dry run: writes the rules to a JSON file, touches nothing
    python scripts/split_prompt_rows_to_fields.py --write      upsert them into field_prompt_rules

Every rule is written with the switch OFF (use_field_prompts = false on the marketplace's ALL cell), so nothing
changes in generation until someone turns a marketplace on. Re-running overwrites the cells it writes (and only
those), so hand edits to a split cell are lost on a re-run — edit the prompt row, or stop re-running.

How one prompt row becomes cells:
  scopes          "ALL — ..." -> (marketplace, Default, Default); "Seating" -> category; "Seating | Sofas" -> item type
  plan            Call 1 as-is: system prompt + optimization preferences, user template, facts, attributes,
                  required_any_of, output schema, model, photo
  '*'             Call 2 sections that belong to no single field (ROLE, GENERAL WRITING STYLE, SET COPY RULES),
                  Call 2 model; the ALL cell also gets use_field_prompts = false
  a field         its own Call 2 section (# PRODUCT TITLE / # ITEM HIGHLIGHT / # PRODUCT DESCRIPTION /
                  # FEATURE BULLETS, or Wholesale's "# product_description — ..."), its validation rules, bullet count
  dropped         "# OUTPUT" (each field has its own schema now) and Overstock's "# PRODUCT DESCRIPTION HTML" (the
                  HTML is built in code from the 'assembly' template, copied from the Overstock-test1030 pilot)
Test rows (marketplace name containing "test") are skipped.
"""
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
                    "Walmart": "WMDV", "website-wholesale": "website-wholesale"}
PHOTO_ATTEMPTS = {"Always attach": 2, "First attempt only": 1, "Never attach": 0}
OVERSTOCK_PILOT = "Overstock-test1030"
ALL_FIELDS = ("product_name", "item_highlight", "product_description", "feature_bullets")
FIELD_NOTE = ("You are writing only the part of the listing described below. "
              "The other parts are written separately, from the same content plan.")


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


def section_target(heading):
    h = heading.strip().lower()
    if h.startswith("output") or h.startswith("product description html"):
        return None                                   # dropped
    if h.startswith("product title"):
        return "product_name"
    if h.startswith("item highlight"):
        return "item_highlight"
    if h.startswith("product description") or h.startswith("product_description"):
        return "product_description"
    if h.startswith("feature bullets") or h.startswith("feature_bullets"):
        return "feature_bullets"
    return "*"


def split_sections(text):
    """{target: text} from the level-1 headings of a Call 2 system prompt."""
    out, dropped = {}, []
    parts = re.split(r"(?m)^(?=# )", text or "")
    for part in parts:
        if not part.strip():
            continue
        m = re.match(r"# (.+)", part)
        target = section_target(m.group(1)) if m else "*"
        if m and m.group(1).strip().lower().startswith("output"):
            # The JSON shape goes (each field has its own schema); any other rule in it stays as a shared rule.
            keep = [ln for ln in part.splitlines()[1:]
                    if ln.strip() and not ln.lstrip().startswith(("-", "Return ONLY", "Return only"))]
            dropped.append("OUTPUT (JSON format lines)")
            if keep:
                out["*"] = (out.get("*", "") + "\n\n# OUTPUT RULES\n\n" + "\n\n".join(x.strip() for x in keep)).strip()
            continue
        if target is None:
            dropped.append(m.group(1).strip())
            continue
        out[target] = (out.get(target, "") + "\n\n" + part.strip()).strip()
    return out, dropped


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
        f"select field, settings from field_prompt_rules where marketplace_code = '{OVERSTOCK_PILOT}' "
        "and category is null and item_type is null")}

    cells, problems, report = {}, [], []
    for r in rows:
        mp = r["marketplace"]
        if "test" in mp.lower():
            continue
        code = MARKETPLACE_CODE.get(mp)
        if not code:
            problems.append(f"row {r['prompt_code']} {r['name']}: unknown marketplace {mp!r}")
            continue
        sections, dropped = split_sections(r["call2_system_prompt"])
        valid = as_json(r["call2_validation_rules"]) or {}
        overstock = code == "OVSTK"
        c1_schema = as_json(r["call1_output_schema"])

        plan = {
            "system_prompt": "\n\n".join(x.strip() for x in (r["call1_system_prompt"], r["call1_optimization_preferences"])
                                         if (x or "").strip()),
            "user_template": r["call1_user_template"] or "",
            "facts": r["call1_fact_for_ai"] or [],
            "attributes": r["call1_attributes_for_ai"] or [],
            "required_any_of": r["call1_required_any_of"] or [],
            "output_schema": c1_schema or {},
            "model": r["call1_model"] or "gpt-6.1-terra",
            "image_attempts": PHOTO_ATTEMPTS.get(r["call1_photo"] or "", 1),
        }
        star = {"system_prompt": "\n\n".join(x for x in (sections.get("*", ""), FIELD_NOTE) if x),
                "model": r["call2_model"] or "gpt-6-luna"}
        fields = {}
        for f in ALL_FIELDS:
            if f not in sections:
                continue
            s = {"system_prompt": sections[f]}
            if overstock:
                for k in ("validation", "items", "assembly", "lookups"):
                    if k in pilot.get(f, {}):
                        s[k] = pilot[f][k]
            elif isinstance(valid.get(f), dict):
                s["validation"] = valid[f]
            if f == "feature_bullets" and "items" not in s:
                n = (s.get("validation") or {}).get("exact_items")
                fb = ((c1_schema or {}).get("properties") or {}).get("feature_bullets") or {}
                if not n and fb.get("minItems") and fb.get("minItems") == fb.get("maxItems"):
                    n = fb["minItems"]
                if n:
                    s["items"] = n
            fields[f] = s

        for cat, it in scope_cells(r["scopes"]):
            # Every output field is named on every cell, on or off, so a Global default never adds a field
            # this marketplace does not have (Amazon's item highlight elsewhere, a title on Wholesale).
            per_field = {f: {**fields[f], "enabled": True} if f in fields else {"enabled": False} for f in ALL_FIELDS}
            for field, settings in [("plan", plan), ("*", star), *per_field.items()]:
                s = dict(settings)
                if field == "*" and cat is None:
                    s["use_field_prompts"] = False
                key = (code, cat, it, field)
                if key in cells:
                    problems.append(f"row {r['prompt_code']} {r['name']}: cell {key} already written by "
                                    f"{cells[key]['notes']}")
                    continue
                cells[key] = {"marketplace_code": code, "category": cat, "item_type": it, "field": field,
                              "settings": s, "notes": f"Split from {r['name']} ({r['prompt_code']})"}
        report.append(f"{r['prompt_code']:>3} {r['name']:<28} -> {code:<17} scopes={len(r['scopes'] or [])} "
                      f"fields={','.join(fields)} dropped={dropped}")

    # Amazon's item highlight needs the Global defaults the other three fields already have. Off by default,
    # so a marketplace that never names it (the Overstock-test1030 pilot) does not start writing one.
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

    sql(f"""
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
