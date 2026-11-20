"""Backup of the prompt configuration kept in Supabase, to airtable-backup/prompt-rows.json (in git):
  prompt_rows + its three reference lists (sql/121), and the field-prompt configuration:
  field_prompt_rules (sql/137), marketplace_brand_voice, taxonomy_preferences, compliance_rules (sql/138),
  marketplace_selection_rules (sql/142); and the version history (field_prompt_scope_versions, sql/145: one history per marketplace and for 'shared') in
  airtable-backup/field-prompt-versions.json (the page's unpublished draft is not backed up).

  python scripts/export_prompt_rows.py             write the snapshot
  python scripts/export_prompt_rows.py --restore   put the snapshot's rows back (upserts; prompt rows by Prompt Code
                                                   with publish restored as false, nothing is published; the other
                                                   tables by their own keys)

This is the "update backup" routine (with scripts/regenerate_all_in_one.py). The Airtable export
(scripts/export_airtable_config.ps1) is no longer part of it.
"""
import json
import os
import re
import sys
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "airtable-backup", "prompt-rows.json")
# every published version of the field-prompt config (sql/144), one version per line so git only stores what is new
VERSIONS = os.path.join(ROOT, "airtable-backup", "field-prompt-versions.json")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')


def sql(q):
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json", "User-Agent": "curl/8"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())


def lit(obj):
    text = json.dumps(obj, ensure_ascii=False)
    assert "$bk$" not in text
    return "$bk$" + text + "$bk$::jsonb"


if "--restore" in sys.argv:
    snap = json.load(open(OUT, encoding="utf-8"))
    rows = [dict(r, publish=False) for r in snap["prompt_rows"]]
    cols = list(rows[0])
    sql(f"insert into prompt_ref_taxonomy select * from jsonb_populate_recordset(null::prompt_ref_taxonomy, {lit(snap['taxonomy'])}) on conflict (scope) do update set level = excluded.level, category = excluded.category, item_type = excluded.item_type")
    sql(f"insert into prompt_ref_fact_fields select * from jsonb_populate_recordset(null::prompt_ref_fact_fields, {lit(snap['fact_fields'])}) on conflict do nothing")
    sql(f"insert into prompt_ref_attribute_fields select * from jsonb_populate_recordset(null::prompt_ref_attribute_fields, {lit(snap['attribute_fields'])}) on conflict do nothing")
    sql(f"insert into prompt_rows ({', '.join(cols)}) select {', '.join(cols)} from jsonb_populate_recordset(null::prompt_rows, {lit(rows)}) "
        f"on conflict (prompt_code) do update set {', '.join(f'{c} = excluded.{c}' for c in cols if c != 'prompt_code')}")
    print(f"restored {len(rows)} prompt rows")
    # Field-prompt configuration (only in snapshots taken after sql/137-138).
    for table, key in (("field_prompt_rules", "id"), ("marketplace_brand_voice", "marketplace_code"),
                       ("marketplace_selection_rules", "marketplace_code"),
                       ("taxonomy_preferences", "id"), ("compliance_rules", "id")):
        data = snap.get(table)
        if not data:
            continue
        cols = list(data[0])
        sql(f"insert into {table} ({', '.join(cols)}) select {', '.join(cols)} from jsonb_populate_recordset(null::{table}, {lit(data)}) "
            f"on conflict ({key}) do update set {', '.join(f'{c} = excluded.{c}' for c in cols if c != key)}")
        print(f"restored {len(data)} {table} rows")
    if os.path.exists(VERSIONS):
        vers = json.load(open(VERSIONS, encoding="utf-8"))
        if vers:
            sql(f"insert into field_prompt_scope_versions select * from jsonb_populate_recordset(null::field_prompt_scope_versions, {lit(vers)}) on conflict (scope, version) do nothing")
            print(f"restored {len(vers)} field-prompt versions (existing ones are left as they are)")
    sys.exit(0)

snap = {
    "source": sql("select value from prompt_settings where key = 'prompt_source'")[0]["value"],
    "prompt_rows": sql("select * from prompt_rows order by prompt_code::int"),
    "taxonomy": sql("select * from prompt_ref_taxonomy order by scope"),
    "fact_fields": sql("select * from prompt_ref_fact_fields order by name"),
    "attribute_fields": sql("select * from prompt_ref_attribute_fields order by name"),
    "field_prompt_rules": sql("select * from field_prompt_rules order by coalesce(marketplace_code, ''), "
                              "coalesce(category, ''), coalesce(item_type, ''), field"),
    "marketplace_brand_voice": sql("select * from marketplace_brand_voice order by marketplace_code"),
    "marketplace_selection_rules": sql("select * from marketplace_selection_rules order by marketplace_code"),
    "taxonomy_preferences": sql("select * from taxonomy_preferences order by coalesce(category, ''), coalesce(item_type, '')"),
    "compliance_rules": sql("select * from compliance_rules order by topic"),
}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(snap, f, ensure_ascii=False, indent=1)
    f.write("\n")
versions = sql("select scope, version, kind, note, doc, published_by, published_at from field_prompt_scope_versions order by scope, version")
with open(VERSIONS, "w", encoding="utf-8", newline="\n") as f:
    f.write("[\n" + ",\n".join(json.dumps(v, ensure_ascii=False, separators=(",", ":")) for v in versions) + "\n]\n")
print(f"  wrote field-prompt-versions.json ({len(versions)} versions)")
print(f"  wrote prompt-rows.json ({len(snap['prompt_rows'])} prompt rows, source = {snap['source']}; "
      f"{len(snap['field_prompt_rules'])} field rules, {len(snap['marketplace_brand_voice'])} brand voices, "
      f"{len(snap['marketplace_selection_rules'])} selection rules, "
      f"{len(snap['taxonomy_preferences'])} taxonomy preferences, {len(snap['compliance_rules'])} compliance rules)")
