// Takes the screenshots in web/prompt-assistant/img/ that the guide shows.
//
//   node scripts/prompt-assistant/guide_shots.mjs        the Chinese shots, img/*.png
//   node scripts/prompt-assistant/guide_shots.mjs en     the same shots of the English page, img/en/*.png
//
// Needs Chrome or Edge installed (it drives it over the DevTools protocol; no npm packages). It starts the dev
// server (fake Airtable + Supabase, nothing real is touched), opens the page in a headless browser, puts the page
// in the state each shot needs and saves a clip of it. Re-run it when the page's look changes.
//
// The prompt text on the screen comes from airtable-backup/ and the screenshots are public static files, so every
// piece of prompt prose (cell bodies, previews, diffs) is blurred before the shot: the guide shows the layout and
// the controls, not the wording of the prompts.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LANG = process.argv[2] === "en" ? "en" : "zh";
const OUT = path.join(ROOT, "web/prompt-assistant/img", LANG === "en" ? "en" : "");
const PORT = 8534, DEBUG = 9333;
const BROWSERS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const browser = BROWSERS.find((p) => fs.existsSync(p));
if (!browser) throw new Error("no Chrome or Edge found");
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(ROOT, "scripts/prompt-assistant/dev_server.mjs"), String(PORT)], { stdio: "ignore" });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "pa-shots-"));
const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${profile}`, "--window-size=1440,900", "about:blank"], { stdio: "ignore" });
const cleanup = () => { try { chrome.kill(); } catch { /* gone */ } try { server.kill(); } catch { /* gone */ } };
process.on("exit", cleanup);

let ws, id = 0;
const pending = new Map();
async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; }); break; }
    } catch { /* not up yet */ }
    await sleep(250);
  }
  if (!ws) throw new Error("could not reach the browser");
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
}
const send = (method, params = {}) => new Promise((ok, bad) => {
  const i = ++id;
  pending.set(i, (m) => (m.error ? bad(new Error(method + ": " + m.error.message)) : ok(m.result)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
async function js(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error("page error: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text) + "\n" + expr.slice(0, 200));
  return r.result.value;
}
const waitFor = async (expr, what, ms = 15000) => { for (let t = 0; t < ms; t += 100) { if (await js(expr)) return; await sleep(100); } throw new Error("timed out: " + what); };

// a rectangle that covers every element matching the selectors (page coordinates), after scrolling the first into view
const rectOf = (sels, pad = 8) => js(`(() => {
  const els = ${JSON.stringify(sels)}.map(s => document.querySelector(s));
  if (els.some(e => !e)) return { missing: ${JSON.stringify(sels)}.filter((s, i) => !els[i]) };
  els[0].scrollIntoView({ block: 'start' });
  const rs = els.map(e => e.getBoundingClientRect());
  const l = Math.min(...rs.map(r => r.left)), t = Math.min(...rs.map(r => r.top)), r = Math.max(...rs.map(r => r.right)), b = Math.max(...rs.map(r => r.bottom));
  return { x: Math.max(0, l - ${pad}), y: Math.max(0, t - ${pad}), w: Math.min(innerWidth, r + ${pad}) - Math.max(0, l - ${pad}), h: Math.min(innerHeight, b + ${pad}) - Math.max(0, t - ${pad}) };
})()`);

let size = [0, 0];
async function shot(name, { setup, sels, pad, full, wide }) {
  const want = full ? [1440, 900] : [1680, 1000];   // whole-window shots at a laptop size, the rest wider so tables are not cut
  if (want[0] !== size[0]) { size = want; await send("Emulation.setDeviceMetricsOverride", { width: want[0], height: want[1], deviceScaleFactor: 1, mobile: false }); await sleep(300); }
  if (setup) await js(setup);
  await sleep(500);
  let clip;
  if (!full) {
    const r = await rectOf(sels, pad);
    if (r.missing) throw new Error(name + ": no element for " + r.missing.join(", "));
    clip = { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 };
    await sleep(150);
  }
  const { data } = await send("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) });
  fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(data, "base64"));
  console.log("  " + name + ".png" + (clip ? `  ${Math.round(clip.width)}x${Math.round(clip.height)}` : "  (whole window)"));
}

const BLUR = `<style id="blur">
  .ed .bd,.ed textarea,.cell-pv,.pv-pre,.diff .dtx,.mtx,.lpre,.ci-p,.liveinfo,.sug .ci-p,.cell-pv *{filter:blur(4.5px)}
  .tour-offer,.toast{display:none!important}
</style>`;
const closeModal = "S.modal = null; renderModal();";
const firstCell = "(() => { const T = cur(); S.open = new Set([T.c1.system[0].id]); S.closed = new Set(); S.stage = 'c1'; S.side = 'preview'; S.pvStage = null; S.modal = null; renderAll(); })()";

try {
  await connect();
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `http://localhost:${PORT}/prompt-assistant/?dev=1` });
  await waitFor("document.readyState === 'complete' && typeof S !== 'undefined' && S.status === 'ready'", "page ready");
  await js(`localStorage.setItem('tour_seen_prompt-assistant', '1'); localStorage.setItem('lang', '${LANG}'); localStorage.setItem('theme', 'light'); S.theme = 'light'; setLang('${LANG}'); document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(BLUR)}); S.sb.auto = false; ` + firstCell);
  await js("sbFlush().then(() => true)");   // so the storage chip reads 已保存 rather than 未保存
  await js("document.querySelector('.tour-offer')?.remove(); document.querySelector('.tour-fab')?.remove()");
  console.log("shots:");

  await shot("overview", { full: true, setup: "window.scrollTo(0,0); " + firstCell });
  await shot("head", { sels: [".mhead", ".tabs"], setup: firstCell });
  await shot("cell", { sels: [".cell.open"], pad: 10, setup: firstCell });
  await shot("fields", { sels: ['[data-sec="c1.contract"] .ct-intro', '[data-sec="c1.contract"] .ftable'], setup: firstCell });
  await shot("limits", { sels: ['[data-sec="c1.contract"] .lim-sum', '[data-sec="c1.contract"] .tablewrap'], setup: firstCell });
  await shot("cross", { sels: ["#xhead", "#xbar"], pad: 10, setup: "S.stage='c2'; S.closed = new Set(); renderMain(); renderSide(); (() => { const x = document.querySelector('[data-sec=\"c2.contract\"] .xtable'); x.previousElementSibling.id = 'xhead'; let n = x.nextElementSibling; while (n && !n.classList.contains('ct-bar')) n = n.nextElementSibling; n.id = 'xbar'; })();" });
  await js(firstCell);
  await shot("side-preview", { sels: ["#side"], pad: 0, setup: "S.side='preview'; renderSide();" });
  await shot("side-checks", { sels: ["#side"], pad: 0, setup: "S.side='checks'; renderSide();" });
  // something to compare: change one cell
  await js("(() => { const c = cur().c1.system[0]; c.text += '\\n\\nExample sentence added for the screenshot.'; renderAll(); S.side = 'diff'; renderSide(); })()");
  await shot("side-diff", { sels: ["#side"], pad: 0 });

  // a shared block: make one from the first system cell, so the library has something in it
  await js(`(() => { const T = cur(); ACT['cell-share']({ dataset: { sp: 'c1.system', id: T.c1.system[0].id } }); })()`);
  await sleep(300);
  await shot("share", { sels: [".modal"], pad: 0 });
  await js("(() => { const m = S.modal; if (m && !shareProblem(m)) ACT['share-go'](); S.modal = null; renderAll(); })()");
  await js("ACT['lib-open']({ dataset: {} })");
  await shot("library", { sels: [".modal"], pad: 0 });
  await js("ACT['lib-tab']({ dataset: { t: 'suggest' } })");
  await shot("library-suggest", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  await js(firstCell);
  await js("ACT['push-open']()");
  await waitFor("S.modal && S.modal.phase === 'review'", "push dialog");
  await shot("push", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  await js("ACT['fork-open']()");
  await shot("fork", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  await js("ACT['sb-open']()");
  await shot("store", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  await js("ACT['del-open']()");
  await waitFor("S.modal && S.modal.phase !== 'checking'", "delete dialog");
  await shot("delete", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  await js("ACT['new-open']()");
  await shot("new", { sels: [".modal"], pad: 0 });
  await js(closeModal);

  // the tour: start from a clean page (no shared block made above) and reload, so the tour reads the zh setting
  await fetch(`http://localhost:${PORT}/__dev/reset`, { method: "POST" });
  await send("Page.navigate", { url: `http://localhost:${PORT}/prompt-assistant/?dev=1` });
  await sleep(500);
  await waitFor("document.readyState === 'complete' && typeof S !== 'undefined' && S.status === 'ready'", "page ready again");
  await js("document.head.insertAdjacentHTML('beforeend', " + JSON.stringify(BLUR) + "); S.sb.auto = false; " + firstCell);
  await js("sbFlush().then(() => true)");
  await waitFor("typeof _tour !== 'undefined' && _tour", "tour engine");
  await js("_tour.start(); for (let i = 0; i < 5; i++) document.querySelector('.tour-pop [data-a=next]').click();");
  await sleep(900);
  await shot("tour", { full: true });
  console.log("done");
} finally {
  cleanup();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still in use */ }
}
process.exit(0);
