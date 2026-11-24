"""Backup of the configuration kept in Supabase, to airtable-backup/field-config.json and field-prompt-versions.json (in git).

Replaces scripts/export_prompt_rows.py, which went away with the Prompt Assistant (sql/178). What it covers:
  the field-prompt configuration  field_prompt_rules, marketplace_brand_voice, marketplace_selection_rules,
                                  taxonomy_preferences, compliance_rules, prompt_ref_fact_fields, prompt_ref_attribute_fields
  the ERP translation rules       erp_field_map, erp_value_map, erp_category_map, set_rollup_fields, pim_taxonomy
  small shared settings           collection_stage_prompt, collection_name_prompt, extract_data_config, app_settings
and, in field-prompt-versions.json, every published version of the field rules (field_prompt_scope_versions,
one version per line so git only stores what is new). The Field Prompt Manager's unpublished draft is not backed up.

  python scripts/export_config_backup.py             write the snapshot
  python scripts/export_config_backup.py --restore   put the snapshot's rows back (upserts by each table's own key; versions
                                                     are inserted only when missing). Nothing is published or deployed.

This is the "update backup" routine, together with scripts/regenerate_all_in_one.py. The Airtable export is not part of it.
"""
import json
import os
import re
import sys
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "airtable-backup", "field-config.json")
VERSIONS = os.path.join(ROOT, "airtable-backup", "field-prompt-versions.json")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')

# table -> (columns that identify a row, ORDER BY for the snapshot)
TABLES = {
    "field_prompt_rules": (["id"], "coalesce(marketplace_code, ''), coalesce(category, ''), coalesce(item_type, ''), field"),
    "marketplace_brand_voice": (["marketplace_code"], "marketplace_code"),
    "marketplace_selection_rules": (["marketplace_code"], "marketplace_code"),
    "taxonomy_preferences": (["id"], "coalesce(category, ''), coalesce(item_type, '')"),
    "compliance_rules": (["id"], "topic"),
    "prompt_ref_fact_fields": (["name"], "name"),
    "prompt_ref_attribute_fields": (["name"], "name"),
    "erp_field_map": (["erp_column"], "erp_column"),
    "erp_value_map": (["erp_column", "from_value"], "erp_column, from_value"),
    "erp_category_map": (["id"], "phase, priority, id"),
    "set_rollup_fields": (["field"], "field"),
    "pim_taxonomy": (["scope"], "scope"),
    "collection_stage_prompt": (["id"], "id"),
    "collection_name_prompt": (["id"], "id"),
    "extract_data_config": (["id"], "id"),
    "app_settings": (["key"], "key"),
}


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
    for table, (keys, _) in TABLES.items():
        data = snap.get(table)
        if not data:
            continue
        cols = list(data[0])
        sets = ", ".join(f"{c} = excluded.{c}" for c in cols if c not in keys)
        action = f"do update set {sets}" if sets else "do nothing"
        sql(f"insert into {table} ({', '.join(cols)}) select {', '.join(cols)} from jsonb_populate_recordset(null::{table}, {lit(data)}) "
            f"on conflict ({', '.join(keys)}) {action}")
        print(f"restored {len(data)} {table} rows")
    if os.path.exists(VERSIONS):
        vers = json.load(open(VERSIONS, encoding="utf-8"))
        if vers:
            sql(f"insert into field_prompt_scope_versions select * from jsonb_populate_recordset(null::field_prompt_scope_versions, {lit(vers)}) on conflict (scope, version) do nothing")
            print(f"restored {len(vers)} field-prompt versions (existing ones are left as they are)")
    sys.exit(0)

snap = {table: sql(f"select * from {table} order by {order}") for table, (_, order) in TABLES.items()}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(snap, f, ensure_ascii=False, indent=1)
    f.write("\n")
versions = sql("select scope, version, kind, note, doc, published_by, published_at from field_prompt_scope_versions order by scope, version")
with open(VERSIONS, "w", encoding="utf-8", newline="\n") as f:
    f.write("[\n" + ",\n".join(json.dumps(v, ensure_ascii=False, separators=(",", ":")) for v in versions) + "\n]\n")
print(f"  wrote field-prompt-versions.json ({len(versions)} versions)")
print("  wrote field-config.json (" + ", ".join(f"{len(rows)} {t}" for t, rows in snap.items()) + ")")
