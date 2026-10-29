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
# Worked examples per row (2026-10-15): two; a third only when the first two are short together.
# There is no fill-rate block any more.
N_EXAMPLES = 2
EXAMPLES_SHORT_LIMIT = 3000   # characters of the two examples together below which a third is added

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


# ---------------- where the prompt rows live ----------------
# prompt_settings.prompt_source (sql/122) says whether the rows are in Airtable's Prompt Manager or in Supabase's
# prompt_rows. Either way the rest of this script sees Airtable-shaped records: { id, fields }, linked fields as lists
# of ids (in Supabase an id is the name itself).
FIELD_COLS = {
    "Prompt Name": "name", "Marketplace": "marketplace", "Scope": "scopes",
    "Call 1 System Prompt": "call1_system_prompt", "Call 1 Optimization Preferences": "call1_optimization_preferences",
    "Call 1 User Template": "call1_user_template", "Call 1 Fact for AI": "call1_fact_for_ai",
    "Call 1 Attributes for AI": "call1_attributes_for_ai", "Call 1 Required Any Of": "call1_required_any_of",
    "Call 1 Output Schema": "call1_output_schema", "Call 1 Photo": "call1_photo", "Call 1 Model": "call1_model",
    "Call 2 System Prompt": "call2_system_prompt", "Call 2 User Template": "call2_user_template",
    "Call 2 Output Schema": "call2_output_schema", "Call 2 Validation Rules": "call2_validation_rules", "Call 2 Model": "call2_model",
}


def prompt_source():
    try:
        rows = sql("select value from prompt_settings where key = 'prompt_source'")
        return rows[0]["value"] if rows else "airtable"
    except Exception:
        return "airtable"


def sql_literal(obj):
    text = json.dumps(obj, ensure_ascii=False)
    assert "$bld$" not in text
    return "$bld$" + text + "$bld$::jsonb"


class AirtableRows:
    name = "Airtable"

    def rows(self):
        return at_all(T_PROMPTS)

    def facts(self):
        return {r["fields"].get("Field Name"): r["id"] for r in at_all(T_FACTS)}

    def taxonomy(self):
        return at_all(T_TAXONOMY)

    def save(self, fields, existing):
        if existing:
            at("PATCH", f"{T_PROMPTS}/{existing['id']}", {"fields": fields})
            return "updated the existing row (still unpublished unless it was already ticked)"
        out = at("POST", T_PROMPTS, {"fields": fields})
        return f"created {out['id']} Prompt Code {out['fields'].get('Prompt Code')}"


class SupabaseRows:
    name = "Supabase"

    def rows(self):
        out = []
        for r in sql("select * from prompt_rows order by prompt_code::int"):
            f = {"Prompt Code": int(r["prompt_code"])}
            for k, c in FIELD_COLS.items():
                f[k] = r[c] if r[c] is not None else ("" if not isinstance(r[c], list) else [])
            out.append({"id": r["airtable_id"] or "recSb" + str(r["prompt_code"]).zfill(11), "fields": f})
        return out

    def facts(self):
        return {r["name"]: r["name"] for r in sql("select name from prompt_ref_fact_fields")}

    def taxonomy(self):
        return [{"id": r["scope"], "fields": {"Level": r["level"], "Category": r["category"], "Item Type": r["item_type"]}}
                for r in sql("select * from prompt_ref_taxonomy")]

    def save(self, fields, existing):
        cols = {FIELD_COLS[k]: v for k, v in fields.items() if k in FIELD_COLS}
        cols["updated_by"] = "build_wholesale_attribute_prompts.py"
        if existing:
            code = str(existing["fields"]["Prompt Code"])
            sets = ", ".join(f"{c} = x.{c}" for c in cols)
            sql(f"update prompt_rows p set {sets} from jsonb_populate_record(null::prompt_rows, {sql_literal(cols)}) x where p.prompt_code = '{code}'")
            return f"updated the row (Prompt Code {code}, publish flag untouched)"
        nxt = sql("select coalesce(max(prompt_code::int), 0) + 1 as n from prompt_rows")[0]["n"]
        cols["prompt_code"] = str(nxt)
        names = ", ".join(cols)
        sql(f"insert into prompt_rows ({names}) select {names} from jsonb_populate_record(null::prompt_rows, {sql_literal(cols)})")
        return f"created Prompt Code {nxt}"


def row_store():
    return SupabaseRows() if prompt_source() == "supabase" else AirtableRows()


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
RULES_HEAD = """# FILTER ATTRIBUTES (category: {cat})

In addition to the content plan, please fill in the filter attributes for this SKU in the output `attributes` object. These attributes will be reviewed by a specialist, so please ensure they are accurate.

## General

- Use only the provided product information (description, product type, features, kit components, fabric and finish text, kit size). Choose only values allowed in the output schema; never create your own values or misspell them.

- Each attribute is a list. Place the most appropriate attribute first; the first value is the primary value. If the facts do not support any allowed values, return an empty list; do not guess at filling in attributes.

- Even if the content plan status is `review_required`, attributes should be filled in unless the facts for that attribute conflict with them."""

STYLE_RULE = """

## Style

- Design language for the facts and finish descriptions (up to {style_cap}). It is common practice to provide two styles (sometimes three, rarely only one): provide the most appropriate style first, followed by a second compatible style, unless the facts explicitly point to a single style.

- Leave this blank only if there are no matching styles in the options."""

COLOR_RULE = """

## Color

- Primary color for product sale (maximum {color_cap}): The finish or fabric color mentioned in the product information, mapped to the closest allowed color value. Please list the primary surface color first."""

OTHER_FEATURES_RULE = """

## Other Features

- Only fill in features explicitly mentioned in the product information (e.g., storage space, charging ports, trim strips, mechanical devices). Do not add features simply because they are typical of the product type. Do not enter two approximate values for the same feature: please select a more specific value. If no photo is provided, omit features that can only be seen in the photo."""

SINGLE_RULE = """

## {names}

- Only fill in if explicitly mentioned or immediately following in the product information{hint}. Otherwise, leave this blank."""

SET_RULE = """

## Set rows

- For a set (a description such as "5pc Set (QB+NS+DR+MR+CH)" or a piece list), answer for the set as a whole."""
# worked hints, only for the attributes a category really has (keys are the schema names)
SINGLE_HINTS = {"bed_size": 'a Queen Bed is Queen', "number_of_drawers": '"3 drawers" is 3'}
# What the New Template file itself says (scripts/extract_template_rules.mjs reads it from the workbook):
# black-header columns are required, and options boxed together on the Values sheet are alternatives.
# The required ones become ONE short bullet in the General section. The "only one" boxes are NOT in the
# prompt: the Export tab keeps one value per box (applyExclusive), so a prompt line would only add length.
RULES_FILE = os.path.join(ROOT, "scripts", "wholesale_template_rules.json")


def load_template_rules():
    try:
        with open(RULES_FILE, encoding="utf-8") as f:
            return json.load(f)
    except OSError:
        return {"required": [], "exclusive": []}


def required_bullet(cat, options):
    """One bullet for the General section: the attributes the template requires (some only for certain item types)."""
    names = {a.lower(): a for a in options[cat]}
    always, cond = [], {}
    for r in load_template_rules()["required"]:
        if r["category"] != cat.lower() or r["attr"] not in names:
            continue
        label = names[r["attr"]]
        if r["itemTypes"]:
            cond.setdefault(label, set()).update(t.title() for t in r["itemTypes"])
        elif label not in always:
            always.append(label)
    if not always and not cond:
        return ""
    parts = [", ".join(always)] if always else []
    parts += [f"{a} ({', '.join(sorted(t))})" for a, t in cond.items()]
    return NL + NL + "- Required (never empty; if no facts, note it in `review_flags`): " + "; ".join(parts) + "."


def attributes_module(cat, options, caps, is_set=False):
    """The attribute rules, with a section only for the attributes this category has (a Media prompt says nothing about beds)."""
    singles = [a for a in options[cat] if a not in ("Style", "Color", "Other Features")]
    hints = [SINGLE_HINTS[snake(a)] for a in singles if snake(a) in SINGLE_HINTS]
    out = RULES_HEAD.format(cat=cat) + required_bullet(cat, options)
    if "Style" in options[cat]:
        out += STYLE_RULE.format(style_cap=caps[cat].get("Style", 3))
    if "Color" in options[cat]:
        out += COLOR_RULE.format(color_cap=caps[cat].get("Color", 3))
    if "Other Features" in options[cat]:
        out += OTHER_FEATURES_RULE
    if singles:
        out += SINGLE_RULE.format(names=", ".join(singles), hint=" (" + "; ".join(hints) + ")" if hints else "")
    if is_set:
        out += SET_RULE
    return out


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


def example_text(m, cat, truth, facts, options):
    v = truth[m]["values"]
    ans = {snake(a): list(v.get(a, [])) for a in options[cat]}
    return render_facts(facts[m]) + NL + "Answer: " + json.dumps(ans, ensure_ascii=False)


def choose_examples(cat, truth, facts, options):
    """Two examples; a third as well when the first two together are under EXAMPLES_SHORT_LIMIT characters."""
    models = pick_examples(cat, truth, facts, 3)
    two = models[:N_EXAMPLES]
    if len(models) > N_EXAMPLES and sum(len(example_text(m, cat, truth, facts, options)) for m in two) < EXAMPLES_SHORT_LIMIT:
        return models[:N_EXAMPLES + 1]
    return two


def examples_block(cat, models, truth, facts, options):
    out = ["# HOW THE TEAM HAS LABELLED PAST PRODUCTS", "",
           "These are real earlier answers. Follow their conventions (for example which color value a wood finish gets, and how many values a person usually gives). Do not copy an answer when the facts differ.", ""]
    for i, m in enumerate(models, 1):
        out.append("## Example " + str(i) + NL + example_text(m, cat, truth, facts, options) + NL)
    return NL.join(out)


def attributes_schema(cat, options, caps):
    props = {snake(a): {"type": "array", "items": {"type": "string", "enum": vals}, "maxItems": caps[cat][a]}
             for a, vals in options[cat].items()}
    return {"type": "object", "properties": props, "required": list(props), "additionalProperties": False}


def derive_call1(base, cat, truth, facts, options, caps, name=None):
    """The base row's Call 1 System Prompt and Output Schema with the attribute module and `attributes` added."""
    is_set = bool(name) and name.startswith("Wholesale-SET")
    system = base["Call 1 System Prompt"].rstrip() + NL + NL + attributes_module(cat, options, caps, is_set)
    if any(t["category"] == cat for t in truth.values()):
        system += NL + NL + examples_block(cat, choose_examples(cat, truth, facts, options), truth, facts, options)
    else:
        system += NL + NL + "(No earlier answers exist for this category yet: be conservative and leave an attribute empty when the facts do not state it.)"
    schema = json.loads(base["Call 1 Output Schema"])
    schema["properties"]["attributes"] = attributes_schema(cat, options, caps)
    schema["required"] = list(schema.get("required", [])) + ["attributes"]
    return system, json.dumps(schema, indent=2, ensure_ascii=False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True, help="folder for the drafts")
    ap.add_argument("--push", action="store_true", help="create / update the (unpublished) rows, in Airtable or Supabase, whichever holds them")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    truth, options = load_truth(), load_options()
    caps = caps_from_truth(truth, options)
    facts = facts_for(list(truth))
    store = row_store()
    print("prompt rows are read from and written to:", store.name)
    wholesale = [r for r in store.rows() if r["fields"].get("Marketplace") == MARKETPLACE]
    base_rows = {r["fields"].get("Prompt Code"): r for r in wholesale}
    fact_ids = store.facts()
    tax = store.taxonomy()
    existing = {r["fields"].get("Prompt Name"): r for r in wholesale}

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
            print("  ", store.save(fields, existing.get(name)))


if __name__ == "__main__":
    main()
