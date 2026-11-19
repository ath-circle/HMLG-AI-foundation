"""Load prompt_hints_final.xlsx into the sql/138 tables (safe to repeat: upserts, never deletes).

    python scripts/import_prompt_hints.py path/to/prompt_hints_final.xlsx [--apply-sql] [--dry-run]

  --apply-sql   run sql/138_prompt_hints.sql first
  --dry-run     print what would be written, touch nothing

Sheets read: "Taxenomy Preference", "Marketplace Brandvoice", "Compliance Rules".
"Research Sources" is reference material and is not loaded.
"""
import json
import os
import re
import sys
import urllib.request

import openpyxl

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')

# Sheet marketplace name -> marketplaces.marketplace_code
MARKETPLACE = {"Wholesale": "website-wholesale", "Wayfair": "WFAIR", "HomeDepot": "HD",
               "Amazon": "AMZLEX", "Overstock": "OVSTK", "Walmart": "WMDV"}
VOICE_KEYS = {"brand": "brand", "goal": "goal", "shopper": "shopper", "audience": "shopper",
              "rewards": "rewards", "emphasize": "emphasize", "sound": "sound", "rules": "rules"}
# The Compliance Rules sheet has no scope column; which products each topic covers.
COMPLIANCE_SCOPE = {
    "STURDY / ASTM F2057": ["Bedroom | Chests", "Bedroom | Dressers", "Bedroom | Media Chests",
                            "Youth | Youth Dressers", "Youth | Youth Chest Of Drawers",
                            "Youth | Youth Armoires", "Youth | Youth Media Chests"],
    "Bunk beds": ["Youth | Bunk & Loft Beds"],
    "CertiPUR-US": ["Mattress"],
    "Display Cubes": ["Mattress | Display Cubes"],
}


def sql(q):
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json",
                 "User-Agent": "curl/8"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())


def lit(obj):
    text = json.dumps(obj, ensure_ascii=False)
    assert "$ph$" not in text
    return "$ph$" + text + "$ph$::jsonb"


def split(s):
    return [x.strip() for x in (s or "").split(";") if x.strip()]


def features(cell):
    out = {}
    for line in (cell or "").splitlines():
        m = re.match(r"\s*(P\d)\s*:\s*(.*)", line)
        prio, rest = (m.group(1), m.group(2)) if m else ("P1", line)
        items = split(rest)
        if items:
            out.setdefault(prio, []).extend(items)
    return out


def rows(wb, name):
    return [r for r in list(wb[name].iter_rows(values_only=True))[1:] if r and r[0]]


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    dry = "--dry-run" in sys.argv
    wb = openpyxl.load_workbook(args[0], read_only=True)

    prefs = []
    for r in rows(wb, "Taxenomy Preference"):
        cat, it, feat, kw = (list(r) + [None] * 4)[:4]
        prefs.append({"category": None if cat == "ALL" else cat,
                      "item_type": None if it in (None, "ALL") else it,
                      "features": features(feat), "keywords": split(kw)})

    voices = []
    for r in rows(wb, "Marketplace Brandvoice"):
        code = MARKETPLACE.get(r[0])
        if code is None:
            sys.exit(f"Unknown marketplace in the sheet: {r[0]!r} (add it to MARKETPLACE)")
        v = {"marketplace_code": code, "brand": "", "goal": "", "shopper": [], "rewards": [],
             "emphasize": [], "sound": [], "rules": []}
        for line in (r[1] or "").splitlines():
            if ":" not in line:
                continue
            k, val = line.split(":", 1)
            col = VOICE_KEYS.get(k.strip().lower())
            if col is None:
                sys.exit(f"{r[0]}: unknown brand voice line {k!r}")
            v[col] = val.strip() if col in ("brand", "goal") else split(val)
        voices.append(v)
    voices.append({"marketplace_code": "", "brand": "", "goal": "", "shopper": [], "rewards": [],
                   "emphasize": [], "sound": [], "rules": []})   # general row, empty until someone writes it

    comp = []
    for r in rows(wb, "Compliance Rules"):
        topic, rule, source = (list(r) + [None] * 3)[:3]
        comp.append({"topic": topic, "rule": rule, "source": source,
                     "applies_to": COMPLIANCE_SCOPE.get(topic, [])})

    print(f"{len(prefs)} preference rows, {len(voices)} brand voice rows, {len(comp)} compliance rules")
    if dry:
        print(json.dumps({"prefs": prefs[:3], "voices": voices[:2], "compliance": comp}, ensure_ascii=False, indent=1))
        return

    if "--apply-sql" in sys.argv:
        sql(open(os.path.join(ROOT, "sql", "138_prompt_hints.sql"), encoding="utf-8").read())
        print("applied sql/138_prompt_hints.sql")

    sql(f"""
      insert into taxonomy_preferences (category, item_type, features, keywords, updated_by)
      select category, item_type, coalesce(features, '{{}}'), coalesce(keywords, '{{}}'), 'import_prompt_hints'
      from jsonb_to_recordset({lit(prefs)}) as x(category text, item_type text, features jsonb, keywords text[])
      on conflict ((coalesce(category, '')), (coalesce(item_type, ''))) do update
        set features = excluded.features, keywords = excluded.keywords,
            updated_at = now(), updated_by = excluded.updated_by;

      insert into marketplace_brand_voice (marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, updated_by)
      select marketplace_code, brand, goal, shopper, rewards, emphasize, sound, rules, 'import_prompt_hints'
      from jsonb_to_recordset({lit(voices)}) as x(marketplace_code text, brand text, goal text, shopper text[],
             rewards text[], emphasize text[], sound text[], rules text[])
      on conflict (marketplace_code) do update
        set brand = excluded.brand, goal = excluded.goal, shopper = excluded.shopper, rewards = excluded.rewards,
            emphasize = excluded.emphasize, sound = excluded.sound, rules = excluded.rules,
            updated_at = now(), updated_by = excluded.updated_by
        where excluded.marketplace_code <> '';   -- never overwrite the general row once someone has written it

      insert into compliance_rules (topic, rule, source, applies_to, updated_by)
      select topic, rule, source, applies_to, 'import_prompt_hints'
      from jsonb_to_recordset({lit(comp)}) as x(topic text, rule text, source text, applies_to text[])
      on conflict (topic) do update
        set rule = excluded.rule, source = excluded.source, applies_to = excluded.applies_to,
            updated_at = now(), updated_by = excluded.updated_by;
    """)
    print(sql("""select (select count(*) from taxonomy_preferences) prefs,
                        (select count(*) from marketplace_brand_voice) voices,
                        (select count(*) from compliance_rules) compliance"""))


if __name__ == "__main__":
    main()
