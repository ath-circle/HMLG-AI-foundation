// Applying a shared block to everyone in its scope (a group, or a marketplace) in one go.
//   node scripts/prompt-assistant/test_block_apply.mjs
import { bootClient } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: apply a shared block");
const el = (dataset, extra = {}) => ({ dataset, style: {}, ...extra });

async function setup() {
  const X = await bootClient();
  const S = X.S;
  const by = (code) => S.tpls.find((t) => t.code === code);
  X.histClear();
  return { X, S, by };
}
const roleCell = (t) => t.c1.system.find((c) => c.title.trim().toUpperCase() === "ROLE");

{
  T.section("a group block and its members");
  const { X, S, by } = await setup();
  const W = by(10), THD = by(11), AMZ = by(12), OVS = by(13);
  const text = roleCell(W).text;
  // set the scene: THD says the same thing, Amazon says something else, Overstock has no ROLE cell
  roleCell(THD).text = text;
  roleCell(AMZ).text = "A different role.";
  OVS.c1.system = OVS.c1.system.filter((c) => c.title.trim().toUpperCase() !== "ROLE");
  const m = X.shareState(W, "c1", "system", roleCell(W), { kind: "group", groupName: "Prod", groupSlug: "prod" });
  m.pick = {};
  X.applyShareFromModal(m);
  const g = S.groups[0], b = S.blocks[0];
  T.eq(g.members, [W.id], "the group starts with the one prompt");
  [THD, AMZ, OVS].forEach((t) => g.members.push(t.id));
  const by_ = Object.fromEntries(X.applyCandidates(b).map((c) => [c.U.name, c.state]));
  T.eq([by_[THD.name], by_[AMZ.name], by_[OVS.name]], ["same", "diff", "none"], "same text, different text, no such cell");
  T.ok(!(W.name in by_), "the prompt that already uses it is not a candidate");
  T.ok(!(by(24) && by(24).name in by_), "prompts outside the group are not either");

  const beforeTHD = X.toAirtable(THD)["Call 1 System Prompt"];
  const list = X.applyCandidates(b).filter((c) => c.state === "same" || c.state === "none");
  T.eq(X.applyBlockTo(b, list), 2, "apply to the 'same' and 'none' ones");
  T.eq(roleCell(THD).text, "⟦" + b.name + "⟧", "the matching cell became the reference");
  T.eq(X.toAirtable(THD)["Call 1 System Prompt"], beforeTHD, "...and what would be pushed did not change");
  const added = roleCell(OVS);
  T.ok(added && added.text === "⟦" + b.name + "⟧" && OVS.c1.system[OVS.c1.system.length - 1] === added, "the prompt without the cell got one at the end");
  T.ok(X.asm(OVS, OVS.c1.system, "c1").includes(text.slice(0, 40)), "...which expands to the block's text");
  T.eq(roleCell(AMZ).text, "A different role.", "the one that says something else was left alone");

  T.section("the library button");
  const m2 = X.libState({ sel: b.id });
  S.modal = m2;
  T.ok(X.libAuxHTML(m2).includes("应用到所选"), "the library offers it");
  X.CH["lib-apick"](el({ tid: AMZ.id }, { checked: true }));
  X.histRun(() => X.ACT["lib-apply"]());
  T.eq(roleCell(AMZ).text, "⟦" + b.name + "⟧", "ticking the different one replaces it");
  T.eq(X.applyCandidates(b).length, 0, "nobody is left");
  S.modal = null;
  X.histUndo(false);
  T.eq(roleCell(AMZ).text, "A different role.", "Ctrl+Z puts that back");
}

{
  T.section("apply to every member of a group");
  const { X, S, by } = await setup();
  const W = by(10), THD = by(11), AMZ = by(12);
  const text = roleCell(W).text;
  roleCell(THD).text = text;
  roleCell(AMZ).text = "Different.";
  const m = X.shareState(W, "c1", "system", roleCell(W), { kind: "group", groupName: "Prod", groupSlug: "prod" });
  m.pick = {};
  X.applyShareFromModal(m);
  const g = S.groups[0], b = S.blocks[0];
  g.members.push(THD.id, AMZ.id);
  const r = X.applyGroupBlocks(g);
  T.eq(r, { applied: 1, skipped: 1 }, "one applied, the different one skipped and counted");
  T.eq(roleCell(AMZ).text, "Different.", "what a person wrote is not overwritten");
  T.eq(X.applyGroupBlocks(g), { applied: 0, skipped: 1 }, "doing it again changes nothing");
  roleCell(THD).text = text;
  X.histRun(() => X.ACT["grp-apply"](el({ gid: g.id })));
  T.eq(roleCell(THD).text, "⟦" + b.name + "⟧", "the group button does the same from the Groups tab");
}

{
  T.section("a marketplace block and a schema block");
  const { X, S, by } = await setup();
  const W = by(10), F = S.tpls.find((t) => t.name === "Wayfair-0924");
  const m = X.shareState(W, "c1", "schema", X.schemaCell(W, "c1"));
  m.pick = {};                                           // only the first prompt for now
  const { b } = { b: X.applyShareFromModal(m).b };
  const mine = (list) => list.filter((x) => x.U.name === F.name);   // other prompts may share the schema, depending on what the backup holds
  const c = mine(X.applyCandidates(b));
  T.eq(c.map((x) => [x.U.name, x.state]), [[F.name, "same"]], "the test copy with the same schema is a candidate");
  const before = X.toAirtable(F);
  X.applyBlockTo(b, c);
  T.eq(F.c1.schema, "⟦" + b.name + "⟧", "it takes the reference");
  T.eq(X.changedKeys(X.toAirtable(F), before), [], "...without changing what it pushes");
  F.c1.schema = '{"type":"object","properties":{"x":{"type":"string"}}}';
  const c2 = mine(X.applyCandidates(b));
  T.eq(c2.map((x) => x.state), ["diff"], "a different schema would be replaced, and is flagged");
  F.c1.schema = "";
  T.eq(mine(X.applyCandidates(b)).map((x) => x.state), ["none"], "an empty schema just takes it");
  X.applyBlockTo(b, X.applyCandidates(b));
  T.eq(F.c1.schema, "⟦" + b.name + "⟧", "...and then holds the reference");
}

{
  T.section("a pull from Airtable links the shared blocks again");
  const { X, S, by } = await setup();
  const W = by(10), THD = by(11);
  const text = roleCell(W).text;
  roleCell(THD).text = text;
  const m = X.shareState(W, "c1", "system", roleCell(W), { kind: "group", groupName: "Prod", groupSlug: "prod" });
  m.pick = {};
  X.applyShareFromModal(m);
  const g = S.groups[0], b = S.blocks[0];
  g.members.push(THD.id);
  const tok = "⟦" + b.name + "⟧";
  // Airtable holds the expanded text
  S.at[W.id] = X.toAirtable(W);
  S.at[THD.id] = X.toAirtable(THD);
  const pushed = X.toAirtable(W)["Call 1 System Prompt"];
  T.eq(X.pullFromSnapshot(W), 1, "pulling a prompt reports one block linked");
  T.eq(roleCell(W).text, tok, "the ROLE cell is the reference again, not plain text");
  T.eq(X.toAirtable(W)["Call 1 System Prompt"], pushed, "...and the row still reads exactly what Airtable holds");
  // somebody changed that cell in Airtable: it is NOT linked
  const row = X.toAirtable(THD);
  row["Call 1 System Prompt"] = row["Call 1 System Prompt"].replace(text.slice(0, 20), "CHANGED IN AIRTABLE");
  S.at[THD.id] = row;
  T.eq(X.pullFromSnapshot(THD), 0, "a cell that no longer matches the block stays plain text");
  T.ok(!roleCell(THD).text.includes("⟦@"), "...nothing a person wrote is replaced");
  T.ok(roleCell(THD).text.includes("CHANGED IN AIRTABLE"), "...it holds Airtable's text");
}

{
  T.section("a pull also makes shared blocks of cells that prompts of one marketplace hold word for word");
  const { X, S, by } = await setup();
  const W = by(10), THD = by(11), AMZ = by(12);
  // two prompts of one marketplace say the same thing in ROLE; a third (another marketplace) too, but it must not join
  THD.base = W.base; THD.marketplace = W.marketplace;
  const text = roleCell(W).text;
  roleCell(THD).text = text;
  roleCell(AMZ).text = text;
  T.eq(S.blocks.length, 0, "no shared block yet");
  S.at[W.id] = X.toAirtable(W);
  const pushedBefore = X.toAirtable(W)["Call 1 System Prompt"];
  X.pullFromSnapshot(W);
  const auto = X.autoShareBlocks([W]);
  const role = S.blocks.find((b) => b.pos === "system" && b.stage === "c1" && /role/.test(b.name));
  T.ok(auto.made >= 1 && !!role, "the pull made a shared block of the ROLE cell (" + auto.made + " new, " + auto.linked + " references)");
  T.eq(roleCell(W).text, "⟦" + role.name + "⟧", "the pulled prompt references it");
  T.eq(roleCell(THD).text, "⟦" + role.name + "⟧", "...and so does the other prompt of the marketplace with the same words");
  T.ok(!roleCell(AMZ).text.includes("⟦@"), "a prompt of another marketplace is left alone");
  T.eq(X.toAirtable(W)["Call 1 System Prompt"], pushedBefore, "what would be pushed is unchanged");
  const again = X.autoShareBlocks([W]);
  T.eq(again.made, 0, "a second pull makes nothing new");
  // a cell that differs is never touched
  roleCell(THD).text = "A different role.";
  S.at[THD.id] = X.toAirtable(THD);
  const before = S.blocks.length;
  X.pullFromSnapshot(THD);
  X.autoShareBlocks([THD]);
  T.ok(roleCell(THD).text === "A different role." && S.blocks.length >= before, "a cell that differs stays plain text");
}

process.exitCode = T.done() ? 1 : 0;
