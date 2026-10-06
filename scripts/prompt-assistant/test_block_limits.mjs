// A shared block's ⟦limit:…⟧ variables look in the length values of the prompt that uses the block. A prompt that takes
// a block over must therefore get those values too (from a prompt that already uses it), or the variable is undefined
// and, through the Output Schema, everything built on the schema breaks.
//   node scripts/prompt-assistant/test_block_limits.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: length values of shared blocks");
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });

async function setup() {
  const X = await bootClient();
  const S = X.S;
  const A = S.tpls.find((t) => t.calls === 2);
  S.sel = A.id; S.stage = "c1";
  // A with its numbers linked: ⟦limit:…⟧ in its cells and its Schema, the values in A.L
  for (const st of ["c1", "c2"]) X.applyPlan(A, st, X.planLink(A, st, null));
  // B: the same prompt with everything flattened to plain text — no length values at all
  const B = X.clone(A);
  B.id = "p-b"; B.name = "B"; B.airtableId = null; B.code = null; B.last = null;
  for (const st of ["c1", "c2"]) X.flattenStage(B, st);
  S.tpls.push(B);
  return { X, S, A, B };
}
const cellOf = (X, T, st, pos, title) => (T[st][pos] || []).find((c) => c.title === title);
const keys = (T, st) => Object.keys((T.L && T.L[st]) || {}).sort();

{
  T.section("setting up: A has length values, B (a flattened copy) has none");
  const { X, A, B } = await setup();
  T.ok(keys(A, "c1").length > 0 && keys(A, "c2").length > 0, "A has length values: c1 " + keys(A, "c1").length + ", c2 " + keys(A, "c2").length);
  T.eq([keys(B, "c1").length, keys(B, "c2").length], [0, 0], "B has none");
  const titleA = A.c1.system.find((c) => /⟦limit:/.test(c.text));
  T.ok(titleA, "one of A's cells uses a ⟦limit:…⟧ variable: " + (titleA && titleA.title));
}

{
  T.section("creating a block: the prompts that take it over get the values");
  const { X, A, B } = await setup();
  const cellA = A.c1.system.find((c) => /⟦limit:/.test(c.text));
  const cellB = B.c1.system.find((c) => c.title === cellA.title);
  const want = X.resolveVars(cellA.text, A, "c1");
  T.eq(X.resolveVars(cellB.text, B, "c1"), want, "(B's plain text is what A's variables expand to)");
  X.applyShare({ T: A, stage: "c1", pos: "system", cell: cellA, kind: "mp", name: "@call1·system_prompt·lim·x", members: [{ U: B, cell: cellB }] });
  const need = X.blockLimitKeys(X.blockByName("@call1·system_prompt·lim·x"));
  T.ok(need.length > 0, "the block needs " + need.length + " length value(s): " + need.join(", "));
  T.eq(need.filter((k) => !B.L.c1[k]), [], "B has every one of them now");
  T.eq(need.filter((k) => JSON.stringify(B.L.c1[k]) !== JSON.stringify(A.L.c1[k])), [], "...the same numbers as A's");
  T.eq(X.resolveVars(cellB.text, B, "c1"), want, "B's cell expands to exactly the text it had before");
  T.eq(X.runChecks(B).items.filter((i) => /没有定义|not defined/.test(i.title)).map((i) => i.title), [], "no 'variable is not defined' in B's checks");
}

{
  T.section("applying a block to a prompt that has not got it");
  const { X, S, A, B } = await setup();
  const cellA = A.c1.system.find((c) => /⟦limit:/.test(c.text));
  X.applyShare({ T: A, stage: "c1", pos: "system", cell: cellA, kind: "mp", name: "@call1·system_prompt·lim·y", members: [] });
  const b = X.blockByName("@call1·system_prompt·lim·y");
  T.eq(keys(B, "c1").filter((k) => X.blockLimitKeys(b).includes(k)), [], "B has not got the block's values yet");
  const cand = X.applyCandidates(b).find((c) => c.U === B);
  T.eq(cand && cand.state, "same", "B's own text equals what the block expands to with the values it would get, so applying changes nothing it holds ('same', not 'diff')");
  const n = X.applyBlockTo(b, [cand]);
  T.eq(n, 1, "applied to B");
  T.eq(X.blockLimitKeys(b).filter((k) => !B.L.c1[k]), [], "B got the values with it");
  T.eq(X.resolveVars(cellOf(X, B, "c1", "system", cellA.title).text, B, "c1"), X.resolveVars(cellA.text, A, "c1"), "and the cell reads the same as before");
  T.eq(X.seedLimitsOf(B).added, [], "taking them again adds nothing");
}

{
  T.section("a value B already has is never overwritten");
  const { X, A, B } = await setup();
  const cellA = A.c1.system.find((c) => /⟦limit:/.test(c.text));
  X.applyShare({ T: A, stage: "c1", pos: "system", cell: cellA, kind: "mp", name: "@call1·system_prompt·lim·z", members: [] });
  const b = X.blockByName("@call1·system_prompt·lim·z");
  const k = X.blockLimitKeys(b)[0];
  B.L.c1[k] = { min: 99, max: 99 };
  X.seedBlockLimits(B, b);
  T.eq(B.L.c1[k], { min: 99, max: 99 }, "B keeps its own value for " + k);
}

{
  T.section("a prompt that uses a block it cannot take the values from: told, with the way out");
  const { X, S, A, B } = await setup();
  const cellA = A.c1.system.find((c) => /⟦limit:/.test(c.text));
  X.applyShare({ T: A, stage: "c1", pos: "system", cell: cellA, kind: "mp", name: "@call1·system_prompt·lim·w", members: [] });
  const b = X.blockByName("@call1·system_prompt·lim·w");
  // B points at the block by hand (a text edit, not an apply): it lacks the values, A has them
  const cellB = B.c1.system.find((c) => c.title === cellA.title);
  cellB.text = "⟦" + b.name + "⟧";
  const r = X.runChecks(B);
  const withFix = r.items.filter((i) => i.fix && i.fix.act === "seed-limits");
  T.ok(withFix.length >= 1, "B's checks offer 'bring in the length values' (" + withFix.length + " item(s))");
  S.sel = B.id;
  const n = r.items.indexOf(withFix[0]);
  X.histClear(); X.histRun(() => X.ACT["check-fix"](el({ n: String(n) })));  // as the page runs a click
  T.eq(X.blockLimitKeys(b).filter((k) => !B.L.c1[k]), [], "pressing it gives B the values");
  T.eq(X.runChecks(B).items.filter((i) => i.fix && i.fix.act === "seed-limits").length, 0, "...and the offer is gone");
  X.ACT["undo"]();
  T.eq(X.blockLimitKeys(b).filter((k) => !B.L.c1[k]).length > 0, true, "Ctrl+Z takes them away again");
  // nobody to take them from
  const C = X.clone(B); C.id = "p-c"; C.name = "C"; X.S.tpls.push(C); C.L = X.newLimits();
  A.L.c1 = {}; B.L.c1 = {};
  const none = X.limitsToSeed(C, b);
  T.ok(none.add.length === 0 && none.none.length > 0, "with no prompt holding the values there is nothing to bring: " + none.none.length + " value(s) reported as having no source");
}

process.exitCode = T.done() ? 1 : 0;
