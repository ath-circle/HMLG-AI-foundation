// =============================================================
// scripts/prompt-assistant/harness.mjs · run the page's scripts in Node.
//
// The page is plain scripts sharing one global scope. This loads the same files, in the same order, into a
// `vm` context with a "black hole" DOM (every element accepts anything and records what was assigned to it),
// and wires the page's API to the REAL Edge Function handler running against the fake Airtable + Supabase.
// So a test can click through the page's own functions (open a push, run it, delete a prompt...) and look at
// what ended up in the fake Airtable / Supabase, and every render function really runs (a typo in a template
// string shows up as an exception).
//
//   const X = await bootClient({ world });   // X.anyTopLevelNameOfThePage
//   X.S, X.toAirtable(T), await X.runPush() ...
// =============================================================
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handle } from "../../supabase/functions/prompt-assistant/handler.ts";
import { FakeWorld, readBackup } from "./fakes.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const JS_DIR = path.join(ROOT, "web/prompt-assistant/js");
// keep in step with FILES in web/prompt-assistant/boot.js
export const CLIENT_FILES = [
  "00-util", "01-i18n", "05-data", "10-model", "25-schema", "20-limits", "26-refactor", "27-blocks", "28-fields",
  "29-store", "30-checks", "40-render", "50-modals", "60-actions", "70-flows", "80-tour", "85-readonly",
];
let _backup = null;
export const backup = () => (_backup ??= readBackup(ROOT));

// an element that swallows everything and remembers what was assigned to it
function makeDom() {
  const els = new Map();
  const make = () => {
    const own = {};
    return new Proxy(function () {}, {
      get(_t, k) {
        if (k === Symbol.toPrimitive) return () => "";
        if (k === "then") return undefined;
        if (k in own) return own[k];
        if (k === "length") return 0;
        if (k === "dataset") return (own.dataset ??= {});
        if (k === "style") return (own.style ??= {});
        if (k === "classList") return { add() {}, remove() {}, toggle() {}, contains: () => false };
        if (k === "querySelectorAll" || k === "getElementsByTagName") return () => [];
        if (k === "value") return own.value ?? "";
        if (k === "checked" || k === "disabled" || k === "hidden") return false;
        return make();
      },
      set(_t, k, v) { own[k] = v; return true; },
      apply() { return make(); },
    });
  };
  const get = (sel) => { if (!els.has(sel)) els.set(sel, make()); return els.get(sel); };
  const document = {
    addEventListener() {}, querySelector: get, getElementById: (id) => get("#" + id), querySelectorAll: () => [],
    createElement: () => make(), documentElement: make(), body: make(), head: make(), visibilityState: "visible",
  };
  const window = { addEventListener() {}, matchMedia: () => ({ matches: false }) };
  return { document, window, get, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } };
}

export async function bootClient({ world, token = "tok-admin", env, load = true, fetch: fetchOverride } = {}) {
  world ??= new FakeWorld({ backup: backup() });
  const dom = makeDom();
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, document: dom.document, window: dom.window,
    localStorage: dom.localStorage, navigator: {}, location: { search: "", pathname: "/prompt-assistant/", hostname: "localhost" },
    crypto: globalThis.crypto, TextEncoder, URL,
  };
  const ctx = vm.createContext(sandbox);
  for (const f of CLIENT_FILES) vm.runInContext(fs.readFileSync(path.join(JS_DIR, f + ".js"), "utf8"), ctx, { filename: f + ".js" });
  // any top-level name of the page, looked up when asked for (so `let` bindings are always current)
  const own = {};
  const X = new Proxy(own, { get: (t, k) => (k in t ? t[k] : k === "then" ? undefined : vm.runInContext(String(k), ctx)) });
  const envOf = env ?? world.env;
  const lookup = typeof envOf === "function" ? envOf : (k) => envOf[k];
  X.API.transport = async (body) => {
    const req = new Request("https://x.test/functions/v1/prompt-assistant", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
    const res = await handle(req, { env: lookup, fetch: fetchOverride ?? world.fetch });
    const json = await res.json();
    if (!res.ok) throw new X.ApiError(res.status, json);
    return json;
  };
  const api = {
    X, world, dom, ctx,
    // everything the server sends at start-up (what boot.js passes to startApp)
    bootPayload: () => X.API.call("load"),
    // like opening the page: load everything from the (fake) server
    async open() { const boot = await X.API.call("load"); X.loadWorkspace(boot); X.S.status = "ready"; X.S.sb.auto = false; return boot; },
  };
  if (load) await api.open();
  return Object.assign(own, { __h: api }) && X;
}
