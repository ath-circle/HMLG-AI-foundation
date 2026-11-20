"""One-off: move the shared sections of the old one-call prompts (prompt_rows) into the prompt modules (sql/142).

    python scripts/seed_prompt_modules.py            dry run: print what would be written
    python scripts/seed_prompt_modules.py --write    write it (only into empty slots; --force overwrites)

  selection rules ''          Call 1 "# ROLE" (the same in every row)
  selection rules <market>    Call 1 "# GLOBAL SELECTION LOGIC" of the marketplace's ALL row
                              (Wholesale: "# SOURCE & ACCURACY RULES")
  brand voice writing_style   Wholesale: Call 2 "# GENERAL WRITING STYLE" (the version most rows use) + the
                              non-format rule of its "# OUTPUT" section
  preference guidance         Wholesale's per-category Optimization Preferences ("# CATEGORY CONTENT PRIORITIES —
                              ...") on the category's ALL row (Bedroom/Youth goes to both)
"""
import collections
import json
import os
import re
import sys
import urllib.error
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')
MARKETPLACE_CODE = {"Wayfair": "WFAIR", "Amazon": "AMZLEX", "Home Depot": "HD", "Overstock": "OVSTK",
                    "Walmart": "WMDV", "website-wholesale": "website-wholesale"}
GUIDANCE_CATS = {"Wholesale-Seating": ["Seating"], "Wholesale-Bedroom-Youth": ["Bedroom", "Youth"],
                 "Wholesale-Dining": ["Dining"], "Wholesale-Office": ["Office"], "Wholesale-Accent": ["Accent"],
                 "Wholesale-Lighting": ["Lighting"], "Wholesale-Media": ["Media"], "Wholesale-Occasional": ["Occasional"]}


def sql(q):
    req = urllib.request.Request(f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json", "User-Agent": "curl/8"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=120).read())
    except urllib.error.HTTPError as e:
        sys.exit(f"SQL error: {e.read().decode()[:800]}")


def q(s):
    assert "$sd$" not in s
    return "$sd$" + s + "$sd$"


def section(text, head):
    for part in re.split(r"(?m)^(?=# )", text or ""):
        if part.lower().startswith("# " + head.lower()):
            return part.strip()
    return ""


def main():
    write, force = "--write" in sys.argv, "--force" in sys.argv
    rows = {r["name"]: r for r in sql("select * from prompt_rows where marketplace not ilike '%test%'")}
    alls = {r["marketplace"]: r for r in rows.values() if any(s.upper().startswith("ALL") for s in r["scopes"] or [])}

    roles = {section(r["call1_system_prompt"], "ROLE") for r in rows.values()} - {""}
    if len(roles) != 1:
        sys.exit(f"Call 1 ROLE is not the same in every row ({len(roles)} versions); decide the general text by hand")
    selection = {"": roles.pop()}
    for mp, r in alls.items():
        head = "SOURCE & ACCURACY RULES" if mp == "website-wholesale" else "GLOBAL SELECTION LOGIC"
        selection[MARKETPLACE_CODE[mp]] = section(r["call1_system_prompt"], head)

    ws_rows = [r for r in rows.values() if r["marketplace"] == "website-wholesale"]
    styles = collections.Counter(section(r["call2_system_prompt"], "GENERAL WRITING STYLE") for r in ws_rows)
    style = styles.most_common(1)[0][0]
    out = section(alls["website-wholesale"]["call2_system_prompt"], "OUTPUT")
    out_rules = [ln.strip() for ln in out.splitlines()[1:] if ln.strip() and not ln.lstrip().startswith(("-", "Return"))]
    writing_style = "\n\n".join([re.sub(r"^# [^\n]*\n", "", style).strip(), *out_rules]).strip()

    guidance = {}
    for name, cats in GUIDANCE_CATS.items():
        text = (rows[name]["call1_optimization_preferences"] or "").strip()
        for c in cats:
            guidance[c] = text

    print("selection rules:", {k or "(general)": len(v) for k, v in selection.items()})
    print("Wholesale writing style:", len(writing_style), "chars ·", len(styles), "versions, used the most common")
    print("guidance:", {k: len(v) for k, v in guidance.items()})
    if not write:
        print("dry run (add --write)")
        return

    cond = "" if force else " where marketplace_selection_rules.rules = ''"
    for code, text in selection.items():
        sql(f"""insert into marketplace_selection_rules (marketplace_code, rules, updated_by)
                values ({q(code)}, {q(text)}, 'seed_prompt_modules')
                on conflict (marketplace_code) do update set rules = excluded.rules, updated_at = now(),
                  updated_by = excluded.updated_by{cond}""")
    vcond = "" if force else " and writing_style = ''"
    sql(f"""update marketplace_brand_voice set writing_style = {q(writing_style)}, updated_at = now(),
              updated_by = 'seed_prompt_modules' where marketplace_code = 'website-wholesale'{vcond}""")
    gcond = "" if force else " and taxonomy_preferences.guidance = ''"
    for cat, text in guidance.items():
        sql(f"""insert into taxonomy_preferences (category, item_type, guidance, updated_by)
                values ({q(cat)}, null, {q(text)}, 'seed_prompt_modules')
                on conflict ((coalesce(category, '')), (coalesce(item_type, ''))) do update
                  set guidance = excluded.guidance, updated_at = now(), updated_by = excluded.updated_by
                  where true{gcond}""")
    print(sql("""select (select count(*) from marketplace_selection_rules where rules <> '') sel,
                        (select count(*) from marketplace_brand_voice where writing_style <> '') style,
                        (select count(*) from taxonomy_preferences where guidance <> '') guid"""))


if __name__ == "__main__":
    main()
