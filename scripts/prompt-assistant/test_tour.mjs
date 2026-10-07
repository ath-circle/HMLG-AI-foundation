// Admin only, the guided tour and the guide page.
//   node scripts/prompt-assistant/test_tour.mjs
//
//   - who gets in: the page's own start-up against the real Edge Function handler (an editor and a disabled admin
//     get the admin-only notice, nobody else's data), boot.js's role check and the home page's tile logic (both
//     are lifted out of the real files and run against a fake Supabase)
//   - the tour: every step's target really is on the page the page renders, for every real prompt; each step's
//     enter() leaves the page the way the tour found it; texts exist in both languages
//   - the guide page: the rail links, the admin gate
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { bootClient, CLIENT_FILES, ROOT } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: admin only, tour, guide");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/* ------------------------------------------------------------------ a tiny HTML tree + selector matcher
   Enough to ask "is there an element for this selector in what the page rendered?" without a browser or a
   dependency. Selectors: tag, #id, .class, [attr] / [attr="v"], compounds of those, descendant (space), comma lists. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
function parseHtml(html, root = { tag: "#root", attrs: {}, children: [], parent: null }) {
  let cur = root;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'=<>\/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith("<!--")) continue;
    if (m[1]) {
      let n = cur;
      while (n && n.tag !== m[1].toLowerCase()) n = n.parent;
      if (n && n.parent) cur = n.parent;
      continue;
    }
    const attrs = {};
    for (const a of m[3].matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) attrs[a[1]] = a[2] ?? a[3] ?? a[4] ?? "";
    const node = { tag: m[2].toLowerCase(), attrs, children: [], parent: cur };
    cur.children.push(node);
    if (!VOID.has(node.tag) && !m[4]) cur = node;
  }
  return root;
}
function compound(s) {
  const c = { tag: null, id: null, classes: [], attrs: [] };
  for (let rest = s, m; rest; rest = rest.slice(m[0].length)) {
    if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) c.tag = m[0].toLowerCase();
    else if ((m = /^#([\w-]+)/.exec(rest))) c.id = m[1];
    else if ((m = /^\.([\w-]+)/.exec(rest))) c.classes.push(m[1]);
    else if ((m = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) c.attrs.push([m[1], m[2]]);
    else throw new Error("this test's selector matcher does not know: " + s);
  }
  return c;
}
const isNode = (n, c) => (!c.tag || n.tag === c.tag) && (!c.id || n.attrs.id === c.id)
  && c.classes.every((k) => (n.attrs.class || "").split(/\s+/).includes(k))
  && c.attrs.every(([k, v]) => k in n.attrs && (v === undefined || n.attrs[k] === v));
function queryAll(root, selector) {
  const chains = selector.split(",").map((p) => p.trim().split(/\s+/).map(compound));
  const out = [];
  const walk = (n, anc) => {
    for (const ch of n.children) {
      if (chains.some((chain) => {
        if (!isNode(ch, chain[chain.length - 1])) return false;
        let i = chain.length - 2;
        for (let a = anc.length - 1; a >= 0 && i >= 0; a--) if (isNode(anc[a], chain[i])) i--;
        return i < 0;
      })) out.push(ch);
      walk(ch, [...anc, ch]);
    }
  };
  walk(root, []);
  return out;
}
// the page as the person would see it: index.html's own markup with what the page rendered into the three panes
function pageDoc(X) {
  const tree = parseHtml(read("web/prompt-assistant/index.html"));
  for (const id of ["rail", "main", "side"]) {
    const el = queryAll(tree, "#" + id)[0];
    el.children = [];
    parseHtml(String(X.__h.dom.get("#" + id).innerHTML ?? ""), el);
  }
  return tree;
}
{
  const t = parseHtml('<div id="a" class="x y"><p>hi</p><section data-sec="c1.system"><div class="cell-h"><input type="checkbox" checked><button data-act="go">go</button></div></section></div><svg><path d="m1 1"/></svg><div class="z"></div>');
  T.section("the test's own HTML matcher");
  T.eq(queryAll(t, "#a section .cell-h").length, 1, "descendant chain");
  T.eq(queryAll(t, ".x.y p").length, 1, "two classes on one element");
  T.eq(queryAll(t, "#a .x").length, 0, "an element is not its own descendant");
  T.eq(queryAll(t, '[data-sec="c1.system"] .cell-h').length, 1, "attribute + descendant");
  T.eq(queryAll(t, '[data-act="nope"], [data-act="go"]').length, 1, "comma list");
  T.eq(queryAll(t, ".z").length, 1, "an element after a self-closing svg path is still a sibling, not a child of the path");
  T.eq(queryAll(t, "#a .z").length, 0, "...and not inside #a");
}

/* ------------------------------------------------------------------ files that must stay in step */
{
  T.section("the page's file list");
  const boot = read("web/prompt-assistant/boot.js");
  const list = /const FILES = \[([\s\S]*?)\];/.exec(boot)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  T.eq(list, CLIENT_FILES, "boot.js FILES and the test harness load the same scripts in the same order");
  for (const f of list) T.ok(fs.existsSync(path.join(ROOT, "web/prompt-assistant/js", f + ".js")), f + ".js exists");
}

/* ------------------------------------------------------------------ who gets in: the server's answer */
{
  T.section("start-up as someone who is not an admin");
  const results = {};
  for (const [name, token] of [["admin", "tok-admin"], ["editor", "tok-editor"], ["disabled admin", "tok-off"], ["nobody", ""]]) {
    const X = await bootClient({ token, load: false });
    let ready = 0;
    X.APP.onReady = () => { ready++; };
    await X.loadAll();
    results[name] = { status: X.S.status, ready, tpls: X.S.tpls.length, main: String(X.__h.dom.get("#main").innerHTML ?? ""), rail: X.__h.dom.get("#rail").innerHTML, side: X.__h.dom.get("#side").innerHTML, fatal: X.S.fatal };
  }
  T.eq(results.admin.status, "ready", "an admin gets the page");
  T.eq(results.admin.ready, 1, "...and the page tells boot.js it is ready (that is when the tour is offered)");
  T.ok(results.admin.tpls > 0, "...with the prompts");
  T.eq(results.editor.status, "ready", "an editor gets the page (read-only)");
  T.ok(results.editor.tpls > 0 && results.editor.ready === 1, "...with the prompts");
  for (const who of ["disabled admin"]) {
    const r = results[who];
    T.eq(r.status, "denied", who + ": the server's 403 NOT_ALLOWED turns into the not-allowed screen");
    T.eq(r.ready, 0, who + ": no tour, no polling");
    T.eq(r.tpls, 0, who + ": no prompts reach the page");
    T.ok(/这个账号不能使用/.test(r.main) && /id="denied"/.test(r.main), who + ": the main pane says so");
    T.ok(!/data-act="(new-open|push-open)"/.test(r.main), who + ": ...and offers no action");
    T.eq([r.rail, r.side], ["", ""], who + ": the list and the panels are empty");
  }
  T.eq(results.nobody.status, "error", "signed out: an error, not the admin-only screen");
  T.ok(/重新登录/.test(results.nobody.fatal), "...that tells the person to sign in again");
}
{
  T.section("read-only mode for editors");
  const ed = await bootClient({ token: "tok-editor", load: false });
  const ad = await bootClient({ token: "tok-admin", load: false });
  for (const X of [ed, ad]) X.startApp(await X.API.call("load"));
  T.ok(ed.S.readOnly === true && ad.S.readOnly === false, "an editor's page is read-only, an admin's is not");
  T.ok(ed.roBlocks("act", "push-go") && ed.roBlocks("act", "cell-add") && ed.roBlocks("act", "del-go") && ed.roBlocks("act", "new-go"), "an editor's page drops the editing and publishing actions");
  T.ok(ed.roBlocks("in", "cell-text") && ed.roBlocks("ch", "cell-enable"), "...and typing / ticking into a prompt");
  T.ok(!ed.roBlocks("act", "pick") && !ed.roBlocks("act", "stage") && !ed.roBlocks("act", "tour") && !ed.roBlocks("in", "rail-q"), "...but not moving around, the tour or the search box");
  T.ok(!ad.roBlocks("act", "push-go") && !ad.roBlocks("in", "cell-text"), "an admin's page drops nothing");
  // every action the page defines is either on the view list or dropped: the view list must name real actions
  T.ok([...ed.VIEW_ACT].every((k) => k in ed.ACT), "every name on the view list is a real action");
  let called = 0;
  ed.API.call = async () => { called++; return {}; };
  await ed.sbFlush();
  ed.sbTouch();
  T.eq(called, 0, "an editor's page never calls save");
}
{
  T.section("the admin-only screen names the account");
  const X = await bootClient({ token: "tok-editor", load: false });
  X.S.who = "someone@example.com";
  X.S.status = "denied";
  X.renderAll();
  const html = String(X.__h.dom.get("#main").innerHTML);
  T.ok(html.includes("someone@example.com") && html.includes('href="/"'), "it shows which account is signed in and a way back to the home page");
  X.S.who = "<b>x</b>";
  X.renderAll();
  T.ok(!String(X.__h.dom.get("#main").innerHTML).includes("<b>x</b>"), "...escaped");
}

/* ------------------------------------------------------------------ boot.js: the role check before the page loads */
{
  T.section("boot.js: roleOf");
  const src = read("web/prompt-assistant/boot.js");
  const start = src.indexOf("async function roleOf");
  const body = src.slice(start, src.indexOf("\n}\n", start) + 2);
  T.ok(start > 0 && body.length > 60, "found roleOf in boot.js");
  const roleOf = new Function(body + "\nreturn roleOf;")();
  const sbWith = (row, error, boom) => ({ from: (t) => { if (t !== "app_users") throw new Error("reads " + t); return { select: () => ({ eq: (c, v) => ({ maybeSingle: async () => { if (boom) throw new Error("network"); return { data: row, error }; } }) }) }; } });
  const session = { user: { id: "u1" } };
  T.eq(await roleOf(sbWith({ role: "admin", active: true }), session), "allowed", "an active admin");
  T.eq(await roleOf(sbWith({ role: "editor", active: true }), session), "allowed", "an editor (may open the page, read-only)");
  T.eq(await roleOf(sbWith({ role: "reviewer", active: true }), session), "denied", "a reviewer (may not)");
  T.eq(await roleOf(sbWith({ role: "admin", active: false }), session), "denied", "a disabled admin");
  T.eq(await roleOf(sbWith(null), session), "denied", "signed in but not in app_users at all");
  T.eq(await roleOf(sbWith(null, { message: "rls" }), session), "unknown", "a query error: leave it to the server (which checks again)");
  T.eq(await roleOf(sbWith(null, null, true), session), "unknown", "the network failing: same");
}

/* ------------------------------------------------------------------ home page: who sees the tile */
{
  T.section("home page: the Prompt Assistant tile");
  const html = read("web/index.html").replace(/\r\n/g, "\n");   // Git checks files out with CRLF on Windows; the slice below looks for "\n}\n"
  T.ok(/<a class="app-card hidden" id="paCard" href="\/prompt-assistant\/">/.test(html), "the tile is in the markup but hidden until an admin is confirmed");
  T.ok(/<div class="app-card disabled hidden" id="wgCard" aria-disabled="true">/.test(html) && !/href="\/wholesale-generator"/.test(html), "the Wholesale Generator tile is hidden the same way (editors and admins only), and for now is an In progress tile with no link");
  T.ok(/<a class="app-card hidden" id="ciCard" href="\/listing-generator\?tab=content">/.test(html), "the Content Import / Export tile is hidden the same way and opens that tab of the Listing Generator");
  const from = html.indexOf("const adminCards");
  const to = html.indexOf("\n}\n", html.indexOf("async function refreshAdminTools")) + 2;
  T.ok(from > 0 && to > from, "found the tile logic in index.html");
  const classes = new Set(["app-card", "hidden"]);
  const card = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  let roles = {}, delay = {};
  const sb = { from: () => ({ select: () => ({ eq: (_c, uid) => ({ maybeSingle: async () => { await new Promise((r) => setTimeout(r, delay[uid] ?? 0)); if (roles[uid] === "boom") throw new Error("net"); return { data: roles[uid] ?? null }; } }) }) }) };
  const ctx = vm.createContext({ sb, document: { getElementById: (id) => (id === "paCard" || id === "wgCard" || id === "ciCard" ? card : null) }, setTimeout });
  vm.runInContext(html.slice(from, to), ctx);
  const refresh = (s) => vm.runInContext("refreshAdminTools", ctx)(s);
  const shown = () => !classes.has("hidden");
  const user = (id) => ({ user: { id } });
  roles = { a: { role: "admin", active: true }, e: { role: "editor", active: true }, d: { role: "admin", active: false }, x: "boom" };

  await refresh(user("a"));
  T.ok(shown(), "an active admin sees it");
  await refresh(null);
  T.ok(!shown(), "signed out: gone");
  await refresh(user("e"));
  T.ok(shown(), "an editor sees it too (read-only inside)");
  roles.r = { role: "reviewer", active: true };
  await refresh(user("r"));
  T.ok(!shown(), "a reviewer does not see it");
  await refresh(user("d"));
  T.ok(!shown(), "a disabled admin does not see it");
  await refresh(user("x"));
  T.ok(!shown(), "a failed role lookup leaves it hidden");
  await refresh(user("nobody"));
  T.ok(!shown(), "someone without an app_users row does not see it");

  await refresh(user("a"));
  delay = { a: 40 };
  const p = refresh(user("a"));     // the same admin's token is refreshed: must not flicker
  T.ok(shown(), "the same admin's session refreshing does not hide it while the check runs");
  await p;
  T.ok(shown(), "...and it is still there afterwards");

  // an old answer must not overwrite a newer one: admin 'a' is slow, then an editor signs in
  await refresh(null);
  delay = { a: 60, d: 0 };
  const slowAdmin = refresh(user("a"));
  const editor = refresh(user("d"));
  await Promise.all([slowAdmin, editor]);
  T.ok(!shown(), "a slow answer for the previous user cannot show the tile to the user who signed in after");
  delay = { a: 0, d: 60 };
  await refresh(user("a"));
  const slowEditor = refresh(user("d"));
  const admin = refresh(user("a"));
  await Promise.all([slowEditor, admin]);
  T.ok(shown(), "...and the other way round");
  T.ok(/applyGate/.test(html) && /setTimeout\(\(\) => refreshAdminTools\(who\), 0\)/.test(html), "it runs after the auth listener has returned (supabase-js holds its lock inside it)");
}

/* ------------------------------------------------------------------ the page's header */
{
  T.section("page header");
  const html = read("web/prompt-assistant/index.html");
  const tree = parseHtml(html);
  T.eq(queryAll(tree, '#guidelink[href="/prompt-assistant/guide"]').length, 1, "a link to the guide");
  T.eq(queryAll(tree, '#tourbtn[data-act="tour"][hidden]').length, 1, "a tour button, hidden until the tour is loaded");
  T.ok(fs.existsSync(path.join(ROOT, "web/prompt-assistant/guide.html")), "guide.html exists");
}

/* ------------------------------------------------------------------ the tour */
{
  T.section("tour: steps");
  const X = await bootClient();
  const steps = X.TOUR_STEPS;
  T.ok(steps.length >= 15, "there are " + steps.length + " steps");
  const bad = steps.filter((s) => !(s.title && s.title.zh && s.title.en && s.body && s.body.zh && s.body.en && s.section && typeof s.enter === "function" && (typeof s.target === "string")));
  T.eq(bad.map((s) => s.title && s.title.en), [], "every step has a selector target, an enter(), a section and its title and body in both languages");
  T.ok(steps.every((s) => s.body.zh !== s.body.en), "the two languages are really different texts");
  const runs = [...new Set(steps.map((s) => s.section))].map((sec) => steps.map((s, i) => (s.section === sec ? i : -1)).filter((i) => i >= 0));
  T.ok(runs.every((a) => a[a.length - 1] - a[0] === a.length - 1), "each section is one consecutive run (the engine counts Step n / m per run)");
  T.ok(steps.every((s) => { try { s.target.split(",").forEach((p) => p.trim().split(/\s+/).forEach(compound)); return true; } catch { return false; } }), "every selector uses only simple parts");
  T.eq(new Set(steps.map((s) => s.title.en)).size, steps.length, "titles are unique (the engine and this test look a step up by it)");
  for (const s of steps) {
    const html = s.body.zh + s.body.en;
    T.ok((html.match(/<(p|ul|li|b|code)>/g) || []).length === (html.match(/<\/(p|ul|li|b|code)>/g) || []).length, "balanced tags: " + s.title.en);
  }
}
{
  T.section("tour: every step finds its target, on every real prompt");
  const X = await bootClient();
  const steps = X.TOUR_STEPS;
  const everFound = new Map(steps.map((s) => [s.title.en, 0]));
  for (const t of X.S.tpls) {
    X.S.sel = t.id; X.S.stage = "c1"; X.S.side = "preview"; X.S.pvStage = null; X.S.railOpen = false;
    X.S.closed = new Set(); X.S.open = new Set(t.c1.system[0] ? [t.c1.system[0].id] : []);
    X.renderAll();
    const missing = [];
    for (const s of steps) {
      s.enter();
      if (queryAll(pageDoc(X), s.target).length) everFound.set(s.title.en, everFound.get(s.title.en) + 1);
      else missing.push(s.title.en);
    }
    const canFork = X.isProd(t.marketplace) || (t.forkedFrom && X.byId(t.forkedFrom));
    const expected = [];
    if (t.calls === 1) expected.push("Call 1 output → Call 2");
    if (!canFork) expected.push("Testing: fork and promote");
    T.eq(missing, expected, t.name + " (" + t.calls + " call, " + (X.isProd(t.marketplace) ? "production" : "test") + "): only the steps that do not apply are skipped");
    if (t.code === 10) T.eq(missing, [], "...and on the main two-call production prompt not a single step is skipped");
  }
  for (const [title, n] of everFound) T.ok(n > 0, "step is reachable on at least one real prompt: " + title);
}
{
  T.section("tour: it leaves the page the way it found it");
  const X = await bootClient();
  const S = X.S;
  const wf = S.tpls.find((t) => t.code === 10);
  S.sel = wf.id; S.stage = "c1"; S.side = "diff"; S.pvStage = null; S.railOpen = false;
  S.closed = new Set(["c1.wl"]); S.open = new Set();
  X.renderAll();
  const snap = () => JSON.stringify({ sel: S.sel, stage: S.stage, side: S.side, pv: S.pvStage, rail: S.railOpen, open: [...S.open].sort(), closed: [...S.closed].sort() });
  const before = snap();
  X.tourBegin();
  const seen = new Set();
  for (const s of X.TOUR_STEPS) { s.enter(); seen.add(S.stage + "/" + S.side + "/" + (S.closed.has("c1.contract") ? "closed" : "open")); }
  T.ok([...seen].some((k) => k.startsWith("c2/")) && [...seen].some((k) => /\/checks\//.test(k)), "the run really did move around (Call 2, the checks tab)");
  X.tourEnd();
  T.eq(snap(), before, "stage, side tab, open cells and closed sections are restored");
  X.tourEnd();
  T.eq(snap(), before, "ending twice is harmless");

  // a section the person had closed is opened for the step that shows it, then closed again
  S.closed = new Set(["c1.contract", "c1.system"]); S.open = new Set(); X.renderAll();
  X.tourBegin();
  const contract = X.TOUR_STEPS.find((s) => /three places/.test(s.title.en));
  contract.enter();
  T.ok(!S.closed.has("c1.contract"), "a closed section is opened for its step");
  X.tourEnd();
  T.ok(S.closed.has("c1.contract") && S.closed.has("c1.system"), "...and closed again afterwards");

  // a one-call prompt has no Call 2: the step that needs it must not drag the page there
  // the real data may have no one-call prompt at the moment (it follows Airtable): make one from a copy
  let one = S.tpls.find((t) => t.calls === 1);
  if (!one) { one = X.clone(S.tpls.find((t) => t.code === 10)); one.id = "x-one"; one.calls = 1; S.tpls.push(one); }
  S.sel = one.id; S.stage = "c1"; X.renderAll();
  X.tourBegin();
  X.TOUR_STEPS.find((s) => /Call 1 output/.test(s.title.en)).enter();
  T.eq(S.stage, "c1", "a one-call prompt stays on its only page");
  X.tourEnd();

  // a modal that is open when the tour starts is closed (the tour overlay would sit on top of it)
  X.openModal({ type: "store" });
  X.tourBegin();
  T.eq(S.modal, null, "starting the tour closes an open dialog");
  X.tourEnd();
}
{
  T.section("tour: the engine cannot be loaded");
  const X = await bootClient();
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a.join(" "));
  try { await X.setupTour(); await X.setupTour(); } finally { console.warn = warn; }
  T.eq(warned.length >= 1, true, "setupTour reports it and carries on (here the vm has no module loader)");
  T.eq(X._tour, null, "...and there is no tour object");
  T.eq(typeof X.ACT.tour, "function", "the 导览 action exists");
  X.ACT.tour();
  T.ok(true, "...and pressing it with no engine does nothing");
}

/* ------------------------------------------------------------------ the guide page */
{
  T.section("guide page");
  const html = read("web/prompt-assistant/guide.html");
  const tree = parseHtml(html);
  const zhHtml = html.slice(html.indexOf('id="doc"'), html.indexOf('id="doc-en"'));
  const enHtml = html.slice(html.indexOf('id="doc-en"'), html.indexOf('<script>', html.indexOf('id="doc-en"')));
  const docs = { zh: queryAll(tree, "#doc")[0], en: queryAll(tree, "#doc-en")[0] };
  T.ok(docs.zh && docs.en, "two copies of the guide, 中文 (#doc) and English (#doc-en)");
  for (const [lang, d] of Object.entries(docs)) {
    const nav = queryAll(d, ".rail nav a").map((a) => a.attrs.href);
    T.ok(nav.length >= 10, lang + ": " + nav.length + " chapters in the rail");
    const ids = new Set(queryAll(d, "section.chapter").map((s) => s.attrs.id));
    T.eq(nav.filter((h) => !ids.has(h.slice(1))), [], lang + ": every rail link points at a chapter");
    T.eq([...ids].filter((id) => !nav.includes("#" + id)), [], lang + ": every chapter is in the rail");
    T.ok([...ids].every((id) => id.endsWith("-en") === (lang === "en")), lang + ": chapter ids carry the language suffix, so the two copies never share an id");
    const links = [...(lang === "en" ? enHtml : zhHtml).matchAll(/href="#([\w-]+)"/g)].map((m) => m[1]);
    T.eq(links.filter((id) => !ids.has(id)), [], lang + ": no dead in-page links");
    T.ok(queryAll(d, "[data-langsw]").length === 1 && queryAll(d, "[data-back]").length === 1, lang + ": it has the 中 / EN switch and the way back");
  }
  const chapters = (d) => queryAll(d, "section.chapter").map((s) => s.attrs.id.replace(/-en$/, ""));
  T.eq(chapters(docs.en), chapters(docs.zh), "the two copies have the same chapters in the same order");
  for (const sel of ["figure.shot", "ol.steps li", "table.t", "h3", "div.callout", "ul.dots li"]) T.eq(queryAll(docs.en, sel).length, queryAll(docs.zh, sel).length, "the same number of " + sel + " in both");
  T.ok(queryAll(tree, "#doc[hidden]").length === 1 && queryAll(tree, "#doc-en[hidden]").length === 1 && queryAll(tree, "#gate").length === 1, "the content starts hidden behind the gate");
  T.ok(/role === 'admin'/.test(html) && /\.active/.test(html) && /location\.replace\('\/\?next='/.test(html), "it shows the content only for an active admin, and sends a signed-out visitor to sign in");
  T.ok(/DEV = params\.has\('dev'\) && \/\^\(localhost\|127\\\.0\\\.0\\\.1\)\$\/\.test\(location\.hostname\)/.test(html), "the dev bypass is for localhost only");
  T.ok(!/data-zh/.test(html), "(no data-zh attributes: the two languages are two copies, not swapped text)");
  T.ok(/localStorage\.getItem\('lang'\)/.test(html) && /localStorage\.setItem\('lang'/.test(html), "the language is the tool's own 'lang' setting");
  const imgs = [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
  T.ok(imgs.length >= 20, imgs.length + " screenshots in the guide (both languages)");
  T.eq(imgs.filter((f) => !fs.existsSync(path.join(ROOT, "web/prompt-assistant", f))), [], "every screenshot file exists (scripts/prompt-assistant/guide_shots.mjs [en] makes them)");
  T.eq(imgs.filter((f) => f.startsWith("img/en/")).map((f) => f.replace("img/en/", "img/")).sort(), imgs.filter((f) => !f.startsWith("img/en/")).sort(), "each screenshot has an English twin");
  T.ok(imgs.every((f) => /alt="[^"]+"/.test(html.slice(html.indexOf(f), html.indexOf(f) + 200))), "...and has alt text");
  T.ok(!/(sk-|eyJ|Bearer |AIRTABLE_PAT|SERVICE_ROLE)/.test(html.replace(/AIRTABLE_SCHEMA_TOKEN/g, "")), "no secrets in the page");
  const left = (enHtml.match(/.{0,20}[、-〿一-鿿＀-￯]+.{0,20}/g) || []).filter((x) => !/中/.test(x));
  T.eq(left, [], "the English copy has no Chinese left in it (apart from the 中 on the switch)");
  // what the guide says about the tool should match the tool: the button names it points at exist on the page
  const pageText = CLIENT_FILES.map((f) => read("web/prompt-assistant/js/" + f + ".js")).join("\n") + read("web/prompt-assistant/index.html");
  const strip = (s) => s.replace(/^[↑↓]$/, "").replace(/…$/, "").replace(/^\+ /, "").trim();
  for (const [lang, h] of [["zh", zhHtml], ["en", enHtml]]) {
    const ui = [...new Set([...h.matchAll(/<span class="ui">([^<]+)<\/span>/g)].map((m) => m[1]))];
    const known = ui.filter((u) => strip(u) && !/^(04 Prompt (助手|Assistant)|N|\d)/.test(u));
    const unknown = known.filter((u) => !pageText.includes(strip(u).replace(/ N 个/, "")) && !pageText.includes(strip(u).split(/ N /)[0]));
    T.eq(unknown, [], lang + ": every button or label the guide names appears in the page's own text (" + known.length + " checked)");
  }
}

process.exitCode = T.done() ? 1 : 0;
