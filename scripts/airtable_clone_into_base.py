#!/usr/bin/env python3
"""airtable_clone_into_base.py - rebuild the Listing Content base's structure and
reference content inside an EXISTING (empty) Airtable base, from the git
backup in airtable-backup/.

The sibling of disaster_recovery.py's Airtable phases, for the case where the
target base already exists (e.g. in another workspace with a fresh API quota)
instead of creating a new one.

Needs AIRTABLE_PAT in .env with schema.bases:write + data.records:write and
access to the target base. Safe to re-run: tables / fields that already exist
(by name) are skipped; records are only pushed into tables that are empty.

    python scripts/airtable_clone_into_base.py appXXXXXXXXXXXXXX [--dry-run] [--no-records]

Not covered (Airtable's API cannot do it): views and their filters/sorts, and
anything that is not in airtable-backup/. The base's own default tables are
left alone.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKUP = ROOT / "airtable-backup"

ORDER = [
    "Taxonomy Fields (view only)",
    "Fact Fields (view only)",
    "Attribute Fields (view only)",
    "Batches",
    "Generation Items",
    "Prompt Manager",
    "Marketplace Collection Names",
]
SIMPLE = {"singleLineText", "multilineText", "checkbox", "number", "url", "dateTime",
          "autoNumber", "createdTime", "singleSelect"}
RECORD_FILES = [
    ("Taxonomy Fields (view only)", "taxonomy-fields.json"),
    ("Fact Fields (view only)", "fact-fields.json"),
    ("Attribute Fields (view only)", "attribute-fields.json"),
    ("Prompt Manager", "prompt-manager.json"),
]

PAT = ""
DRY = False
_last = 0.0


def load_pat() -> str:
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if line.startswith("AIRTABLE_PAT="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("AIRTABLE_PAT not found in .env")


def api(method: str, path: str, body: dict | None = None) -> dict:
    global _last
    wait = 0.25 - (time.time() - _last)  # 5 requests/second/base ceiling
    if wait > 0:
        time.sleep(wait)
    _last = time.time()
    req = urllib.request.Request(
        "https://api.airtable.com/v0" + path, method=method,
        data=json.dumps(body).encode("utf-8") if body is not None else None,
        headers={"Authorization": f"Bearer {PAT}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} -> HTTP {e.code}\n{e.read().decode('utf-8', 'replace')}\nbody: {json.dumps(body)[:600] if body else ''}")


def clean_field(f: dict) -> dict:
    """Backup field -> create payload (ids stripped; only simple types)."""
    out = {"name": f["name"], "type": f["type"]}
    if f.get("description"):
        out["description"] = f["description"]
    o = f.get("options")
    if f["type"] == "singleSelect" and o:
        out["options"] = {"choices": [{"name": c["name"], **({"color": c["color"]} if c.get("color") else {})} for c in o.get("choices", [])]}
    elif f["type"] in ("checkbox", "number", "dateTime", "createdTime") and o:
        out["options"] = o
    return out


def main() -> None:
    global PAT, DRY
    ap = argparse.ArgumentParser()
    ap.add_argument("base_id")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-records", action="store_true")
    a = ap.parse_args()
    DRY = a.dry_run
    base = a.base_id
    PAT = load_pat()

    schema = json.loads((BACKUP / "schema.json").read_text(encoding="utf-8"))
    by_name = {t["name"]: t for t in schema}
    old_field_name = {f["id"]: f["name"] for t in schema for f in t["fields"]}
    old_table_name = {t["id"]: t["name"] for t in schema}

    live = api("GET", f"/meta/bases/{base}/tables")["tables"]
    live_by_name = {t["name"]: t for t in live}
    print("Existing tables in target:", ", ".join(live_by_name) or "(none)")

    # ---- 1. tables with their simple fields (primary field first)
    for name in ORDER:
        if name in live_by_name:
            print(f"= {name}: exists, skipped")
            continue
        t = by_name[name]
        simple = [f for f in t["fields"] if f["type"] in SIMPLE]
        primary = next(f for f in simple if f["id"] == t["primaryFieldId"])
        fields = [clean_field(primary)] + [clean_field(f) for f in simple if f is not primary]
        print(f"+ {name}: creating with {len(fields)} simple fields")
        if DRY:
            continue
        created = api("POST", f"/meta/bases/{base}/tables", {"name": name, "description": t.get("description", ""), "fields": fields})
        live_by_name[name] = created

    if DRY:
        print("[dry-run] stopping before links/formulas/records")
        return

    def live_field_names(tname: str) -> set[str]:
        return {f["name"] for f in api("GET", f"/meta/bases/{base}/tables")["tables"] if f["name"] == tname for f in f["fields"]}

    tables_now = {t["name"]: t for t in api("GET", f"/meta/bases/{base}/tables")["tables"]}
    new_table_id = {n: tables_now[n]["id"] for n in ORDER}
    new_field_id: dict[tuple[str, str], str] = {}  # (table name, field name) -> id
    for n in ORDER:
        for f in tables_now[n]["fields"]:
            new_field_id[(n, f["name"])] = f["id"]

    def add_field(tname: str, payload: dict) -> None:
        if (tname, payload["name"]) in new_field_id:
            return
        resp = api("POST", f"/meta/bases/{base}/tables/{new_table_id[tname]}/fields", payload)
        new_field_id[(tname, payload["name"])] = resp["id"]
        print(f"  + {tname}.{payload['name']} ({payload['type']})")

    # ---- 2. link fields (the reverse side is auto-created by Airtable)
    for n in ORDER:
        for f in by_name[n]["fields"]:
            if f["type"] != "multipleRecordLinks" or f["options"].get("isReversed"):
                continue
            target = old_table_name.get(f["options"]["linkedTableId"])
            if target not in new_table_id:
                print(f"  ! skip link {n}.{f['name']}: target not cloned")
                continue
            p = {"name": f["name"], "type": "multipleRecordLinks", "options": {"linkedTableId": new_table_id[target]}}
            if f.get("description"):
                p["description"] = f["description"]
            add_field(n, p)
    # reverse-side fields got auto names; rename them to the backup's names
    tables_now = {t["name"]: t for t in api("GET", f"/meta/bases/{base}/tables")["tables"]}
    for n in ORDER:
        for f in tables_now[n]["fields"]:
            new_field_id[(n, f["name"])] = f["id"]
        for f in by_name[n]["fields"]:
            if f["type"] == "multipleRecordLinks" and f["options"].get("isReversed") and (n, f["name"]) not in new_field_id:
                fwd_old = f["options"]["inverseLinkFieldId"]
                fwd_table = next(t["name"] for t in schema for x in t["fields"] if x["id"] == fwd_old)
                fwd_new = new_field_id[(fwd_table, old_field_name[fwd_old])]
                rev = next((x for x in tables_now[n]["fields"] if x["type"] == "multipleRecordLinks"
                            and x.get("options", {}).get("inverseLinkFieldId") == fwd_new), None)
                if rev:
                    api("PATCH", f"/meta/bases/{base}/tables/{new_table_id[n]}/fields/{rev['id']}", {"name": f["name"]})
                    new_field_id[(n, f["name"])] = rev["id"]
                    print(f"  ~ renamed reverse link to {n}.{f['name']}")

    # ---- 3. count fields
    for n in ORDER:
        for f in by_name[n]["fields"]:
            if f["type"] == "count":
                lf = old_field_name[f["options"]["recordLinkFieldId"]]
                add_field(n, {"name": f["name"], "type": "count", "options": {"recordLinkFieldId": new_field_id[(n, lf)]}})

    # ---- 4. formulas: backup formulas reference fields by id -> remap to new ids
    def remap_formula(n: str, formula: str) -> str:
        for old_id, fname in old_field_name.items():
            if old_id in formula:
                formula = formula.replace(old_id, new_field_id[(n, fname)])
        return formula

    pending = [(n, f) for n in ORDER for f in by_name[n]["fields"] if f["type"] == "formula"]
    for _ in range(4):  # a formula may depend on another formula
        left = []
        for n, f in pending:
            try:
                add_field(n, {"name": f["name"], "type": "formula", "options": {"formula": remap_formula(n, f["options"]["formula"])}})
            except KeyError:
                left.append((n, f))
        if not left:
            break
        pending = left
    if pending and left:
        print("  ! formulas not created:", [f["name"] for _, f in left])

    # ---- 5. single-select fields / others the first pass could not carry: nothing left.

    if a.no_records:
        return

    # ---- 6. records (only into empty tables), links remapped through old->new record ids
    rec_map: dict[str, str] = {}
    for tname, fname in RECORD_FILES:
        t = by_name[tname]
        have = api("GET", f"/{base}/{new_table_id[tname]}?maxRecords=1").get("records", [])
        rows = json.loads((BACKUP / fname).read_text(encoding="utf-8"))
        if have:
            print(f"= {tname}: already has records, skipped")
            continue
        skip = {f["name"] for f in t["fields"] if f["type"] in {"formula", "count", "createdTime", "autoNumber"}}
        link_names = {f["name"] for f in t["fields"] if f["type"] == "multipleRecordLinks"}
        print(f"+ {tname}: pushing {len(rows)} record(s) (links to tables pushed later are filled in a 2nd pass)")
        later: list[tuple[str, str, dict]] = []
        for i in range(0, len(rows), 10):
            chunk = rows[i:i + 10]
            recs = []
            for r in chunk:
                fl = {k: v for k, v in r["fields"].items() if k not in skip and k not in link_names}
                recs.append({"fields": fl})
            resp = api("POST", f"/{base}/{new_table_id[tname]}", {"records": recs, "typecast": True})
            for old, new in zip(chunk, resp["records"]):
                rec_map[old["id"]] = new["id"]
                lk = {k: v for k, v in old["fields"].items() if k in link_names}
                if lk:
                    later.append((tname, new["id"], lk))
        globals().setdefault("_later", []).extend(later)

    # second pass: fill links now that every pushed record has a new id
    todo = globals().get("_later", [])
    for i in range(0, len(todo), 10):
        chunk = todo[i:i + 10]
        recs = []
        for tname, rid, lk in chunk:
            recs.append({"id": rid, "fields": {k: [rec_map[o] for o in v if o in rec_map] for k, v in lk.items()}})
        # a PATCH batch is per table
        by_t: dict[str, list] = {}
        for (tname, _, _), r in zip(chunk, recs):
            by_t.setdefault(tname, []).append(r)
        for tname, rs in by_t.items():
            api("PATCH", f"/{base}/{new_table_id[tname]}", {"records": rs, "typecast": True})
    print(f"links filled for {len(todo)} record(s)")
    print("\nDone. Views (and their filters) are not created by the API - set those by hand.")


if __name__ == "__main__":
    main()
