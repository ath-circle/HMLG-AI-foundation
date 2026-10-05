// Adding, renaming and removing the values of an enum field in the Output Schema.
//   node scripts/prompt-assistant/test_enum_edit.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: enum values");
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });
const PATH = "description.story_beats.evidence_type";

async function setup() {
  const X = await bootClient();
  const W = X.S.tpls.find((t) => t.code === 10);
  X.S.sel = W.id; X.S.stage = "c1"; X.histClear();
  return { X, S: X.S, W };
}
const vals = (X, W) => X.nodeAt(W, "c1", PATH).enum.slice();
const descCell = (W) => W.c1.system.find((c) => /^DESCRIPTION/.test(c.title));

{
  T.section("add, remove, rename");
  const { X, W } = await setup();
  const start = vals(X, W);
  T.ok(start.length >= 2, "the schema has an enum to work with: " + start.join(", "));
  const node = X.nodeAt(W, "c1", PATH);
  T.eq(X.enumProblem(node, " "), "值不能为空", "an empty value is refused");
  T.ok(/已经有/.test(X.enumProblem(node, start[0])), "a value that is already there is refused");
  T.ok(X.enumProblem(node, 'a"b') !== "", "a quote is refused (it would break the JSON)");
  X.enumAdd(W, "c1", PATH, " testing ");
  T.eq(vals(X, W), start.concat("testing"), "a new value goes at the end, trimmed");
  T.ok(JSON.parse(X.schemaText(W, "c1")).properties, "the schema is still valid JSON");
  X.enumRename(W, "c1", PATH, "testing", "tested", []);
  T.eq(vals(X, W), start.concat("tested"), "rename keeps the position");
  X.enumRemove(W, "c1", PATH, "tested");
  T.eq(vals(X, W), start, "remove takes it out again");
  T.ok(X.nodeAt(W, "c1", "description.story_beats.role"), "(another enum field exists too)");
  let threw = "";
  try { X.enumRemove(W, "c1", PATH, "no_such_value"); } catch (e) { threw = e.message; }
  T.ok(/没有这个值/.test(threw), "removing something that is not there says so");
}

{
  T.section("the text follows when the list is a variable");
  const { X, W } = await setup();
  const cell = descCell(W);
  // make the cell use the enum variable, as Wayfair-test1002 does
  cell.text += "\n\nAllowed evidence_type values:\n\n⟦enum:" + PATH + "⟧\n";
  const before = X.toAirtable(W)["Call 1 System Prompt"];
  X.enumAdd(W, "c1", PATH, "testing");
  const after = X.toAirtable(W)["Call 1 System Prompt"];
  T.ok(after.includes("- testing") && !before.includes("- testing"), "the pushed Call 1 System Prompt gets '- testing'");
  X.enumRemove(W, "c1", PATH, "testing");
  T.eq(X.toAirtable(W)["Call 1 System Prompt"], before, "...and loses it again");
}

{
  T.section("renaming also fixes plain mentions, when asked");
  const { X, W } = await setup();
  const cell = descCell(W);
  const old = "photo_observation";
  cell.text += "\n\nPrefer " + old + " when the fact comes from the photo.";
  const ments = X.findMentions(W, old);
  T.ok(ments.length >= 1, "the plain-text mentions are found (" + ments.length + ")");
  X.ACT["enum-rename"](el({ stage: "c1", path: PATH, v: old }));
  const m = X.S.modal;
  T.eq([m.type, m.old], ["enumren", old], "the dialog opens");
  T.eq(m.sel.length, ments.length, "a value with an underscore has its mentions ticked by default");
  X.IN["enumren-name"](el({}, { value: "photo_seen" }));
  X.ACT["enumren-go"]();
  T.ok(vals(X, W).includes("photo_seen") && !vals(X, W).includes(old), "the schema has the new name");
  T.ok(cell.text.includes("Prefer photo_seen when") && !cell.text.includes(old), "the ticked mentions were changed");
  // not ticked: left alone
  const c2 = descCell(W);
  c2.text += "\n\nAlso photo_seen again.";
  X.ACT["enum-rename"](el({ stage: "c1", path: PATH, v: "photo_seen" }));
  X.S.modal.sel = [];
  X.IN["enumren-name"](el({}, { value: "photo_view" }));
  X.ACT["enumren-go"]();
  T.ok(c2.text.includes("Also photo_seen again.") && vals(X, W).includes("photo_view"), "unticked mentions stay as they were");
}

{
  T.section("buttons, undo, rendering");
  const { X, S, W } = await setup();
  const html = X.enumEditorHTML(W, "c1");
  T.ok(html.includes("description.story_beats.role") && html.includes('data-act="enum-del"') && html.includes('data-ch="enum-add"'), "the editor lists each enum field with chips and an add box");
  T.ok(X.schemaSection(W, "c1").includes("enumed"), "...inside the Output Schema section");
  const n0 = vals(X, W).length;
  X.histRun(() => X.CH["enum-add"](el({ stage: "c1", path: PATH }, { value: "testing" })));
  T.eq(vals(X, W).length, n0 + 1, "typing a value and pressing Enter adds it");
  X.histUndo(false);
  T.eq(vals(X, W).length, n0, "Ctrl+Z takes it back");
  X.histRun(() => X.ACT["enum-del"](el({ stage: "c1", path: PATH, v: vals(X, W)[0] })));
  T.eq(vals(X, W).length, n0 - 1, "the × button removes a value");
  X.histUndo(false);
  T.eq(vals(X, W).length, n0, "...and can be undone");
  X.CH["enum-add"](el({ stage: "c1", path: PATH }, { value: vals(X, W)[0] }));
  T.eq(vals(X, W).length, n0, "adding a duplicate does nothing");
}

{
  T.section("a shared schema: the shared text changes");
  const { X, W } = await setup();
  const F = X.S.tpls.find((t) => t.name === "Wayfair-0924");
  const m = X.shareState(W, "c1", "schema", X.schemaCell(W, "c1"));
  const { b } = { b: X.applyShareFromModal(m).b };
  X.enumAdd(W, "c1", PATH, "testing");
  T.ok(b.text.includes('"testing"') && X.nodeAt(F, "c1", PATH).enum.includes("testing"), "the value is added to the shared block, so the other prompt has it too");
  T.ok(W.c1.schema.startsWith("⟦@"), "the prompt still holds the reference");
}

{
  T.section("the field manager (rail, bottom left)");
  const { X, S, W } = await setup();
  X.renderRail();
  T.ok(/字段管理/.test(String(X.__h.dom.get("#rail").innerHTML)) && X.__h.dom.get("#rail").innerHTML.includes('data-act="fields-open"'), "the rail has a 字段管理 button next to the shared library");
  X.ACT["fields-open"]();
  const mgr = S.modal;
  T.eq([mgr.type, mgr.tid], ["fields", W.id], "it opens for the current prompt");
  const html = X.MODALS.fields(mgr).body;
  T.ok(html.includes("story_beats") && html.includes('data-act="field-rename"') && html.includes('data-act="field-del"') && html.includes('data-ch="field-req"') && html.includes('data-ch="enum-add"'), "it lists every field with rename, delete, required and the enum values");
  T.ok(html.includes('data-act="fm-stage"'), "a two-call prompt gets Call 1 / Call 2 tabs");
  X.ACT["fm-stage"](el({ s: "c2" }));
  T.ok(X.MODALS.fields(S.modal).body.includes("product_name") || X.MODALS.fields(S.modal).body.includes("romance_copy") || X.MODALS.fields(S.modal).body.includes("title"), "the Call 2 tab shows Call 2's fields");
  X.ACT["fm-stage"](el({ s: "c1" }));
  // a dialog opened from the manager comes back to it
  X.ACT["enum-rename"](el({ stage: "c1", path: PATH, v: "photo_observation" }));
  T.eq(S.modal.type, "enumren", "rename opens its own dialog");
  X.closeModal();
  T.eq(S.modal, mgr, "cancelling goes back to the manager");
  X.ACT["enum-rename"](el({ stage: "c1", path: PATH, v: "photo_observation" }));
  X.IN["enumren-name"](el({}, { value: "photo_seen" }));
  X.ACT["enumren-go"]();
  T.eq(S.modal, mgr, "renaming goes back to the manager too");
  T.ok(X.MODALS.fields(S.modal).body.includes("photo_seen"), "...which now shows the new value");
  X.ACT["field-add"](el({ stage: "c1" }));
  T.ok(S.modal.type === "addfield" && S.modal.back === mgr, "add field returns to it as well");
  X.closeModal();
  X.ACT["field-del"](el({ stage: "c1", path: "description.primary_angle" }));
  X.ACT["df-go"]();
  T.eq(S.modal, mgr, "deleting a field goes back");
  T.ok(!X.nodeAt(W, "c1", "description.primary_angle"), "...and the field is gone");
  X.closeModal();
  T.eq(S.modal, null, "closing the manager itself closes it");
}

process.exitCode = T.done() ? 1 : 0;
