// Required Any Of is editable: the picker lists only the Facts the prompt receives, the choice is kept in the
// whitelist order, it reaches Airtable, it can be undone, and a required Fact that is no longer on the whitelist is flagged.
//   node scripts/prompt-assistant/test_required_any_of.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: Required Any Of");
const el = (dataset) => ({ dataset, style: {} });
const X = await bootClient();
const S = X.S;
const P = S.tpls.find((t) => t.calls === 2 && t.c1.facts.length > 3);
S.sel = P.id; S.stage = "c1";
const run = (fn) => { X.histClear(); X.histRun(fn); };   // as the page runs a click
const reqCheck = () => X.runChecks(P).items.filter((i) => i.id === "req-miss");

{
  T.section("the picker offers only the Facts of this prompt's whitelist");
  P.c1.reqAny = [];
  run(() => X.ACT["wl-open"](el({ kind: "req" })));
  const m = S.modal;
  T.eq(m && m.type + "/" + m.kind, "wl/req", "the Required Any Of picker opens");
  const html = X.wlListHTML(m);
  const offered = [...html.matchAll(/data-v="([^"]+)"/g)].map((x) => x[1]);
  T.eq(offered, P.c1.facts, "exactly the whitelist's Facts, in its order (" + offered.length + ")");
  T.ok(!offered.includes("net_weight") && !offered.some((n) => X.DATA.attrs.includes(n) && !P.c1.facts.includes(n)), "no Fact outside the whitelist and no Attribute is offered");
}

{
  T.section("picking and applying");
  const [a, b, c] = P.c1.facts;
  P.c1.reqAny = [];
  run(() => X.ACT["wl-open"](el({ kind: "req" })));
  X.CH["wl-pick"]({ checked: true, dataset: { v: c } });
  X.CH["wl-pick"]({ checked: true, dataset: { v: a } });
  T.eq(S.modal.sel, [c, a], "two picked, in the order clicked");
  run(() => X.ACT["wl-apply"]());
  T.eq(P.c1.reqAny, [a, c], "Required Any Of keeps the whitelist's order, not the click order");
  T.eq(S.modal, null, "the picker closed");
  T.eq(X.toAirtable(P)["Call 1 Required Any Of"], [a, c].join(", "), "the row Airtable would get lists them");
  T.eq(X.pushFields(P)["Call 1 Required Any Of"], [a, c], "a push carries them as a list of names");
  run(() => X.ACT["wl-open"](el({ kind: "req" })));
  T.eq(S.modal.sel, [a, c], "opened again it starts from what is set");
  S.modal = null;
}

{
  T.section("removing one, and undo");
  const [a, , c] = P.c1.facts;
  P.c1.reqAny = [a, c];
  X.histClear(); X.histRun(() => X.ACT["wl-remove"](el({ kind: "req", name: a })));
  T.eq(P.c1.reqAny, [c], "the chip's x removes just that one");
  X.ACT["undo"]();
  T.eq(P.c1.reqAny, [a, c], "Ctrl+Z brings it back");
  X.histClear(); X.histRun(() => X.ACT["wl-remove"](el({ kind: "facts", name: "no_such_fact" })));
  T.eq(P.c1.reqAny, [a, c], "removing from another list does not touch it");
}

{
  T.section("a required Fact that the prompt does not receive");
  const [a, b] = P.c1.facts;
  P.c1.reqAny = [a, b];
  T.eq(reqCheck().length, 0, "both on the whitelist: nothing to say");
  P.c1.facts = P.c1.facts.filter((n) => n !== b);
  let r = reqCheck();
  T.ok(r.length === 1 && r[0].sev === "warn" && /Required Any Of/.test(r[0].title) && r[0].title.includes(b), "one of two is gone from the whitelist: a warning naming it (" + (r[0] && r[0].title) + ")");
  P.c1.facts = P.c1.facts.filter((n) => n !== a);
  const all = X.runChecks(P).items;
  r = all.filter((i) => i.id === "req-miss");
  T.ok(r.length === 1 && r[0].sev === "error", "none left on the whitelist: an error (the AI would never be called)");
  const n = all.indexOf(r[0]);
  T.ok(r[0].fix && r[0].fix.act === "wl-drop" && r[0].fix.kind === "req", "the fix is 'remove from Required Any Of'");
  X.histClear(); X.histRun(() => X.ACT["check-fix"](el({ n: String(n) })));
  T.eq(P.c1.reqAny, [], "applying it empties the list");
  T.eq(reqCheck().length, 0, "and the check is gone");
}

{
  T.section("the panel");
  P.c1.facts = P.c1.facts.concat(["long_description"]).filter((n, i, l) => l.indexOf(n) === i);
  P.c1.reqAny = ["long_description"];
  const html = X.wlSection(P);
  T.ok(/data-act="wl-open" data-kind="req"/.test(html) && /data-act="wl-remove" data-kind="req" data-name="long_description"/.test(html), "the row has an Edit button and an x on each chip");
  P.c1.reqAny = [];
  const empty = X.wlSection(P);
  T.ok(/data-act="wl-open" data-kind="req"/.test(empty), "and an Add button when it is empty");
  T.ok(/没有要求|no requirement/.test(empty), "empty reads as 'no requirement' (the AI is called for every product)");
}

process.exitCode = T.done() ? 1 : 0;
