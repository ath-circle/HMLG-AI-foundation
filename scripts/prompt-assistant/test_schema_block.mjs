// The Output Schema as a shared block: one schema text for several prompts.
//   node scripts/prompt-assistant/test_schema_block.mjs
import { bootClient, backup } from "./harness.mjs";
import { FakeWorld } from "./fakes.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: shared Output Schema");
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });

async function setup() {
  const X = await bootClient();
  const S = X.S;
  const W = S.tpls.find((t) => t.code === 10), F = S.tpls.find((t) => t.name === "Wayfair-0924");
  S.sel = W.id; S.stage = "c1"; X.histClear();
  return { X, S, W, F };
}
const share = (X, W, stage = "c1") => {
  const m = X.shareState(W, stage, "schema", X.schemaCell(W, stage));
  return { m, ...X.applyShareFromModal(m) };
};

{
  T.section("sharing a schema");
  const { X, S, W, F } = await setup();
  const before = X.toAirtable(W), beforeF = X.toAirtable(F);
  const m = X.shareState(W, "c1", "schema", X.schemaCell(W, "c1"));
  T.ok(X.shareCandidates(m).some((c) => c.U === F && c.same), "the test copy has the same schema, so it is offered and ticked");
  T.eq(m.name, "@call1·output_schema·schema·wayfair", "the block gets a readable name");
  T.ok(!X.shareProblem(m), "nothing stops it");
  const { b, n } = X.applyShareFromModal(m);
  T.eq([b.pos, b.stage, b.kind, n], ["schema", "c1", "mp", 2], "a marketplace block for the schema, used by 2 prompts");
  T.eq([W.c1.schema, F.c1.schema], ["⟦" + b.name + "⟧", "⟦" + b.name + "⟧"], "both prompts now hold the reference");
  T.eq(X.changedKeys(X.toAirtable(W), before), [], "what would be pushed for the first prompt is unchanged");
  T.eq(X.changedKeys(X.toAirtable(F), beforeF), [], "...and for the second");
  T.eq(X.status(W).k, "ok", "so both still read 'in step with Airtable'");
  T.ok(X.schemaObj(W, "c1") && X.nodesOf(W, "c1").length > 3, "the field table still reads the schema through the block");
  T.eq(X.blockUsers(b).map((u) => u.T.name).sort(), [F.name, W.name].sort(), "the library lists both users");
  T.ok(!X.blockProblems(b).some((p) => p.sev === "error"), "the block has no errors");
  T.ok(!X.runChecks(W).items.some((i) => /JSON/.test(i.title)), "the checks do not mistake the reference for broken JSON");
  T.ok(/Output Schema/.test(X.libAuxHTML({ sel: b.id })), "the library's detail view renders it");

  T.section("editing a shared schema");
  X.addField(W, "c1", { name: "zz_extra", kind: "text", required: false, validation: false, scaffold: false });
  T.eq(W.c1.schema, "⟦" + b.name + "⟧", "adding a field from one prompt keeps the reference");
  T.ok(b.text.includes("zz_extra"), "...and writes the field into the block");
  T.ok(X.schemaText(F, "c1").includes("zz_extra"), "the other prompt has the field too");
  T.ok(X.changedKeys(X.toAirtable(F), beforeF).includes("Call 1 Output Schema"), "so its push would change");
  X.IN["schema-text"](el({ stage: "c1" }, { value: b.text.replace("zz_extra", "zz_other") }));
  T.ok(X.schemaText(F, "c1").includes("zz_other") && W.c1.schema.startsWith("⟦@"), "typing in the JSON editor edits the block");
  X.renameNode(W, "c1", "zz_other", "zz_renamed", []);
  T.ok(X.schemaText(F, "c1").includes("zz_renamed") && W.c1.schema.startsWith("⟦@"), "renaming a field from one prompt renames it in the shared schema");
  X.setRequired(W, "c1", "zz_renamed", true);
  T.ok(JSON.parse(X.schemaText(F, "c1")).required.includes("zz_renamed"), "making it required too");
  X.removeNode(W, "c1", "zz_renamed", {});
  T.ok(!X.schemaText(F, "c1").includes("zz_renamed") && W.c1.schema.startsWith("⟦@"), "and deleting it");
  X.addField(W, "c1", { name: "zz_other", kind: "text", required: false, validation: false, scaffold: false });

  T.section("leaving the block");
  const f = X.findCell("schema:c1");
  T.ok(f && f.pos === "schema", "the schema is addressable like a cell");
  X.ACT["cell-detach"](el({ id: "schema:c1" }));
  T.ok(!W.c1.schema.startsWith("⟦@") && W.c1.schema.includes("zz_other"), "detaching makes this prompt's schema local, with the text it had");
  X.IN["schema-text"](el({ stage: "c1" }, { value: W.c1.schema.replace("zz_other", "zz_mine") }));
  T.ok(X.schemaText(F, "c1").includes("zz_other") && !X.schemaText(F, "c1").includes("zz_mine"), "editing it no longer touches the other prompt");

  T.section("deleting the block");
  X.deleteBlock(b);
  T.ok(!F.c1.schema.startsWith("⟦@") && F.c1.schema.includes("zz_other"), "the other prompt gets the text back as its own");
}

{
  T.section("flatten and unlink leave other prompts alone");
  const { X, W, F } = await setup();
  const { b } = share(X, W);
  const txt = b.text;
  X.flattenStage(F, "c1");
  T.ok(!F.c1.schema.startsWith("⟦@") && X.schemaText(F, "c1") === X.schemaText(W, "c1"), "flatten makes the schema local to that prompt");
  T.eq(b.text, txt, "...and the shared text is untouched");
  T.eq(W.c1.schema, "⟦" + b.name + "⟧", "the first prompt still shares");
}

{
  T.section("choosing an existing shared schema");
  const { X, S, W, F } = await setup();
  const { b } = share(X, W);
  X.ACT["cell-detach"](el({ id: "schema:c1" }));        // W leaves
  S.sel = W.id;
  T.ok(X.blocksFor(W, "c1", "schema").includes(b), "it is offered in the 'use a shared block' menu");
  X.CH["schema-use-block"](el({ stage: "c1" }, { value: b.name }));
  T.eq(W.c1.schema, "⟦" + b.name + "⟧", "choosing it puts the reference in");
  T.eq(X.blocksFor(F, "c2", "schema").length, 0, "a Call 1 schema block is not offered for Call 2");
}

{
  T.section("undo, and a Call 2 schema");
  const { X, S, W } = await setup();
  const orig = W.c1.schema;
  X.histRun(() => share(X, W));
  T.ok(W.c1.schema.startsWith("⟦@"), "shared");
  X.histUndo(false);
  T.eq([W.c1.schema, S.blocks.length], [orig, 0], "Ctrl+Z puts the schema back and removes the block");
  const r2 = share(X, W, "c2");
  T.eq(r2.b.name, "@call2·output_schema·schema·wayfair", "a Call 2 schema is its own block");
  T.ok(!X.runChecks(W).items.some((i) => /JSON/.test(i.title)), "no JSON complaints with a shared Call 2 schema");
}

{
  T.section("it survives a save and a reload");
  const world = new FakeWorld({ backup: backup() });
  const X = await bootClient({ world });
  const W = X.S.tpls.find((t) => t.code === 10);
  const { b } = share(X, W);
  const want = X.toAirtable(W)["Call 1 Output Schema"];
  await X.sbFlush();
  const Y = await bootClient({ world });
  const W2 = Y.S.tpls.find((t) => t.code === 10);
  T.ok(Y.S.blocks.some((x) => x.name === b.name && x.pos === "schema"), "the block comes back from Supabase");
  T.eq(W2.c1.schema, "⟦" + b.name + "⟧", "the prompt still holds the reference");
  T.eq(Y.toAirtable(W2)["Call 1 Output Schema"], want, "...and expands to the same schema");
}

process.exitCode = T.done() ? 1 : 0;
