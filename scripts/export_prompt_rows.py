"""Backup of the prompt rows kept in Supabase (sql/121): prompt_rows and the three reference lists, to
airtable-backup/prompt-rows.json (committed to git like the Airtable snapshot beside it).

  python scripts/export_prompt_rows.py             write the snapshot
  python scripts/export_prompt_rows.py --restore   put the snapshot's rows back (upsert by Prompt Code; the
                                                   publish flag is restored as false, nothing is published)

scripts/export_airtable_config.ps1 (the "update backup" routine) runs this after the Airtable export.
"""
import json
import os
import re
import sys
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
OUT = os.path.join(ROOT, "airtable-backup", "prompt-rows.json")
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
    sys.exit(0)

snap = {
    "source": sql("select value from prompt_settings where key = 'prompt_source'")[0]["value"],
    "prompt_rows": sql("select * from prompt_rows order by prompt_code::int"),
    "taxonomy": sql("select * from prompt_ref_taxonomy order by scope"),
    "fact_fields": sql("select * from prompt_ref_fact_fields order by name"),
    "attribute_fields": sql("select * from prompt_ref_attribute_fields order by name"),
}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(snap, f, ensure_ascii=False, indent=1)
    f.write("\n")
print(f"  wrote prompt-rows.json ({len(snap['prompt_rows'])} rows, source = {snap['source']})")
