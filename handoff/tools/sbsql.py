"""sbsql.py - run SQL against the project's Postgres through the Supabase Management API (no CLI, no 8-second limit).

  python handoff/tools/sbsql.py "select count(*) from product_info_master"
  python handoff/tools/sbsql.py --file sql/178_drop_prompt_assistant.sql
  echo "select 1" | python handoff/tools/sbsql.py -

Reads PROJECT_REF and ACCESS_TOKEN from the repo's .env (never printed). Prints the JSON result; on an error prints the
HTTP status and the database's message (which names the failing statement and line - read it, it is usually precise).

Notes
- One call = one transaction; several statements in one call are fine. A `do $$ ... raise exception ... $$` block is the
  way to rehearse a change: the exception message comes back as the result and everything is rolled back.
- The Management API needs a User-Agent header (curl/8 works); without it some calls are refused.
- Do not print, log or paste ACCESS_TOKEN or any key. SQL text is fine.
- Large results: select only what you need (the response is JSON in memory).
"""
import json
import os
import re
import sys
import urllib.error
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
env = {}
for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
    m = re.match(r"^([A-Z0-9_]+)=(.*)$", line.strip())
    if m:
        env[m.group(1)] = m.group(2).strip().strip('"')


def run(query: str):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{env['PROJECT_REF']}/database/query",
        data=json.dumps({"query": query}).encode(), method="POST",
        headers={"Authorization": "Bearer " + env["ACCESS_TOKEN"], "Content-Type": "application/json", "User-Agent": "curl/8"})
    try:
        return json.loads(urllib.request.urlopen(req, timeout=300).read())
    except urllib.error.HTTPError as e:
        return {"HTTP_ERROR": e.code, "body": e.read().decode()[:4000]}


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    if args[0] == "--file":
        text = open(args[1], encoding="utf-8").read()
    elif args[0] == "-":
        text = sys.stdin.read()
    else:
        text = " ".join(args)
    print(json.dumps(run(text), ensure_ascii=False, indent=1, default=str))
