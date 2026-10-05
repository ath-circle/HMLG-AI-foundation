// Undo / redo of edits (Ctrl+Z outside a text box): reordering, deleting, typing bursts, shared blocks.
//   node scripts/prompt-assistant/test_undo.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: undo / redo");
const X = await bootClient();
const { S, HIST } = X;
const wf = () => S.tpls.find((t) => t.code === 10);
const ids = () => wf().c1.system.map((c) => c.id);
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });
const run = (act, dataset) => X.histRun(() => X.ACT[act](el(dataset)));
const fresh = () => { X.histClear(); S.sel = wf().id; S.stage = "c1"; };

T.section("reordering cells");
{
  fresh();
  const before = ids();
  run("cell-down", { id: before[0] });
  const after = ids();
  T.ok(after[0] === before[1] && after[1] === before[0], "the cell moved down");
  T.eq(HIST.undo.length, 1, "one step recorded");
  T.ok(X.histUndo(false), "undo works");
  T.eq(ids(), before, "...and the order is back");
  T.eq([HIST.undo.length, HIST.redo.length], [0, 1], "the step moved to redo");
  X.histUndo(true);
  T.eq(ids(), after, "redo moves it again");
  X.histUndo(false);
  run("cell-up", { id: before[2] });
  T.eq(HIST.redo.length, 0, "a new edit after an undo drops the redo steps");
  X.histUndo(false);
  T.eq(ids(), before, "undo after that: back to the start");
  T.ok(!X.histUndo(false), "nothing left to undo says so");
}

T.section("deleting a cell");
{
  fresh();
  const c = wf().c1.system[1];
  const text = c.text, title = c.title, n = ids().length;
  run("cell-del", { id: c.id });        // first click only arms it
  T.eq(HIST.undo.length, 0, "arming the delete is not an edit");
  run("cell-del", { id: c.id });
  T.eq(ids().length, n - 1, "deleted");
  X.ACT.undo();                          // the 撤销 button on the toast
  T.eq(ids().length, n, "undo (the toast button) brings it back");
  const back = wf().c1.system.find((x) => x.id === c.id);
  T.ok(back && back.text === text && back.title === title, "with its title and text");
  T.eq(HIST.redo.length, 1, "pressing undo is not recorded as an edit; redo is still there");
}

T.section("typing");
{
  fresh();
  const c = wf().c1.system[0];
  const orig = c.text;
  const typed = (v) => X.histType(el({ in: "cell-text", id: c.id, pos: "system" }), () => X.IN["cell-text"](el({ id: c.id, pos: "system" }, { value: v })));
  typed(orig + "a"); typed(orig + "ab"); typed(orig + "abc");
  T.eq(HIST.undo.length, 1, "a burst of keystrokes in one cell is one step");
  X.histUndo(false);
  T.eq(wf().c1.system[0].text, orig, "undo takes the whole burst back");
  X.histUndo(true);
  T.eq(wf().c1.system[0].text, orig + "abc", "redo puts it back");
  fresh();
  X.histType(el({ in: "rail-q" }), () => X.IN["rail-q"] && X.IN["rail-q"](el({}, { value: "x" })));
  T.eq(HIST.undo.length, 0, "typing in a search box is not an edit");
  const c2 = wf().c1.system[1];
  X.histType(el({ in: "cell-text", id: c.id }), () => X.IN["cell-text"](el({ id: c.id, pos: "system" }, { value: orig + "1" })));
  X.histType(el({ in: "cell-text", id: c2.id }), () => X.IN["cell-text"](el({ id: c2.id, pos: "system" }, { value: c2.text + "2" })));
  T.eq(HIST.undo.length, 2, "another cell is another step");
}

T.section("what undo leaves alone");
{
  fresh();
  const w = wf();
  w.last = { marker: 1 }; const code = w.code, at = w.airtableId;
  run("cell-down", { id: ids()[0] });
  w.last = { marker: 2 };               // e.g. a push finished in between
  X.histUndo(false);
  T.eq([w.last.marker, w.code, w.airtableId], [2, code, at], "bookkeeping (last pushed text, code, Airtable id) is not rolled back");
}

T.section("shared blocks and groups");
{
  fresh();
  const nB = S.blocks.length;
  X.histRun(() => { S.blocks.push({ id: "b-test", name: "@x", kind: "mp", key: "Wayfair", stage: "c1", pos: "system", title: "T", text: "hello" }); });
  T.eq(S.blocks.length, nB + 1, "a block was added");
  X.histUndo(false);
  T.eq(S.blocks.length, nB, "undo removes it");
  X.histUndo(true);
  T.ok(S.blocks.some((b) => b.id === "b-test"), "redo brings it back");
}

T.section("other prompts");
{
  fresh();
  const w = wf(), other = S.tpls.find((t) => t !== w);
  X.histRun(() => { other.name = other.name + " X"; });
  T.eq(S.sel, w.id, "(editing another prompt from here)");
  X.histUndo(false);
  T.eq(S.sel, other.id, "undo shows the prompt it undid");
  T.ok(!other.name.endsWith(" X"), "...and has undone it");
}

T.section("the history is dropped when the prompt list changes");
{
  fresh();
  run("cell-down", { id: ids()[0] });
  X.histRun(() => { S.tpls.push(X.clone(S.tpls[0])); S.tpls[S.tpls.length - 1].id = "x-new"; });
  T.eq([HIST.undo.length, HIST.redo.length], [0, 0], "a new prompt clears it");
  S.tpls.pop();
  fresh();
  run("cell-down", { id: ids()[0] });
  const boot = await X.API.call("load");
  X.loadWorkspace(boot);
  T.eq(HIST.undo.length, 0, "so does loading again");
}

T.section("limits and keys");
{
  fresh();
  for (let i = 0; i < 100; i++) { const a = ids(); X.histRun(() => { wf().c1.system.reverse(); }); }
  T.eq(HIST.undo.length, HIST.max, "at most " + HIST.max + " steps are kept");
  T.ok(X.histTyping({ tagName: "TEXTAREA" }) && X.histTyping({ tagName: "INPUT", type: "text" }) && X.histTyping({ isContentEditable: true }), "text boxes keep the browser's own undo");
  T.ok(!X.histTyping({ tagName: "INPUT", type: "checkbox" }) && !X.histTyping({ tagName: "BUTTON" }) && !X.histTyping({ tagName: "SELECT" }) && !X.histTyping(null), "buttons, checkboxes and selects use ours");
}

process.exitCode = T.done() ? 1 : 0;
