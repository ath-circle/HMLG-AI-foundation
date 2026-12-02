#!/usr/bin/env python3
"""disaster_recovery.py — rebuild a fresh Supabase project + Airtable base +
Cloudflare Pages project from this git repo, end to end.

NOTE (2026-11-24): Airtable is no longer used by the system (listing-api v136, sql/180). The Airtable phases
(3-4 and the id patching that follows them) rebuild a base nothing reads; they have not been cut out only because
that cannot be tested without creating a real project. A rebuild today needs just the Supabase and Cloudflare parts.

WHAT THIS DOES NOT COVER (see sql/00_README.md's "灾难恢复" section for the
full picture): actual business data (product_info_master, batches, etc. -
re-import from ERP instead), Airtable view filter/sort configuration
(Airtable's API only exposes a view's name and type, not its filter
formula - the views get created with default "show everything" settings
and need their filters re-set by hand), and anything account-level that
isn't expressed as API-creatable config (custom domains, Auth email
templates, billing/plan settings).

WHY PYTHON, not PowerShell like this project's other scripts: this one
orchestrates three different platforms' APIs with real dependency
ordering (Airtable tables must exist before the fields that link to them;
Supabase must be healthy before secrets can be set) and non-trivial ID
remapping. That is more comfortably expressed here than in PowerShell 5.1.
Uses only the standard library - no pip install required on the day this
actually matters.

USAGE
    1. Copy .env.recovery.example to .env.recovery and fill it in - the
       script tells you exactly what is missing if you just run it.
    2. python scripts/disaster_recovery.py
       Add --yes to skip the confirmation prompts before each
       resource-creating phase (still prints what it is about to do).
       Add --dry-run to print every planned API call without making it.

WHAT NEVER GETS TOUCHED: your working tree / git history. Every file this
script patches (Edge Function source with new Airtable ids, web/ with the
new Supabase URL/key) is written to a throwaway copy under
.recovery-build/, never back into supabase/ or web/. Nothing is committed
or pushed by this script.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SQL_DIR = ROOT / "sql"
BACKUP_DIR = ROOT / "airtable-backup"
BUILD_DIR = ROOT / ".recovery-build"
ENV_RECOVERY = ROOT / ".env.recovery"

AIRTABLE_TABLE_ORDER = [
    # Created in this order so every multipleRecordLinks target already
    # exists by the time the table that links to it is created. Prompt
    # Manager links OUT to the three reference tables; Generation Items
    # links OUT to Batches.
    "Taxonomy Fields (view only)",
    "Fact Fields (view only)",
    "Attribute Fields (view only)",
    "Batches",
    "Generation Items",
    "Prompt Manager",
    "Marketplace Collection Names",
]

REQUIRED_VARS = {
    "SUPABASE_ACCOUNT_TOKEN": "Personal access token with project-creation rights - supabase.com/dashboard/account/tokens",
    "SUPABASE_ORG_ID": "Organization to create the new project under - visible in the dashboard URL (supabase.com/dashboard/org/<this>)",
    "SUPABASE_DB_PASSWORD": "A new password YOU choose for the new project's Postgres database (not looked up anywhere)",
    "AIRTABLE_PAT_NEW": "A Personal Access Token with schema.bases:write + data.records:write scopes - airtable.com/create/tokens",
    "AIRTABLE_WORKSPACE_ID": "Which Airtable workspace to create the new base in - the 'wsp...' segment of the workspace's URL",
    "OPENAI_API_KEY": "Reused as-is if your OpenAI account/key survived whatever happened - platform.openai.com/api-keys",
    "APP_PASSCODE": "Same passcode value the old project's Edge Functions used, or a new one if you're changing it",
    "CLOUDFLARE_API_TOKEN": "Needs Cloudflare Pages edit permission - dash.cloudflare.com/profile/api-tokens",
    "CLOUDFLARE_ACCOUNT_ID": "Found on the right sidebar of any page in the Cloudflare dashboard",
    "NEW_PROJECT_NAME": "A short slug for the new Supabase project / Cloudflare Pages project name, e.g. hmlg-ai-listing-recovered",
}
OPTIONAL_VARS = {
    "DROPBOX_APP_KEY": "Only needed if the old Dropbox app registration is also gone",
    "DROPBOX_APP_SECRET": "",
    "DROPBOX_REFRESH_TOKEN": "",
}


def log(msg: str) -> None:
    print(f"\n\033[1m== {msg} ==\033[0m")


def die(msg: str) -> None:
    print(f"\nERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def confirm(prompt: str, auto_yes: bool) -> None:
    if auto_yes:
        print(f"(--yes) proceeding: {prompt}")
        return
    resp = input(f"{prompt} [type YES to continue] ") .strip()
    if resp != "YES":
        die("Aborted by operator.")


def http(method: str, url: str, headers: dict, body: dict | None = None, timeout: int = 60) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={**headers, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        die(f"{method} {url} -> HTTP {e.code}\n{raw}")
    except urllib.error.URLError as e:
        die(f"{method} {url} -> {e}")


def load_env(path: Path) -> dict:
    env = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


def check_env(env: dict, dry_run: bool) -> None:
    missing = [k for k in REQUIRED_VARS if not env.get(k)]
    if missing:
        print(f"\n.env.recovery is missing {len(missing)} value(s). Fill these in and re-run:\n")
        for k in missing:
            print(f"  {k}\n    -> {REQUIRED_VARS[k]}")
        if not dry_run:
            sys.exit(1)
        print("\n(--dry-run: continuing anyway with placeholders so the rest of the plan can be shown)")
        for k in missing:
            env[k] = f"<{k}>"


# ---------------------------------------------------------------
# Phase 1: Supabase project
# ---------------------------------------------------------------
def sb_mgmt(env: dict, method: str, path: str, body: dict | None = None) -> dict:
    return http(method, f"https://api.supabase.com/v1{path}", {"Authorization": f"Bearer {env['SUPABASE_ACCOUNT_TOKEN']}"}, body)


def create_supabase_project(env: dict, auto_yes: bool, dry_run: bool) -> dict:
    log("Phase 1: create Supabase project")
    name = env["NEW_PROJECT_NAME"]
    confirm(f"Create a new Supabase project named '{name}' under org {env['SUPABASE_ORG_ID']} (this can incur cost depending on the org's plan and existing project count)?", auto_yes)
    if dry_run:
        print(f"[dry-run] POST /v1/projects name={name}")
        return {"id": "<new-ref>", "status": "ACTIVE_HEALTHY"}

    project = sb_mgmt(env, "POST", "/projects", {
        "name": name,
        "organization_id": env["SUPABASE_ORG_ID"],
        "region": env.get("SUPABASE_REGION", "us-east-1"),
        "plan": env.get("SUPABASE_PLAN", "free"),
        "db_pass": env["SUPABASE_DB_PASSWORD"],
    })
    ref = project["id"]
    print(f"Project created: {ref}. Waiting for it to come up (usually 1-2 minutes)...")
    for _ in range(60):
        time.sleep(5)
        status = sb_mgmt(env, "GET", f"/projects/{ref}")
        print(f"  status: {status.get('status')}")
        if status.get("status") == "ACTIVE_HEALTHY":
            return status
    die(f"Project {ref} did not become healthy in time - check the Supabase dashboard.")


def get_supabase_keys(env: dict, ref: str, dry_run: bool) -> dict:
    if dry_run:
        return {"anon": "<anon-key>", "service_role": "<service-role-key>"}
    keys = sb_mgmt(env, "GET", f"/projects/{ref}/api-keys")
    out = {}
    for k in keys:
        # Shape varies by account's key-system generation (legacy JWT anon/
        # service_role vs newer publishable/secret) - grab both names so
        # whichever this account actually issues is captured.
        name = k.get("name", "")
        if name in ("anon", "publishable"):
            out["anon"] = k.get("api_key")
        if name in ("service_role", "secret"):
            out["service_role"] = k.get("api_key")
    if "service_role" not in out:
        die(f"Could not find a service_role/secret key in the new project's key list: {keys}")
    return out


# ---------------------------------------------------------------
# Phase 2: run every sql/NN_*.sql in order
# ---------------------------------------------------------------
def run_sql_files(env: dict, ref: str, auto_yes: bool, dry_run: bool) -> None:
    log("Phase 2: apply sql/*.sql to the new project, in numeric order")
    import re

    files = sorted(
        SQL_DIR.glob("*.sql"),
        key=lambda p: (int(re.match(r"(\d+)_", p.name).group(1)), p.name)
        if re.match(r"(\d+)_", p.name) else (10**9, p.name),
    )
    files = [f for f in files if f.name != "ALL_IN_ONE.sql"]
    confirm(f"Run {len(files)} SQL files against project {ref}? This has NOT been verified end-to-end against a fresh database (see sql/00_README.md) - it will stop at the first error.", auto_yes)

    for i, f in enumerate(files, 1):
        print(f"  [{i}/{len(files)}] {f.name}")
        if dry_run:
            continue
        sql = f.read_text(encoding="utf-8")
        resp = http(
            "POST",
            f"https://api.supabase.com/v1/projects/{ref}/database/query",
            {"Authorization": f"Bearer {env['SUPABASE_ACCOUNT_TOKEN']}"},
            {"query": sql},
        )
        if isinstance(resp, dict) and resp.get("error"):
            die(f"{f.name} failed:\n{resp}\n\nFix this file (or the live state it assumes) and re-run - every earlier file already applied successfully, so re-running is safe to resume from here by editing SQL_DIR temporarily, or just fix forward.")


# ---------------------------------------------------------------
# Phase 3-4: Airtable base — structure, then content
# ---------------------------------------------------------------
def at_meta(env: dict, method: str, path: str, body: dict | None = None) -> dict:
    return http(method, f"https://api.airtable.com/v0/meta{path}", {"Authorization": f"Bearer {env['AIRTABLE_PAT_NEW']}"}, body)


def at_data(env: dict, method: str, path: str, body: dict | None = None) -> dict:
    return http(method, f"https://api.airtable.com/v0{path}", {"Authorization": f"Bearer {env['AIRTABLE_PAT_NEW']}"}, body)


SIMPLE_TYPES = {
    "singleLineText", "multilineText", "checkbox", "number", "url",
    "dateTime", "autoNumber", "createdTime",
}


def build_airtable_base(env: dict, auto_yes: bool, dry_run: bool) -> tuple[str, dict]:
    """Returns (new_base_id, id_map) where id_map has
    id_map['tables'][old_table_id] = new_table_id
    id_map['fields'][old_field_id] = new_field_id
    """
    log("Phase 3: rebuild the Airtable base structure")
    schema = json.loads((BACKUP_DIR / "schema.json").read_text(encoding="utf-8"))
    by_name = {t["name"]: t for t in schema}
    confirm(f"Create a new Airtable base in workspace {env['AIRTABLE_WORKSPACE_ID']} with {len(schema)} tables?", auto_yes)

    id_map = {"tables": {}, "fields": {}}
    if dry_run:
        print("[dry-run] would create base, then tables in this order:", AIRTABLE_TABLE_ORDER)
        return "<new-base-id>", id_map

    # 3a. Create every table with only its "simple" fields (no links, no
    # count, no formula - those depend on other fields/tables existing).
    tables_payload = []
    for name in AIRTABLE_TABLE_ORDER:
        t = by_name[name]
        fields = [
            {"name": f["name"], "type": f["type"], **({"options": f["options"]} if f.get("type") == "singleSelect" and f.get("options") else {})}
            for f in t["fields"] if f["type"] in SIMPLE_TYPES
        ]
        if not fields:
            fields = [{"name": "Name", "type": "singleLineText"}]  # Airtable requires >=1 field
        tables_payload.append({"name": name, "description": t.get("description", ""), "fields": fields})

    created = at_meta(env, "POST", "/bases", {"workspaceId": env["AIRTABLE_WORKSPACE_ID"], "name": env["NEW_PROJECT_NAME"], "tables": tables_payload})
    new_base_id = created["id"]
    print(f"Base created: {new_base_id}")
    for nt in created["tables"]:
        old_t = by_name[nt["name"]]
        id_map["tables"][old_t["id"]] = nt["id"]
        old_fields_by_name = {f["name"]: f["id"] for f in old_t["fields"]}
        for nf in nt["fields"]:
            if nf["name"] in old_fields_by_name:
                id_map["fields"][old_fields_by_name[nf["name"]]] = nf["id"]

    # 3b. Add multipleRecordLinks fields now that every target table exists.
    for name in AIRTABLE_TABLE_ORDER:
        t = by_name[name]
        new_table_id = id_map["tables"][t["id"]]
        for f in t["fields"]:
            if f["type"] != "multipleRecordLinks" or f.get("options", {}).get("isReversed"):
                continue  # reverse links are auto-created by the forward link below
            target_new = id_map["tables"].get(f["options"]["linkedTableId"])
            if not target_new:
                print(f"  ! skipping link field '{f['name']}' on {name} - target table not in this rebuild")
                continue
            resp = at_meta(env, "POST", f"/bases/{new_base_id}/tables/{new_table_id}/fields", {
                "name": f["name"], "type": "multipleRecordLinks", "options": {"linkedTableId": target_new},
            })
            id_map["fields"][f["id"]] = resp["id"]
            print(f"  linked {name}.{f['name']} -> {f['options']['linkedTableId']}")

    # 3c. count fields (depend on a link field's new id).
    for name in AIRTABLE_TABLE_ORDER:
        t = by_name[name]
        new_table_id = id_map["tables"][t["id"]]
        for f in t["fields"]:
            if f["type"] != "count":
                continue
            new_link_id = id_map["fields"].get(f["options"]["recordLinkFieldId"])
            if not new_link_id:
                print(f"  ! skipping count field '{f['name']}' on {name} - its link field wasn't recreated")
                continue
            resp = at_meta(env, "POST", f"/bases/{new_base_id}/tables/{new_table_id}/fields", {
                "name": f["name"], "type": "count", "options": {"recordLinkFieldId": new_link_id},
            })
            id_map["fields"][f["id"]] = resp["id"]

    # 3d. formula fields - formulas reference other fields by NAME (curly
    # braces), which are unchanged across the rebuild, so the expression
    # text is reused verbatim.
    for name in AIRTABLE_TABLE_ORDER:
        t = by_name[name]
        new_table_id = id_map["tables"][t["id"]]
        for f in t["fields"]:
            if f["type"] != "formula":
                continue
            resp = at_meta(env, "POST", f"/bases/{new_base_id}/tables/{new_table_id}/fields", {
                "name": f["name"], "type": "formula", "options": {"formula": f["options"]["formula"]},
            })
            id_map["fields"][f["id"]] = resp["id"]

    (BUILD_DIR / "id_map.json").write_text(json.dumps(id_map, indent=2), encoding="utf-8")
    print(f"\nID map written to {BUILD_DIR / 'id_map.json'} - this is what Phase 5 uses to patch the deployed code.")
    return new_base_id, id_map


def push_airtable_content(env: dict, new_base_id: str, id_map: dict, dry_run: bool) -> None:
    log("Phase 4: push saved content into the new base")
    if dry_run:
        for name, f in [("Taxonomy Fields (view only)", "taxonomy-fields.json"), ("Fact Fields (view only)", "fact-fields.json"),
                         ("Attribute Fields (view only)", "attribute-fields.json"), ("Prompt Manager", "prompt-manager.json")]:
            n = len(json.loads((BACKUP_DIR / f).read_text(encoding="utf-8")))
            print(f"[dry-run] would push {n} record(s) into {name}")
        return
    schema = json.loads((BACKUP_DIR / "schema.json").read_text(encoding="utf-8"))
    by_name = {t["name"]: t for t in schema}

    record_id_map: dict[str, str] = {}  # old record id -> new record id, built as we go

    def remap_links(fields: dict, table: dict) -> dict:
        out = dict(fields)
        for f in table["fields"]:
            if f["type"] == "multipleRecordLinks" and f["name"] in out:
                out[f["name"]] = [record_id_map[old] for old in out[f["name"]] if old in record_id_map]
        return out

    def push(table_name: str, backup_file: str) -> None:
        table = by_name[table_name]
        new_table_id = id_map["tables"][table["id"]]
        rows = json.loads((BACKUP_DIR / backup_file).read_text(encoding="utf-8"))
        # Never write back a computed/reverse field.
        skip_types = {"formula", "count", "createdTime", "autoNumber"}
        skip_names = {f["name"] for f in table["fields"] if f["type"] in skip_types or f.get("options", {}).get("isReversed")}
        print(f"  {table_name}: {len(rows)} record(s)")
        for i in range(0, len(rows), 10):
            chunk = rows[i:i + 10]
            if dry_run:
                continue
            records = []
            for r in chunk:
                fields = {k: v for k, v in r["fields"].items() if k not in skip_names}
                fields = remap_links(fields, table)
                records.append({"fields": fields})
            resp = at_data(env, "POST", f"/{new_base_id}/{new_table_id}", {"records": records, "typecast": True})
            for old, new in zip(chunk, resp.get("records", [])):
                record_id_map[old["id"]] = new["id"]

    # Reference tables first (Prompt Manager links to these).
    push("Taxonomy Fields (view only)", "taxonomy-fields.json")
    push("Fact Fields (view only)", "fact-fields.json")
    push("Attribute Fields (view only)", "attribute-fields.json")
    push("Prompt Manager", "prompt-manager.json")
    print("\nNot restored (operational data, per the standing decision that data loss is fine): Batches, Generation Items, Marketplace Collection Names.")


# ---------------------------------------------------------------
# Phase 5: patch a throwaway copy of the code with new ids
# ---------------------------------------------------------------
def patch_code(env: dict, new_base_id: str, id_map: dict, sb_ref: str, sb_keys: dict, dry_run: bool) -> Path:
    log("Phase 5: write a patched copy of supabase/functions and web/ (working tree is never touched)")
    if BUILD_DIR.exists():
        shutil.rmtree(BUILD_DIR)
    shutil.copytree(ROOT / "supabase" / "functions", BUILD_DIR / "functions")
    shutil.copytree(ROOT / "web", BUILD_DIR / "web")

    OLD_BASE_ID = "app22cYroH3sMU0e7"
    replacements = {OLD_BASE_ID: new_base_id}
    replacements.update(id_map["tables"])
    replacements.update(id_map["fields"])

    changed = 0
    for path in list((BUILD_DIR / "functions").rglob("*.ts")) + list((BUILD_DIR / "web").rglob("*.html")) + list((BUILD_DIR / "web").rglob("*.js")):
        text = path.read_text(encoding="utf-8")
        original = text
        for old, new in replacements.items():
            text = text.replace(old, new)
        if not dry_run:
            text = text.replace("hblbiephzplhcjiyhugd", sb_ref)  # old project ref, hardcoded in shared.js
        if text != original:
            path.write_text(text, encoding="utf-8")
            changed += 1
    print(f"Patched {changed} file(s) with new Airtable/Supabase ids under {BUILD_DIR}.")
    return BUILD_DIR


# ---------------------------------------------------------------
# Phase 6-7: deploy
# ---------------------------------------------------------------
def deploy_everything(env: dict, sb_ref: str, sb_keys: dict, new_base_id: str, build_dir: Path, auto_yes: bool, dry_run: bool) -> None:
    log("Phase 6: set Edge Function secrets and deploy")
    confirm(f"Deploy Edge Functions to {sb_ref} and set its secrets?", auto_yes)
    secrets = {
        "SB_URL": f"https://{sb_ref}.supabase.co",
        "SB_SERVICE_ROLE_KEY": sb_keys["service_role"],
        "AIRTABLE_PAT": env["AIRTABLE_PAT_NEW"],
        "OPENAI_API_KEY": env["OPENAI_API_KEY"],
        "APP_PASSCODE": env["APP_PASSCODE"],
    }
    for k in OPTIONAL_VARS:
        if env.get(k):
            secrets[k] = env[k]

    if dry_run:
        print("[dry-run] would set secrets:", list(secrets))
        print(f"[dry-run] would run: supabase functions deploy --project-ref {sb_ref} (from {build_dir / 'functions'})")
    else:
        env_args = []
        for k, v in secrets.items():
            env_args.append(f"{k}={v}")
        subprocess.run(
            ["npx", "supabase", "secrets", "set", *env_args, "--project-ref", sb_ref],
            cwd=ROOT, check=True, env={**os.environ, "SUPABASE_ACCESS_TOKEN": env["SUPABASE_ACCOUNT_TOKEN"]},
        )
        for fn_dir in (build_dir / "functions").iterdir():
            if not fn_dir.is_dir() or fn_dir.name.startswith("_"):
                continue
            print(f"  deploying {fn_dir.name} ...")
            subprocess.run(
                ["npx", "supabase", "functions", "deploy", fn_dir.name, "--project-ref", sb_ref],
                cwd=build_dir, check=True, env={**os.environ, "SUPABASE_ACCESS_TOKEN": env["SUPABASE_ACCOUNT_TOKEN"]},
            )

    log("Phase 7: create Cloudflare Pages project and deploy the web frontend")
    project_name = env["NEW_PROJECT_NAME"]
    confirm(f"Create Cloudflare Pages project '{project_name}' and deploy web/?", auto_yes)
    cf_env = {**os.environ, "CLOUDFLARE_API_TOKEN": env["CLOUDFLARE_API_TOKEN"], "CLOUDFLARE_ACCOUNT_ID": env["CLOUDFLARE_ACCOUNT_ID"]}
    if dry_run:
        print(f"[dry-run] would run: wrangler pages project create {project_name}")
        print(f"[dry-run] would run: wrangler pages deploy {build_dir / 'web'} --project-name {project_name}")
        return
    subprocess.run(["npx", "wrangler", "pages", "project", "create", project_name, "--production-branch", "main"], cwd=ROOT, env=cf_env, check=False)
    subprocess.run(["npx", "wrangler", "pages", "deploy", str(build_dir / "web"), "--project-name", project_name, "--commit-dirty=true"], cwd=ROOT, env=cf_env, check=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--yes", action="store_true", help="Skip confirmation prompts before each resource-creating phase.")
    ap.add_argument("--dry-run", action="store_true", help="Print every planned action without calling any API or spending anything.")
    args = ap.parse_args()

    env = load_env(ENV_RECOVERY)
    check_env(env, args.dry_run)

    project = create_supabase_project(env, args.yes, args.dry_run)
    sb_ref = project["id"] if not args.dry_run else "<new-ref>"
    sb_keys = get_supabase_keys(env, sb_ref, args.dry_run)

    run_sql_files(env, sb_ref, args.yes, args.dry_run)

    new_base_id, id_map = build_airtable_base(env, args.yes, args.dry_run)
    push_airtable_content(env, new_base_id, id_map, args.dry_run)

    build_dir = patch_code(env, new_base_id, id_map, sb_ref, sb_keys, args.dry_run)
    deploy_everything(env, sb_ref, sb_keys, new_base_id, build_dir, args.yes, args.dry_run)

    log("Done")
    print(f"""
New Supabase project : https://supabase.com/dashboard/project/{sb_ref}
New Airtable base     : https://airtable.com/{new_base_id}
New Cloudflare Pages  : https://{env['NEW_PROJECT_NAME']}.pages.dev

Still manual, not covered by this script:
  - Airtable view filters/sort (only name+type were restored, not the filter formula - see schema.json's "views")
  - A custom domain for Cloudflare Pages, if the old setup had one
  - Supabase Auth settings (email templates, redirect URLs) and creating app_users accounts for real people
  - Business data itself (product_info_master, batches, ...) - re-import from ERP
""")


if __name__ == "__main__":
    main()
