// Local dev server for the Prompt Assistant page. Touches nothing real.
//
//   node scripts/prompt-assistant/dev_server.mjs [port]        (default 8533)
//   open http://localhost:8533/prompt-assistant/?dev=1            (as the fake admin)
//        http://localhost:8533/prompt-assistant/?dev=1&as=tok-editor   (as a fake editor: gets the admin-only notice)
//        http://localhost:8533/prompt-assistant/guide?dev=1           (the guide)
//
// Serves web/ and answers POST /functions/v1/prompt-assistant with the REAL request handler of the Edge
// Function, running against a fake Airtable + Supabase seeded from airtable-backup/ (see fakes.mjs).
// State lives in memory; restart (or POST /__dev/reset) to start over.
//
//   GET  /__dev/state     what the fake Airtable / Supabase hold now (rows, options, documents, live versions)
//   POST /__dev/reset     start over
//   POST /__dev/config    { schemaToken: bool, lockedFields: ["Call 1 Photo"], pageSize: 3, latencyMs: 0 }
//                         schemaToken: whether AIRTABLE_SCHEMA_TOKEN is configured (can the page create new
//                         Marketplace options?), lockedFields: Airtable fields the token may not write
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../../supabase/functions/prompt-assistant/handler.ts";
import { FakeWorld, readBackup } from "./fakes.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB = path.join(ROOT, "web");
const PORT = Number(process.argv[2] ?? 8533);
const backup = readBackup(ROOT);

let world, cfg;
function reset() {
  world = new FakeWorld({ backup });
  cfg = { schemaToken: false, latencyMs: 0 };
}
reset();

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };

const readBody = (req) => new Promise((ok) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => ok(b)); });
const sendJson = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

function state() {
  const pm = world.table("Prompt Manager");
  const opt = (t) => world.table(t).meta.fields.find((f) => f.name === "Marketplace").options.choices.map((c) => c.name);
  return {
    promptManager: pm.records.map((r) => ({
      id: r.id, code: r.fields["Prompt Code"], name: r.fields["Prompt Name"], marketplace: r.fields["Marketplace"], publish: r.fields["Publish"] ?? false,
      liveStatus: r.fields["Live Status"], system1: String(r.fields["Call 1 System Prompt"] ?? "").slice(0, 80),
    })),
    options: { "Prompt Manager": opt("Prompt Manager"), "Generation Items": opt("Generation Items"), Batches: opt("Batches") },
    generationItems: world.table("Generation Items").records.length, batches: world.table("Batches").records.length,
    docs: [...world.docs.values()].map((d) => ({ kind: d.kind, key: d.key, rev: d.rev, by: d.updatedBy })),
    active: world.active, config: { ...cfg, lockedFields: [...world.lockedFields] }, calls: world.calls.length,
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/functions/v1/prompt-assistant") {
      const body = req.method === "POST" ? await readBody(req) : undefined;
      if (cfg.latencyMs) await new Promise((r) => setTimeout(r, cfg.latencyMs));
      const request = new Request("http://localhost" + url.pathname, { method: req.method, headers: { authorization: req.headers.authorization ?? "", "content-type": "application/json" }, body });
      const out = await handle(request, { env: (k) => (k === "AIRTABLE_SCHEMA_TOKEN" ? (cfg.schemaToken ? "at-schema" : undefined) : world.env[k]), fetch: world.fetch });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(await out.text());
      return;
    }
    if (url.pathname === "/__dev/state") return sendJson(res, 200, state());
    if (url.pathname === "/__dev/reset" && req.method === "POST") { reset(); return sendJson(res, 200, { ok: true }); }
    if (url.pathname === "/__dev/config" && req.method === "POST") {
      const c = JSON.parse((await readBody(req)) || "{}");
      if ("schemaToken" in c) cfg.schemaToken = !!c.schemaToken;
      if ("latencyMs" in c) cfg.latencyMs = Number(c.latencyMs) || 0;
      if ("pageSize" in c) world.pageSize = Number(c.pageSize) || 100;
      if ("lockedFields" in c) world.lockedFields = new Set(c.lockedFields);
      return sendJson(res, 200, state().config);
    }
    // static files from web/
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith("/")) rel += "index.html";
    let file = path.normalize(path.join(WEB, rel));
    if (!file.startsWith(WEB)) { res.writeHead(403); return res.end("forbidden"); }
    if (!fs.existsSync(file) && fs.existsSync(file + ".html")) file += ".html";   // Cloudflare Pages serves /x/guide for guide.html
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) { res.writeHead(302, { location: url.pathname + "/" + url.search }); return res.end(); }
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    sendJson(res, 500, { error: String(e && e.message || e) });
  }
});
server.listen(PORT, () => console.log(`Prompt Assistant dev server: http://localhost:${PORT}/prompt-assistant/?dev=1  (fake Airtable + Supabase, nothing real is touched)`));
