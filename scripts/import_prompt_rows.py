"""Copy Airtable's Prompt Manager (and its three reference tables) into Supabase's prompt_rows /
prompt_ref_* tables (sql/121). Safe to repeat: rows are matched by Prompt Code and overwritten.

  python scripts/import_prompt_rows.py            copy
  python scripts/import_prompt_rows.py --dry-run  only say what would be written

Airtable stays the editing surface in phase 1, so run this before publishing from Supabase
(sync-prompts with {"source": "supabase"}) to bring the copy up to date. A row's `publish` flag is kept
as it is in Supabase: the tick in Airtable is not copied, so importing never publishes anything.
"""
import json
import os
import re
import sys
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')
BASE = "appMOLYk1wSEpox1n"
T_PROMPTS, T_TAXONOMY, T_FACT, T_ATTR = "tbl4mFSMBApAyUI5x", "tblGVQDlNrOY72evt", "tblDgRj7l4FfFh31G", "tblA5TS4WcnDQZsi1"


def at_all(table):
    out, offset = [], None
    while True:
        url = f"https://api.airtable.com/v0/{BASE}/{table}" + (f"?offset={offset}" if offset else "")
        d = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"Authorization": "Bearer " + env["AIRTABLE_PAT"]})).read())
        out += d["records"]
        offset = d.get("offset")
        if not offset:
            return out


def sql(q):
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json", "User-Agent": "curl/8"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())


def jsonb_literal(obj):
    text = json.dumps(obj, ensure_ascii=False)
    assert "$imp$" not in text
    return "$imp$" + text + "$imp$::jsonb"


tax = at_all(T_TAXONOMY)
fact = {r["id"]: str(r["fields"].get("Field Name", "")).strip() for r in at_all(T_FACT)}
attr = {r["id"]: str(r["fields"].get("Field Name", "")).strip() for r in at_all(T_ATTR)}
scope_name = {}
tax_rows = []
for r in tax:
    f = r["fields"]
    name = str(f.get("Scope", "")).strip()
    if not name:
        continue
    scope_name[r["id"]] = name
    tax_rows.append({"scope": name, "level": str(f.get("Level", "") or ""), "category": str(f.get("Category", "") or "") or None,
                     "item_type": str(f.get("Item Type", "") or "") or None})
dupes = {n for n in scope_name.values() if list(scope_name.values()).count(n) > 1}
if dupes:
    sys.exit("duplicate Scope names in Airtable's Taxonomy: " + ", ".join(sorted(dupes)))

names = lambda ids, m: [m[i] for i in ids or [] if m.get(i)]
rows = []
for r in at_all(T_PROMPTS):
    f = r["fields"]
    code = str(f.get("Prompt Code", "")).strip()
    if not code:
        continue
    rows.append({
        "prompt_code": code, "name": f.get("Prompt Name", "") or "", "marketplace": f.get("Marketplace", "") or "Wayfair",
        "scopes": names(f.get("Scope"), scope_name),
        "call1_system_prompt": f.get("Call 1 System Prompt", "") or "",
        "call1_optimization_preferences": f.get("Call 1 Optimization Preferences", "") or "",
        "call1_user_template": f.get("Call 1 User Template", "") or "",
        "call1_fact_for_ai": names(f.get("Call 1 Fact for AI"), fact),
        "call1_attributes_for_ai": names(f.get("Call 1 Attributes for AI"), attr),
        "call1_required_any_of": names(f.get("Call 1 Required Any Of"), fact),
        "call1_output_schema": f.get("Call 1 Output Schema", "") or "",
        "call1_photo": f.get("Call 1 Photo", "") or "",
        "call1_model": f.get("Call 1 Model", "") or "",
        "call2_system_prompt": f.get("Call 2 System Prompt", "") or "",
        "call2_user_template": f.get("Call 2 User Template", "") or "",
        "call2_output_schema": f.get("Call 2 Output Schema", "") or "",
        "call2_validation_rules": f.get("Call 2 Validation Rules", "") or "",
        "call2_model": f.get("Call 2 Model", "") or "",
        "airtable_id": r["id"],
    })
print(f"Airtable: {len(rows)} prompt rows, {len(tax_rows)} scopes, {len(fact)} fact fields, {len(attr)} attribute fields")
lost = [(x["prompt_code"], f) for x in rows for f in ("call1_fact_for_ai",) if not x[f] and x["call1_system_prompt"]]
if lost:
    print("note: rows with no Fact for AI:", [c for c, _ in lost])
if "--dry-run" in sys.argv:
    sys.exit(0)

sql(f"""
insert into prompt_ref_taxonomy select * from jsonb_populate_recordset(null::prompt_ref_taxonomy, {jsonb_literal(tax_rows)})
  on conflict (scope) do update set level = excluded.level, category = excluded.category, item_type = excluded.item_type;
insert into prompt_ref_fact_fields select n from jsonb_array_elements_text({jsonb_literal(sorted(set(fact.values()) - {''}))}) n on conflict do nothing;
insert into prompt_ref_attribute_fields select n from jsonb_array_elements_text({jsonb_literal(sorted(set(attr.values()) - {''}))}) n on conflict do nothing;
""")
cols = [c for c in rows[0] if c != "prompt_code"]
sql(f"""
insert into prompt_rows ({', '.join(rows[0])})
select {', '.join(rows[0])} from jsonb_populate_recordset(null::prompt_rows, {jsonb_literal(rows)})
on conflict (prompt_code) do update set {', '.join(f'{c} = excluded.{c}' for c in cols)}, updated_by = 'import_prompt_rows.py';
""")
print(sql("select (select count(*) from prompt_rows) rows, (select count(*) from prompt_ref_taxonomy) scopes, (select count(*) from prompt_ref_fact_fields) facts, (select count(*) from prompt_ref_attribute_fields) attrs"))
