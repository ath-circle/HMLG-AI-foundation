#!/usr/bin/env python3
"""build_wholesale_attribute_prompts.py

Builds the category-specific website-wholesale prompts that also pick the website filter attributes
(Style, Color, Bed Type, Upholstery Material...) in Call 1, from:

  * the live base rows in Airtable's Prompt Manager: Wholesale-all (single products) and
    Wholesale-SET (sets). Their Call 1 / Call 2 text is copied as it is; they stay the single
    source of truth for the copy, and these rows are DERIVED from them (never edit a derived row
    by hand, edit the base row and run this script again);
  * attribute_options (the New Template Values sheet): the allowed values per category, which
    become enums in the Call 1 Output Schema;
  * the human-filled New Template files already imported (content_import_batches): worked examples
    and how often / how many values the team usually gives, appended to each category's prompt.

Run it again after a new month's New Template has been imported (the options and the examples
change) or after the base rows are edited.

  python scripts/build_wholesale_attribute_prompts.py --out DIR            # write drafts, touch nothing else
  python scripts/build_wholesale_attribute_prompts.py --out DIR --push     # create / update the rows in Airtable

A pushed row is never published: Publish stays unticked, so nothing changes until a person ticks it
and runs Sync Prompts. A set row and the base Wholesale-SET row cannot be live on the same scope: before
publishing a set row, remove its scope from Wholesale-SET (the publish says so if forgotten).

Needs .env: PROJECT_REF, ACCESS_TOKEN (read the database), AIRTABLE_PAT (--push, and reading the base rows).
"""
import argparse, collections, json, os, random, re, sys, urllib.parse, urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
AT_BASE = "appMOLYk1wSEpox1n"          # "Listing Content"
T_PROMPTS, T_TAXONOMY, T_FACTS = "tbl4mFSMBApAyUI5x", "tblGVQDlNrOY72evt", "tblDgRj7l4FfFh31G"
MARKETPLACE = "website-wholesale"
NL = chr(10)

# (row name, base prompt code, template category, scopes as (Level, Category, Item Type))
TARGETS = [
    ("Wholesale-Seating", 8, "Seating", [("Category", "Seating", None)]),
    ("Wholesale-Bedroom-Youth", 8, "Bedroom/Youth", [("Category", "Bedroom", None), ("Category", "Youth", None)]),
    ("Wholesale-Dining", 8, "Dining", [("Category", "Dining", None)]),
    # the team files youth desks under the Office block of the template
    ("Wholesale-Office", 8, "Office", [("Category", "Office", None), ("Item Type", "Youth", "Desks")]),
    ("Wholesale-Accent", 8, "Accent", [("Category", "Accent", None)]),
    ("Wholesale-Lighting", 8, "Lighting", [("Category", "Lighting", None)]),
    ("Wholesale-Media", 8, "Media", [("Category", "Media", None)]),
    ("Wholesale-Occasional", 8, "Occasional", [("Category", "Occasional", None)]),
    ("Wholesale-SET-Seating", 13, "Seating", [("Item Type", "Seating", "Living Room Set")]),
    ("Wholesale-SET-Bedroom-Youth", 13, "Bedroom/Youth", [("Item Type", "Bedroom", "Bedroom Set"), ("Item Type", "Youth", "Youth Bedroom Set")]),
    ("Wholesale-SET-Dining", 13, "Dining", [("Item Type", "Dining", "Dining Sets")]),
    ("Wholesale-SET-Office", 13, "Office", [("Item Type", "Office", "Office Set")]),
]
# Facts the attribute questions need and the base rows do not send yet
EXTRA_FACTS = ["description", "setup_size_raw", "fabric_content"]
# A template cell that holds one value has no _1 / _2 slot; these two always have three
CAP_FLOOR = {"Style": 3, "Color": 3}
N_EXAMPLES = 12
# Rows a person trimmed by hand (2026-10-15): fewer worked examples and no fill-rate block, so a
# re-run does not bring the long version back. name -> number of examples; the fill-rate block is dropped.
TRIMMED = {"Wholesale-Seating": 2}

env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')


def sql(q):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": q}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json", "User-Agent": "curl/8"})
    return json.loads(urllib.request.urlopen(req, timeout=120).read())


def at(method, path, body=None):
    req = urllib.request.Request(
        f"https://api.airtable.com/v0/{AT_BASE}/{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + env["AIRTABLE_PAT"], "Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=60).read())


def at_all(table):
    out, offset = [], None
    while True:
        d = at("GET", table + ("?offset=" + offset if offset else ""))
        out += d["records"]
        offset = d.get("offset")
        if not offset:
            return out


def norm(s):
    return re.sub(r"\s+", " ", str(s).replace(" ", " ")).strip().lower()


def snake(a):
    return re.sub(r"[^a-z0-9]+", "_", a.lower()).strip("_")


# ---------------- data ----------------
def load_truth():
    """model -> {category, values: {attr: [values in slot order]}}; a later month overrides an earlier one."""
    truth = {}
    for b in sql("select release_month, payload from content_import_batches where kind='NEW_TEMPLATE' and status='APPLIED' order by release_month"):
        for r in b["payload"]["rows"]:
            vals = collections.defaultdict(list)
            for v in sorted(r["values"], key=lambda x: x["ord"]):
                vals[v["attr"]].append(v["value"])
            truth[r["model"]] = {"category": r["category"], "values": dict(vals)}
    return truth


def load_options():
    out = collections.defaultdict(lambda: collections.defaultdict(list))
    for o in sql("select category, attribute, value from attribute_options where active order by category, attribute, sort_order, value"):
        out[o["category"]][o["attribute"]].append(o["value"])
    return out


def caps_from_truth(truth, options):
    caps = collections.defaultdict(dict)
    for cat, attrs in options.items():
        for a in attrs:
            mx = max([len(t["values"].get(a, [])) for t in truth.values() if t["category"] == cat] + [1])
            caps[cat][a] = max(mx, CAP_FLOOR.get(a, 1))
    return caps


def facts_for(models):
    if not models:
        return {}
    ml = ",".join("'" + m.replace("'", "''") + "'" for m in models)
    rows = sql(f"""select model_number, description, internal_item_type, features, left(long_description, 350) ld,
                          fabric_color, fabric_type, fabric_content, bundle_components, setup_size_raw
                   from product_info_master where model_number in ({ml})""")
    return {r["model_number"]: r for r in rows}


def render_facts(r):
    lines = [f"Model: {r['model_number']}"]
    if r["description"]: lines.append(f"Description: {r['description']}")
    if r["internal_item_type"]: lines.append(f"Item type: {r['internal_item_type']}")
    fab = "; ".join(x for x in (r["fabric_type"], r["fabric_color"], r["fabric_content"]) if x)
    if fab: lines.append(f"Fabric: {fab}")
    if r["features"]: lines.append("Features: " + "; ".join(r["features"]))
    if r["ld"]: lines.append("Existing description: " + r["ld"])
    if r.get("setup_size_raw"): lines.append(f"Setup size: {r['setup_size_raw']}")
    bc = r.get("bundle_components")
    if bc and isinstance(bc, list):
        parts = []
        for p in bc[:8]:
            if not isinstance(p, dict): continue
            bit = [str(p.get("description") or p.get("model") or p.get("model_number") or "piece")]
            if p.get("quantity") and p.get("quantity") != 1: bit.append(f"x{p['quantity']}")
            for k in ("fabric_color", "color", "finish"):
                if p.get(k): bit.append(str(p[k])); break
            if p.get("features"): bit.append("features: " + "; ".join(p["features"][:8]))
            parts.append(" - " + " | ".join(bit))
        if parts: lines.append("Set pieces:" + NL + NL.join(parts))
    return NL.join(lines)


# ---------------- prompt pieces ----------------
RULES = """# WEBSITE FILTER ATTRIBUTES (category: {cat})

Besides the content plan, fill in the website filter attributes of this SKU in the `attributes` object of the output. A person will check them, so accuracy matters more than filling every slot.

- Use only the supplied product information (description, item type, features, set pieces, fabric and finish text, setup size). Choose only from the allowed values in the output schema; never invent a value or spelling.
- Each attribute is a list. Put the best fit first; the first value is the primary one. Return an empty list when the facts do not support any allowed value; do not guess to fill a slot.
- Fill the attributes even when the content plan's status is review_required, except an attribute whose own facts conflict.
- Do not infer from a material name: leather or chenille do not by themselves make a product stain-resistant, and so on.
- style: the design language the facts and finish describe (up to {style_cap}). People usually give two styles (sometimes three, rarely one): give the best fit first and a second compatible style unless the facts clearly point to only one. Modern & Contemporary, Traditional and Transitional are not interchangeable: traditional carving, nailheads, scrolls, serpentine fronts and dark cherry point to Traditional; clean geometric lines, metal legs, LED and glossy UV finishes point to Modern & Contemporary; mixed or softened traditional shapes point to Transitional.
- color: the main color(s) of the product as sold (up to {color_cap}): the finish or upholstery colors named in the facts, mapped to the nearest allowed color value. Put the dominant surface color first.
- other_features: only features the facts state outright (storage, charging ports, trim, mechanisms). Never add a feature because it is typical for the product type. Do not give two near-duplicate values for the same thing (for example both "Pull-out Bed" and "Sofa Bed"): choose the more specific one. Features that can only be seen in a photo (arm shape, base type) are left out when no photo is supplied.
- Single-value attributes (bed size, seating capacity, type, upholstery material, number of drawers, shapes, orientation, table type, height): fill only when the facts state it or it follows directly (a Queen Bed is Queen; "3 drawers" is 3). Otherwise leave it empty.
- Set rows (a description such as "5pc Set (QB+NS+DR+MR+CH)" or a piece list): answer for the set as a whole."""


def attributes_module(cat, options, caps):
    return RULES.format(cat=cat, style_cap=caps[cat].get("Style", 3), color_cap=caps[cat].get("Color", 3))


def pick_examples(cat, truth, facts, k, seed=3):
    rnd = random.Random(seed)
    ms = sorted(m for m, t in truth.items() if t["category"] == cat and m in facts)
    rnd.shuffle(ms)
    seen, chosen = set(), []
    for m in ms:                           # one example per distinct (style, color) pair first, for variety
        v = truth[m]["values"]
        key = (tuple(v.get("Style", [])[:1]), tuple(v.get("Color", [])[:1]))
        if key not in seen:
            seen.add(key); chosen.append(m)
        if len(chosen) >= k: break
    for m in ms:
        if len(chosen) >= k: break
        if m not in chosen: chosen.append(m)
    return chosen


def examples_block(cat, models, truth, facts, options):
    out = ["# HOW THE TEAM HAS LABELLED PAST PRODUCTS", "",
           "These are real earlier answers. Follow their conventions (for example which color value a wood finish gets, and how many values a person usually gives). Do not copy an answer when the facts differ.", ""]
    for i, m in enumerate(models, 1):
        v = truth[m]["values"]
        ans = {snake(a): list(v.get(a, [])) for a in options[cat]}
        out.append("## Example " + str(i) + NL + render_facts(facts[m]) + NL + "Answer: " + json.dumps(ans, ensure_ascii=False) + NL)
    return NL.join(out)


def priors_block(cat, truth, options):
    ms = [m for m, t in truth.items() if t["category"] == cat]
    n = len(ms)
    out = ["# HOW OFTEN THE TEAM FILLS EACH ATTRIBUTE (from " + str(n) + " past " + cat + " products)", ""]
    for a in options[cat]:
        sets = [tuple(truth[m]["values"].get(a, [])) for m in ms]
        filled = [s for s in sets if s]
        line = "- " + snake(a) + ": filled for " + format(len(filled) / n, ".0%") + " of products"
        if filled:
            line += "; when filled, " + format(sum(len(s) for s in filled) / len(filled), ".1f") + " values on average"
            if len(set(filled)) > 1 and a in ("Style", "Color", "Bed Type", "Table Type"):
                top = collections.Counter(filled).most_common(5)
                line += "; most common answers: " + " | ".join(format(c / len(filled), ".0%") + " " + ", ".join(k) for k, c in top)
        out.append(line)
    out += ["", "Use these as priors: if an attribute is almost never filled, leave it empty unless the facts state it plainly; give about as many values as people usually give, and the most common answer when the facts do not point elsewhere."]
    return NL.join(out)


def attributes_schema(cat, options, caps):
    props = {snake(a): {"type": "array", "items": {"type": "string", "enum": vals}, "maxItems": caps[cat][a]}
             for a, vals in options[cat].items()}
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


def derive_call1(base, cat, truth, facts, options, caps, name=None):
    """The base row's Call 1 System Prompt and Output Schema with the attribute module and `attributes` added."""
    system = base["Call 1 System Prompt"].rstrip() + NL + NL + attributes_module(cat, options, caps)
    if any(t["category"] == cat for t in truth.values()):
        system += NL + NL + examples_block(cat, pick_examples(cat, truth, facts, TRIMMED.get(name, N_EXAMPLES)), truth, facts, options)
        if name not in TRIMMED:
            system += NL + NL + priors_block(cat, truth, options)
    else:
        system += NL + NL + "(No earlier answers exist for this category yet: be conservative and leave an attribute empty when the facts do not state it.)"
    schema = json.loads(base["Call 1 Output Schema"])
    schema["properties"]["attributes"] = attributes_schema(cat, options, caps)
    schema["required"] = list(schema.get("required", [])) + ["attributes"]
    return system, json.dumps(schema, indent=2, ensure_ascii=False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="folder for the drafts")
    ap.add_argument("--push", action="store_true", help="create / update the (unpublished) rows in Airtable")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    truth, options = load_truth(), load_options()
    caps = caps_from_truth(truth, options)
    facts = facts_for(list(truth))
    base_rows = {r["fields"].get("Prompt Code"): r for r in at_all(T_PROMPTS) if r["fields"].get("Marketplace") == MARKETPLACE}
    fact_ids = {r["fields"].get("Field Name"): r["id"] for r in at_all(T_FACTS)}
    tax = at_all(T_TAXONOMY)
    existing = {r["fields"].get("Prompt Name"): r for r in base_rows.values()}
    existing.update({r["fields"].get("Prompt Name"): r for r in at_all(T_PROMPTS) if r["fields"].get("Marketplace") == MARKETPLACE})

    def scope_id(level, cat, item):
        for r in tax:
            f = r["fields"]
            if f.get("Level") == level and f.get("Category") == cat and f.get("Item Type") == item:
                return r["id"]
        raise SystemExit(f"no Taxonomy row for {level} / {cat} / {item}")

    COPY = ["Call 1 Model", "Call 1 Photo", "Call 1 User Template", "Call 1 Optimization Preferences", "Call 1 Required Any Of",
            "Call 1 Attributes for AI", "Call 2 System Prompt", "Call 2 User Template", "Call 2 Output Schema",
            "Call 2 Validation Rules", "Call 2 Model"]
    for name, code, cat, scopes in TARGETS:
        if cat not in options:
            print(f"skip {name}: no attribute options for {cat}"); continue
        base = base_rows[code]["fields"]
        system, schema = derive_call1(base, cat, truth, facts, options, caps, name)
        fact_links = list(base.get("Call 1 Fact for AI", []))
        for fname in EXTRA_FACTS:
            if fname in fact_ids and fact_ids[fname] not in fact_links:
                fact_links.append(fact_ids[fname])
        fields = {"Prompt Name": name, "Marketplace": MARKETPLACE, "Call 1 System Prompt": system, "Call 1 Output Schema": schema,
                  "Call 1 Fact for AI": fact_links, "Scope": [scope_id(*s) for s in scopes]}
        for k in COPY:
            if k in base:
                fields[k] = base[k]
        json.dump(fields, open(os.path.join(args.out, name + ".json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        print(f"{name:30} base={code:2d} category={cat:14} system={len(system):6d} chars  scopes={len(scopes)}  attributes={len(options[cat])}")
        if args.push:
            if name in existing:
                at("PATCH", f"{T_PROMPTS}/{existing[name]['id']}", {"fields": fields})
                print("   updated the existing row (still unpublished unless it was already ticked)")
            else:
                out = at("POST", T_PROMPTS, {"fields": fields})
                print("   created", out["id"], "Prompt Code", out["fields"].get("Prompt Code"))


if __name__ == "__main__":
    main()
