// 中文 / English: every word the page shows is written in both languages (tr('中文', 'English')).
// Switch to English, draw everything the page can draw, and look for Chinese characters that are left over.
//   node scripts/prompt-assistant/test_i18n.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: 中文 / English");
// U+3000 (the ideographic space) is left out on purpose: it is the invisible indent of the field list
const CJK = /[、-〿一-鿿＀-￯]/;
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });
const html = (X, sel) => String(X.__h.dom.get(sel).innerHTML ?? "");
const RUN = /[、-〿一-鿿＀-￯]+/g;
// Chinese that is the prompts' own text (a 【placeholder】 inside a prompt) is data, not the page's words
let DATA = new Set();
const leaks = (s) => {
  let t = String(s);
  for (const run of DATA) t = t.split(run).join("");
  return Array.from(new Set(t.match(/.{0,24}[、-〿一-鿿＀-￯]+.{0,24}/g) || [])).slice(0, 4);
};

const stored = {};
const X = await bootClient();
X.__h.dom.localStorage.setItem = (k, v) => { stored[k] = v; };
const S = X.S;
DATA = new Set(JSON.stringify(S.tpls).match(RUN) || []);
const two = S.tpls.find((t) => t.calls === 2 && t.code === 10) || S.tpls.find((t) => t.calls === 2);
let one = S.tpls.find((t) => t.calls === 1);

{
  T.section("the language switch itself");
  T.eq(X.LANG, "zh", "with nothing stored the page is in Chinese (the tests and the other pages rely on it)");
  T.eq(X.tr("甲", "A"), "甲", "tr() answers in Chinese...");
  X.setLang("en");
  T.eq([X.LANG, X.tr("甲", "A"), stored.lang], ["en", "A", "en"], "...and in English after setLang('en'), which also remembers it under 'lang'");
  X.setLang("fr");
  T.eq(X.LANG, "en", "a language that does not exist is ignored");
  X.setLang("zh");
  T.eq([X.LANG, stored.lang], ["zh", "zh"], "and back");
  T.eq(X.__h.dom.get("#tourbtn").textContent, "导览", "the fixed words of index.html follow (Chinese)");
  X.setLang("en");
  T.eq(X.__h.dom.get("#tourbtn").textContent, "Tour", "(English)");
  T.eq(X.__h.dom.get("#langsw").dataset.x, undefined, "(the switch element is untouched apart from its state)");
  T.ok(!X.CHROME.some(([, , , en]) => CJK.test(en.replace("中文", ""))), "no fixed word of the page is missing its English");
  const t = X.trTable({ a: "甲", b: "乙" }, { a: "A" });
  T.eq([t.a, t.b], ["A", "乙"], "a word table falls back to Chinese for a key with no English");
  X.setLang("zh");
}

{
  T.section("in Chinese nothing changed (the page before and after a round trip through English)");
  S.sel = two.id; S.stage = "c1"; S.closed = new Set();
  X.renderAll();
  const before = [html(X, "#rail"), html(X, "#main"), html(X, "#side")];
  X.setLang("en");
  T.ok(html(X, "#main") !== before[1], "English draws something else");
  X.setLang("zh");
  T.eq([html(X, "#rail"), html(X, "#main"), html(X, "#side")], before, "switching back gives exactly the Chinese page again");
  T.ok(CJK.test(before[1]), "(and the Chinese page is Chinese)");
}

{
  T.section("English: every prompt, both stages, every section open, all three side tabs");
  X.setLang("en");
  let drawn = 0;
  const bad = [];
  for (const t of S.tpls) {
    S.sel = t.id;
    for (const stage of t.calls === 2 ? ["c1", "c2"] : ["c1"]) {
      S.stage = stage; S.closed = new Set();
      S.open = new Set(["c1", "c2"].flatMap((st) => ["system", "optim", "user"].flatMap((pos) => ((t[st] || {})[pos] || []).map((c) => c.id))));
      S.jsonOpen = new Set([stage + ".schema", "validation"]);
      for (const side of ["preview", "checks", "diff"]) {
        S.side = side; S.pvStage = null;
        X.renderAll();
        drawn++;
        for (const sel of ["#rail", "#main", "#side"]) {
          const l = leaks(html(X, sel));
          if (l.length) bad.push(t.name + " · " + stage + " · " + side + " · " + sel + ": " + l.join(" | "));
        }
      }
    }
  }
  S.jsonOpen = new Set();
  T.ok(drawn >= 30, "drew " + drawn + " page states");
  T.eq(bad.slice(0, 6), [], "no Chinese anywhere in them");
}

{
  T.section("English: the checks");
  const bad = [];
  let n = 0;
  for (const t of S.tpls) {
    const r = X.runChecks(t);
    for (const it of [...r.items, ...r.ok.map((x) => ({ title: x }))]) {
      n++;
      const text = [it.title, it.detail, it.fix && it.fix.label].filter(Boolean).join(" ");
      if (CJK.test(text)) bad.push(t.name + ": " + leaks(text).join(" | "));
    }
  }
  T.ok(n > 30, "looked at " + n + " check messages");
  T.eq(bad.slice(0, 5), [], "none has Chinese in it");
}

{
  T.section("English: the dialogs");
  S.sel = two.id; S.stage = "c1"; S.side = "preview";
  const bad = [];
  const look = (name) => {
    X.renderModal();
    const h = html(X, "#modal-root");
    if (!h) { bad.push(name + ": nothing drawn"); return; }
    const l = leaks(h);
    if (l.length) bad.push(name + ": " + l.join(" | "));
  };
  const sysCell = two.c1.system[0];
  const open = async (name, fn) => { try { await fn(); look(name); } catch (e) { bad.push(name + ": threw " + e.message); } X.S.modal = null; X.renderModal(); };
  await open("scope", () => X.ACT["scope-open"]());
  await open("whitelist facts", () => X.ACT["wl-open"](el({ kind: "facts" })));
  await open("whitelist attributes", () => X.ACT["wl-open"](el({ kind: "attrs" })));
  await open("copy a cell", () => X.ACT["copycell-open"](el({ sp: "c1.system" })));
  await open("replace a cell", () => X.ACT["copycell-open"](el({ sp: "c1.system", id: sysCell.id })));
  await open("fork", () => X.ACT["fork-open"]());
  await open("new prompt", () => X.ACT["new-open"]());
  await open("where the data lives", () => X.ACT["sb-open"]());
  await open("field manager", () => X.ACT["fields-open"]());
  await open("link", () => X.ACT["link-open"](el({ stage: "c1" })));
  await open("flatten", () => X.ACT["flatten-open"](el({ stage: "c1" })));
  await open("add a field", () => X.ACT["field-add"](el({ stage: "c1" })));
  const top = X.nodesOf(two, "c1").find((n) => !n.parent);
  const en = X.nodesOf(two, "c1").find((n) => n.enum);
  await open("rename a field", () => X.ACT["field-rename"](el({ stage: "c1", path: top.path })));
  await open("delete a field", () => X.ACT["field-del"](el({ stage: "c1", path: top.path })));
  if (en) await open("rename an enum value", () => X.ACT["enum-rename"](el({ stage: "c1", path: en.path, v: en.enum[0] })));
  await open("share a cell", () => X.ACT["cell-share"](el({ id: sysCell.id })));
  await open("make Call 2 use Call 1 fields", () => X.ACT["cross-ref-open"](el({})));
  await open("deal with {{x}}", () => X.openModal({ type: "dbl", tid: two.id, name: "x", text: "" }));
  for (const tab of ["blocks", "groups", "suggest"]) await open("shared library · " + tab, () => { X.ACT["lib-open"](el({})); X.S.modal.tab = tab; });
  try {
    await X.ACT["push-open"](); look("push");
    X.S.modal.publish = true; look("push (publish)");
    X.S.modal.publish = false; X.S.modal.phase = "running"; X.S.modal.steps = [{ id: "a", label: "x", note: "", st: "run" }]; look("push (running)");
    X.S.modal = null;
  } catch (e) { bad.push("push: threw " + e.message); }
  // a shared block, a group, the library open on them
  try {
    X.S.sel = two.id;
    X.ACT["cell-share"](el({ id: sysCell.id })); look("share (marketplace)");
    X.ACT["share-kind"](el({ v: "group" })); look("share (group)");
    X.ACT["share-kind"](el({ v: "mp" })); X.ACT["share-go"]();
    const b = X.S.blocks[X.S.blocks.length - 1];
    T.ok(b, "(a shared block was made for the dialogs below)");
    X.ACT["lib-open"](el({ bid: b.id })); look("library · a block");
    X.S.modal.tab = "groups"; look("library · groups");
    X.S.modal.gname = "All of them"; X.S.modal.gslug = "all_of_them"; X.ACT["grp-new"](); look("library · a group");
    X.S.modal = null;
    X.ACT["cell-detach"](el({ id: sysCell.id }));
  } catch (e) { bad.push("library: threw " + e.message); }
  // a test copy: merge back
  X.ACT["fork-open"](); X.S.modal.suffix = "i18n"; X.ACT["fork-go"]();
  const fork = X.cur();
  fork.c1.system[0].text += "\nA line that only the test has.";
  try { X.ACT["promote-open"](); look("merge back to production"); } catch (e) { bad.push("promote: threw " + e.message); }
  try { X.ACT["promote-apply"](); look("merged back"); X.S.modal = null; } catch (e) { bad.push("merge: threw " + e.message); }
  // push it, then delete the copy: every step of both
  try {
    X.S.sel = fork.id;
    await X.ACT["push-open"](); look("push a new row");
    await X.ACT["push-go"](); look("push done");
    X.S.modal = null;
    await X.ACT["del-open"](); look("delete · step 1");
    X.S.modal.ack = true; await X.ACT["del-next"](); look("delete · type the name");
    X.S.modal.typed = fork.name; await X.ACT["del-go"](); look("delete · done");
    X.S.modal = null;
  } catch (e) { bad.push("push / delete: threw " + e.message); }
  S.sel = two.id;
  T.ok(bad.length === 0, "all the dialogs are in English" + (bad.length ? "  →  " + bad.join("  ||  ") : ""));
}

{
  T.section("English: the messages that pop up");
  S.sel = two.id; S.stage = "c1";
  X.histClear();
  const got = [];
  const say = (name, fn) => { try { fn(); } catch (e) { got.push(name + ": threw " + e.message); return; } const t = html(X, "#toast"); if (CJK.test(t)) got.push(name + ": " + leaks(t).join(" | ")); };
  const c = two.c1.system[1];
  say("add a cell", () => X.ACT["cell-add"](el({ sp: "c1.system" })));
  say("duplicate a cell", () => X.ACT["cell-dup"](el({ id: c.id })));
  say("delete a cell", () => X.ACT["cell-del"](el({ id: two.c1.system[two.c1.system.length - 1].id })));
  say("undo", () => X.ACT["undo"]());
  say("calls 1", () => X.ACT["calls"](el({ n: "1" })));
  say("calls 2", () => X.ACT["calls"](el({ n: "2" })));
  say("unlink everything", () => { X.ACT["flatten-open"](el({ stage: "c1" })); X.ACT["flatten-go"](); });
  T.eq(got, [], "toasts and hints are in English");
}

{
  T.section("English: the guided tour");
  const bad = [];
  for (const s of X.TOUR_STEPS) {
    for (const k of ["title", "body"]) if (CJK.test(s[k].en)) bad.push(k + " of " + s.target + ": " + leaks(s[k].en).join(" | "));
    if (!s.section.en || CJK.test(s.section.en)) bad.push("section " + s.section.zh);
  }
  T.eq(bad, [], "every step has an English title and body without a leftover Chinese label");
  T.ok(X.TOUR_STEPS.every((s) => s.title.zh && s.body.zh), "and a Chinese one");
}

{
  T.section("a prompt of one call, in English (no Call 2)");
  if (!one) { X.ACT["fork-open"](); X.S.modal.suffix = "onecall"; X.ACT["fork-go"](); one = X.cur(); X.ACT["calls"](el({ n: "1" })); }
  S.sel = one.id; S.stage = "c1"; S.closed = new Set(); S.side = "checks";
  X.renderAll();
  const bad = ["#rail", "#main", "#side"].flatMap((sel) => leaks(html(X, sel)));
  T.eq(bad, [], "no Chinese");
}

X.setLang("zh");
process.exitCode = T.done() ? 1 : 0;
