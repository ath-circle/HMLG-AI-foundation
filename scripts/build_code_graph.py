"""Build a dependency graph of the app: web pages -> shared assets -> edge functions -> database objects.

Static scan only (regexes over the source), no network.

    python scripts/build_code_graph.py              -> reports/code-graph.html (open it in a browser; not committed)
    python scripts/build_code_graph.py out.json     -> just the graph data as JSON

The HTML is scripts/code_graph_template.html with the data written into it; it loads d3 from cdnjs, so it needs internet.

Node groups:
  page      web/**/*.html (guides and test copies included only if real pages link them)
  asset     web/**/*.js / *.css used by pages
  function  supabase/functions/<name>
  shared    supabase/functions/_shared/*.ts
  table / view / rpc   objects created in sql/NN_*.sql (latest definition wins; dropped ones skipped)

Edge kinds: uses (page->asset, asset->asset), links (page->page nav), invokes (->function),
            reads (->table/view), calls (->rpc), touches (rpc->table/view, from the function body),
            imports (function->shared)
"""
import json
import re
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
FUNCS = ROOT / "supabase" / "functions"
SQL = ROOT / "sql"

IDENT = r"(?:public\.)?\"?([a-z_][a-z0-9_]*)\"?"


# ---------------------------------------------------------------- database
def sql_files():
    files = []
    for p in SQL.glob("*.sql"):
        m = re.match(r"(\d+)", p.name)
        if m:
            files.append((int(m.group(1)), p.name, p))
    return [p for _, _, p in sorted(files)]


CREATE_RE = re.compile(
    r"create\s+(?:or\s+replace\s+)?(?:unlogged\s+)?(table|materialized\s+view|view|function)\s+"
    r"(?:if\s+not\s+exists\s+)?" + IDENT,
    re.I,
)
DROP_RE = re.compile(
    r"drop\s+(table|materialized\s+view|view|function)\s+(?:if\s+exists\s+)?" + IDENT, re.I
)
RENAME_RE = re.compile(r"alter\s+(table|view)\s+(?:if\s+exists\s+)?" + IDENT + r"\s+rename\s+to\s+" + IDENT, re.I)
COMMENT_RE = re.compile(r"--[^\n]*")


def scan_db():
    objs = {}  # name -> {kind, file, body, alive}
    for path in sql_files():
        text = COMMENT_RE.sub("", path.read_text(encoding="utf-8", errors="replace"))
        events = []
        for m in CREATE_RE.finditer(text):
            events.append((m.start(), "create", m))
        for m in DROP_RE.finditer(text):
            events.append((m.start(), "drop", m))
        for m in RENAME_RE.finditer(text):
            events.append((m.start(), "rename", m))
        for pos, ev, m in sorted(events, key=lambda e: e[0]):
            if ev == "create":
                kind = m.group(1).lower()
                kind = "view" if "view" in kind else ("rpc" if kind == "function" else "table")
                name = m.group(2).lower()
                body = ""
                if kind in ("rpc", "view"):
                    # function body / view query: up to the next statement-level create (rough but fine)
                    nxt = CREATE_RE.search(text, m.end())
                    body = text[m.end(): nxt.start() if nxt else len(text)]
                prev = objs.get(name, {})
                objs[name] = {
                    "kind": kind,
                    "file": path.name,
                    "first": prev.get("first", path.name),
                    "body": body or prev.get("body", ""),
                    "alive": True,
                }
            elif ev == "drop":
                name = m.group(2).lower()
                if name in objs:
                    objs[name]["alive"] = False
            else:
                old, new = m.group(2).lower(), m.group(3).lower()
                if old in objs:
                    objs[new] = dict(objs.pop(old), file=path.name)
    return {k: v for k, v in objs.items() if v["alive"]}


# ---------------------------------------------------------------- code scanning
INVOKE_RE = re.compile(r"functions\.invoke\(\s*['\"`]([a-z0-9_-]+)|functions/v1/([a-z0-9_-]+)")
# Any call-ish use of a quoted identifier in a DB context. Filtered against known DB names afterwards.
DB_CALL_RE = re.compile(
    r"\b(from|rpc|callRpc|sbRpc|sbTable|get|restGet|restPost|pg|fetchAllRows|rest|table|select)\(\s*['\"`]/?([a-z_][a-z0-9_]*)"
)
REST_RE = re.compile(r"rest/v1/(rpc/)?([a-z_][a-z0-9_]*)")
SCRIPT_RE = re.compile(r"<script[^>]*\bsrc=[\"']([^\"'?#]+)")
CSS_RE = re.compile(r"<link[^>]*\bhref=[\"']([^\"'?#]+\.css)")
IMPORT_RE = re.compile(r"(?:import\s[^'\"]*?from\s*|import\s*\(\s*|import\s+)['\"]([^'\"]+)['\"]")
HREF_RE = re.compile(r"href=[\"']([^\"'#?]+)")


def resolve_web(ref: str, base: Path):
    if ref.startswith(("http:", "https:", "//", "data:", "mailto:", "javascript:")):
        return None
    p = (WEB / ref.lstrip("/")) if ref.startswith("/") else (base.parent / ref)
    try:
        p = p.resolve()
    except OSError:
        return None
    if p.is_dir() or not p.suffix:
        p = p / "index.html" if (p / "index.html").exists() else p.with_suffix(".html")
    if p.exists() and WEB.resolve() in p.parents:
        return p
    return None


def rel(p: Path):
    return p.resolve().relative_to(ROOT.resolve()).as_posix()


def db_refs(text, db):
    out = set()
    for m in DB_CALL_RE.finditer(text):
        n = m.group(2).lower()
        if n in db:
            out.add(n)
    for m in REST_RE.finditer(text):
        n = m.group(2).lower()
        if n in db:
            out.add(n)
    return out


def main():
    out_path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "reports" / "code-graph.html"
    db = scan_db()
    nodes, edges = {}, set()

    def node(nid, group, **extra):
        nodes.setdefault(nid, {"id": nid, "group": group, **extra})

    def edge(a, b, kind):
        if a != b:
            edges.add((a, b, kind))

    def db_edge(src, name):
        o = db[name]
        nid = f"db:{name}"
        node(nid, o["kind"], label=name, file=o["file"], first=o["first"])
        edge(src, nid, "calls" if o["kind"] == "rpc" else "reads")

    # edge functions
    fn_names = set()
    for d in sorted(FUNCS.iterdir()):
        if not d.is_dir():
            continue
        if d.name == "_shared":
            for f in d.glob("*.ts"):
                node(f"shared:{f.name}", "shared", label=f"_shared/{f.name}", file=rel(f))
            continue
        idx = d / "index.ts"
        if not idx.exists():
            continue
        fn_names.add(d.name)
        text = idx.read_text(encoding="utf-8", errors="replace")
        nid = f"fn:{d.name}"
        node(nid, "function", label=d.name, file=rel(idx), loc=text.count("\n") + 1)
        for m in IMPORT_RE.finditer(text):
            if "_shared/" in m.group(1):
                edge(nid, f"shared:{m.group(1).split('/')[-1]}", "imports")
        for m in INVOKE_RE.finditer(text):
            t = m.group(1) or m.group(2)
            if t in fn_names or (FUNCS / t).is_dir():
                edge(nid, f"fn:{t}", "invokes")
        for n in db_refs(text, db):
            db_edge(nid, n)

    # web pages + assets
    pages = [p for p in WEB.rglob("*.html") if not p.name.startswith("_t_") and "_dev" not in p.parts]
    seen_assets = set()

    def scan_code(path: Path, nid: str):
        text = path.read_text(encoding="utf-8", errors="replace")
        for m in INVOKE_RE.finditer(text):
            t = m.group(1) or m.group(2)
            if (FUNCS / t).is_dir():
                node(f"fn:{t}", "function", label=t)
                edge(nid, f"fn:{t}", "invokes")
        for n in db_refs(text, db):
            db_edge(nid, n)
        refs = [m.group(1) for m in IMPORT_RE.finditer(text)]
        if path.suffix == ".html":
            refs += [m.group(1) for m in SCRIPT_RE.finditer(text)]
            refs += [m.group(1) for m in CSS_RE.finditer(text)]
        for r in refs:
            tgt = resolve_web(r, path)
            if tgt and tgt.suffix in (".js", ".css", ".mjs"):
                aid = f"web:{rel(tgt)}"
                node(aid, "asset", label=rel(tgt)[4:], file=rel(tgt))
                edge(nid, aid, "uses")
                if tgt not in seen_assets:
                    seen_assets.add(tgt)
                    scan_code(tgt, aid)
        return text

    for p in sorted(pages):
        nid = f"web:{rel(p)}"
        label = rel(p)[4:]
        node(nid, "guide" if p.name == "guide.html" else "page", label=label, file=rel(p))
        text = scan_code(p, nid)
        for m in HREF_RE.finditer(text):
            tgt = resolve_web(m.group(1), p)
            if tgt and tgt.suffix == ".html" and tgt != p.resolve() and not tgt.name.startswith("_t_"):
                edge(nid, f"web:{rel(tgt)}", "links")

    # rpc / view bodies -> tables and views they touch
    used_db = {n[3:] for n in nodes if n.startswith("db:")}
    frontier = list(used_db)
    while frontier:
        name = frontier.pop()
        body = db[name]["body"]
        if not body:
            continue
        for other in db:
            if other == name or db[other]["kind"] == "rpc" and other not in body:
                continue
            if re.search(r"\b" + re.escape(other) + r"\b", body):
                kind = db[other]["kind"]
                if kind == "rpc" and not re.search(r"\b" + re.escape(other) + r"\s*\(", body):
                    continue
                if f"db:{other}" not in nodes:
                    o = db[other]
                    node(f"db:{other}", kind, label=other, file=o["file"], first=o["first"])
                    frontier.append(other)
                edge(f"db:{name}", f"db:{other}", "touches")

    # drop trigger/utility helpers that only clutter (generic names)
    noise = {"db:set_updated_at", "db:current_role_is", "db:guard_active_config"}
    nodes = {k: v for k, v in nodes.items() if k not in noise}
    edge_list = [
        {"source": a, "target": b, "kind": k} for a, b, k in sorted(edges) if a in nodes and b in nodes
    ]
    data = {
        "nodes": list(nodes.values()),
        "edges": edge_list,
        "stats": {
            "db_objects_total": len(db),
        },
        "built": date.today().isoformat(),
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if out_path.suffix == ".json":
        out_path.write_text(json.dumps(data, indent=1), encoding="utf-8")
    else:
        # "</" escaped so no name can close the <script> block the data sits in
        blob = json.dumps(data, separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/")
        template = (ROOT / "scripts" / "code_graph_template.html").read_text(encoding="utf-8")
        out_path.write_text(template.replace("__CODE_GRAPH_DATA__", blob), encoding="utf-8")
    from collections import Counter

    print(out_path, len(nodes), "nodes", len(edge_list), "edges")
    print(Counter(n["group"] for n in nodes.values()))
    print(Counter(e["kind"] for e in edge_list))


if __name__ == "__main__":
    main()
