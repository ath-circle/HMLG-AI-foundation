"""Deploy one Edge Function through the Management API (no Supabase CLI needed).

  python scripts/deploy_function.py listing-api supabase/functions/_shared/marketplaces.ts

The first argument is the function's slug; the rest are extra files (repo-relative) the function imports.
verify_jwt is kept as the function has it now (a function that does not exist yet is created with it off).
NOTE: this deploys the files in the WORKING TREE, not HEAD - check `git status` / `git diff -- supabase/` first.
"""
import json
import os
import re
import sys
import urllib.request
import uuid

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')
ref, token = env["PROJECT_REF"], env["ACCESS_TOKEN"]
slug = sys.argv[1]
rels = [f"supabase/functions/{slug}/index.ts"] + sys.argv[2:]
API = f"https://api.supabase.com/v1/projects/{ref}/functions"
HEAD = {"Authorization": "Bearer " + token, "User-Agent": "curl/8"}


def call(url, data=None, headers=None, method="GET", missing_ok=False):
    req = urllib.request.Request(url, data=data, method=method, headers={**HEAD, **(headers or {})})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=120).read() or "null")
    except urllib.error.HTTPError as e:
        if missing_ok and e.code == 404:
            return {}
        print(e.code, e.read().decode()[:3000])
        sys.exit(1)


# A function that does not exist yet is created with verify_jwt off (every function here checks the caller itself).
cur = call(f"{API}/{slug}", missing_ok=True)
print("current:", {k: cur.get(k) for k in ("version", "verify_jwt", "status")})
meta = {"entrypoint_path": rels[0], "name": slug, "verify_jwt": bool(cur.get("verify_jwt"))}
boundary = uuid.uuid4().hex
parts = [(f'--{boundary}\r\nContent-Disposition: form-data; name="metadata"\r\n\r\n' + json.dumps(meta) + "\r\n").encode()]
for rel in rels:
    body = open(os.path.join(ROOT, rel), "rb").read()
    parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{rel}"\r\nContent-Type: application/octet-stream\r\n\r\n').encode() + body + b"\r\n")
parts.append(f"--{boundary}--\r\n".encode())
out = call(f"{API}/deploy?slug={slug}", b"".join(parts), {"Content-Type": "multipart/form-data; boundary=" + boundary}, "POST")
print("deployed:", {k: out.get(k) for k in ("version", "verify_jwt", "status")})
