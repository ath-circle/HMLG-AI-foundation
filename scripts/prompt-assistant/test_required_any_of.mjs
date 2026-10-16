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

{
  T.section("taking a Fact off the whitelist while the template still fills a slot from it");
  const cell = P.c1.user[0];
  cell.text = "Create the plan.\n\n{existing_long_description}\n\n{existing_features}\n\nEnd.";
  P.c1.facts = ["long_description", "features", "fabric_type"];
  P.c1.reqAny = [];
  const errs = () => X.runChecks(P).items.filter((i) => i.sev === "error").map((i) => i.title);
  T.eq(errs(), [], "to start with: no errors");

  run(() => X.ACT["wl-remove"](el({ kind: "facts", name: "long_description" })));
  T.eq(S.modal && S.modal.type, "factdrop", "removing a Fact whose slot is in the template asks first");
  T.eq(P.c1.facts, ["long_description", "features", "fabric_type"], "nothing has changed yet");
  T.eq(S.modal.uses.map((u) => u.slot), ["existing_long_description"], "it names the slot");
  X.ACT["modal-close"]();
  T.eq(P.c1.facts.length, 3, "Cancel changes nothing");

  run(() => X.ACT["wl-remove"](el({ kind: "facts", name: "fabric_type" })));
  T.eq([S.modal, P.c1.facts], [null, ["long_description", "features"]], "a Fact with no slot in the template goes straight away");
  P.c1.facts.push("fabric_type");

  run(() => X.ACT["wl-remove"](el({ kind: "facts", name: "long_description" })));
  run(() => X.ACT["factdrop-go"](el({ slots: "0" })));
  T.eq(P.c1.facts, ["features", "fabric_type"], "'remove anyway' removes it");
  T.ok(P.c1.user[0].text.includes("{existing_long_description}"), "...and leaves the template alone");
  T.ok(errs().some((t) => /existing_long_description/.test(t)), "...so the push check still blocks (as it should)");
  X.ACT["undo"]();
  T.eq(P.c1.facts, ["long_description", "features", "fabric_type"], "Ctrl+Z puts the Fact back");

  run(() => X.ACT["wl-remove"](el({ kind: "facts", name: "long_description" })));
  run(() => X.ACT["factdrop-go"](el({ slots: "1" })));
  T.eq(P.c1.facts, ["features", "fabric_type"], "'remove and take the slot out' removes it");
  T.eq(P.c1.user[0].text, "Create the plan.\n\n{existing_features}\n\nEnd.", "the slot's own line is gone, the rest of the template is as it was");
  T.eq(errs(), [], "and nothing blocks the push");
  X.ACT["undo"]();
  T.eq([P.c1.facts.length, P.c1.user[0].text.includes("{existing_long_description}")], [3, true], "one Ctrl+Z undoes both");

  // the picker
  run(() => X.ACT["wl-open"](el({ kind: "facts" })));
  X.CH["wl-pick"]({ checked: false, dataset: { v: "long_description" } });
  run(() => X.ACT["wl-apply"]());
  T.eq([S.modal && S.modal.type, P.c1.facts.length], ["factdrop", 3], "the picker asks too, and applies nothing until you answer");
  X.ACT["modal-close"]();

  // a slot inside a sentence is cut out, not the whole line
  T.eq(X.dropSlotFromText("Use {existing_long_description} here.", "existing_long_description"), "Use  here.", "a slot inside a sentence is just cut out");

  // a slot that sits in a shared block is not edited from here
  P.c1.facts = ["long_description", "features"];
  const blk = { id: "b-fd", name: "@call1·user_template·fd·x", kind: "mp", key: P.base, stage: "c1", pos: "user", title: "x", text: "Plan:\n\n{existing_long_description}\n" };
  S.blocks.push(blk);
  P.c1.user[0].text = "⟦" + blk.name + "⟧";
  const uses = X.factSlotUses(P, ["long_description"]);
  T.ok(uses.length === 1 && uses[0].shared, "a slot inside a shared block is reported as shared");
  run(() => X.ACT["wl-remove"](el({ kind: "facts", name: "long_description" })));
  run(() => X.ACT["factdrop-go"](el({ slots: "1" })));
  T.ok(blk.text.includes("{existing_long_description}"), "...and 'take the slot out' leaves the shared block alone");
  S.blocks = S.blocks.filter((b) => b !== blk);
}

{
  T.section("the 'slot without its Fact' check offers two ways out");
  P.c1.facts = ["features", "fabric_type"];
  P.c1.reqAny = [];
  P.c1.user[0].text = "Create the plan.\n\n{existing_long_description}\n\n{existing_features}\n\nEnd.";
  const chk = X.runChecks(P).items;
  const it = chk.find((i) => i.id === "miss-long_description");
  T.ok(it && it.fix && it.fix.act === "wl-add" && it.fix2 && it.fix2.act === "slot-drop", "one button adds the Fact back, the other takes the slot out of the template");
  X.histClear(); X.histRun(() => X.ACT["check-fix"](el({ n: String(chk.indexOf(it)), fix: "2" })));
  T.eq(P.c1.user[0].text, "Create the plan.\n\n{existing_features}\n\nEnd.", "the slot's line is gone, the rest is as it was");
  T.eq(P.c1.facts, ["features", "fabric_type"], "the whitelist is not touched");
  T.eq(X.runChecks(P).items.filter((i) => i.sev === "error").length, 0, "and nothing blocks the push any more");
  X.ACT["undo"]();
  T.ok(P.c1.user[0].text.includes("{existing_long_description}"), "Ctrl+Z puts the slot back");
}

process.exitCode = T.done() ? 1 : 0;
