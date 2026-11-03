// The page's own flows, end to end: the page's real scripts + the real Edge Function handler + a fake Airtable/Supabase.
//   node scripts/prompt-assistant/test_client.mjs
import { bootClient, backup } from "./harness.mjs";
import { FakeWorld, RETIRE } from "./fakes.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant page");
const newWorld = () => new FakeWorld({ backup: backup() });
const pmRow = (world, code) => world.table("Prompt Manager").records.find((r) => r.fields["Prompt Code"] === code);
const byCode = (X, code) => X.S.tpls.find((t) => t.code === code);
const rowJson = (world, code) => JSON.stringify(pmRow(world, code).fields);

// the page's push flow, as a person drives it
async function push(X, t, { publish = false, confirm = "", ack = false, giBt } = {}) {
  X.S.sel = t.id;
  await X.ACT["push-open"]();
  const m = X.S.modal;
  if (m.phase !== "review") return m;
  m.publish = publish; m.confirm = confirm; m.ack = ack;
  if (giBt !== undefined) m.giBt = giBt;
  if (!X.canPush(m)) return m;
  await X.runPush();
  return X.S.modal;
}

/* -------------------------------------------------------------- start up */
{
  T.section("start up: import, save, open again");
  const world = newWorld();
  const X = await bootClient({ world });
  const rows = backup().pm.filter((r) => r.fields.Marketplace && r.fields["Prompt Name"]);
  T.eq(X.S.tpls.length, rows.length, "every real Prompt Manager row is imported (" + rows.length + ")");
  T.ok(X.S.tpls.every((t) => X.status(t).k === "ok"), "each imported prompt is exactly what Airtable holds (cells join back byte for byte)");
  T.ok(X.S.tpls.every((t) => t.unsplit === 0), "no field had to stay unsplit");
  T.ok(X.S.tpls.every((t) => /^p-rec/.test(t.id) && t.airtableId === t.id.slice(2)), "ids come from the Airtable record id");
  T.eq(X.sbPending(X.sbScan()).length, rows.length, "nothing is in Supabase yet: every imported prompt is pending");
  T.ok(X.S.tpls.some((t) => t.live), "live versions are read from Live Info");   // (which rows are live depends on Airtable at backup time, so only "some" is asserted)
  await X.sbFlush();
  T.eq(world.docs.size, rows.length, "the first save creates one document per prompt");
  T.ok(X.sbScan().every((d) => d.state === "clean"), "...and everything is clean afterwards (even though Postgres reorders JSON keys)");
  // a second browser opens the page
  const Y = await bootClient({ world });
  T.eq(Y.S.tpls.map((t) => t.id).sort(), X.S.tpls.map((t) => t.id).sort(), "a second browser sees the same prompts");
  T.ok(Y.sbScan().every((d) => d.state === "clean"), "opening from the stored documents leaves nothing to save");
  T.ok(Y.S.tpls.every((t) => Y.status(t).k === "ok"), "...and every prompt is still in step with Airtable");
  const a = X.S.tpls.find((t) => t.code === 10), b = Y.S.tpls.find((t) => t.code === 10);
  T.eq(Y.toAirtable(b), X.toAirtable(a), "a prompt rebuilt from its document assembles to the same text");
  T.ok(Object.values(world.docs).length === 0 && [...world.docs.values()].every((d) => d.body.last && d.body.airtableId), "documents carry the Airtable id and the last-seen snapshot");
}

{
  T.section('saving: a save with nothing to do must not stop later saves');
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  await X.sbFlush();
  await X.sbFlush();
  const wf = byCode(X, 10);
  wf.c1.system[1].text += ' LATER.';
  await X.sbFlush();
  T.ok(JSON.stringify(world.docs.get('prompt|' + wf.id).body).includes('LATER.'), 'after empty saves, a later edit is still saved');
}

/* -------------------------------------------------------------- edits are saved */
{
  T.section("editing and saving");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const wf = byCode(X, 10);
  const key = "prompt:" + wf.id;
  const rev0 = X.S.sb.docs[key].rev;
  wf.c1.system[1].text += " Extra.";
  T.eq(X.sbScan().find((d) => d.key === key).state, "dirty", "an edit makes the document dirty");
  T.ok(X.status(wf).k === "dirty", "...and the prompt differs from Airtable");
  await X.sbFlush();
  T.eq(X.S.sb.docs[key].rev, rev0 + 1, "saving bumps rev");
  T.eq(world.docs.get(key.replace(":", "|")).rev, rev0 + 1, "...in Supabase too");
  // a shared block
  const role = wf.c1.system[0];
  const m = { tid: wf.id, stage: "c1", pos: "system", cellId: role.id, kind: "mp" };
  X.applyShare({ T: wf, stage: "c1", pos: "system", cell: role, kind: "mp", name: X.blockNameFor("c1", "system", "ROLE", "wayfair"), members: X.shareCandidates(m).filter((c) => c.same).map((c) => ({ U: c.U, cell: c.cell })) });
  const before = X.toAirtable(wf);
  T.ok(X.S.blocks.length === 1 && /⟦@/.test(role.text), "ROLE is a shared block now");
  await X.sbFlush();
  T.ok([...world.docs.keys()].some((k) => k.startsWith("block|")), "the block is stored as its own document");
  const Y = await bootClient({ world });
  const wf2 = byCode(Y, 10);
  T.eq(Y.S.blocks.length, 1, "another browser gets the shared block");
  T.eq(Y.toAirtable(wf2)["Call 1 System Prompt"], before["Call 1 System Prompt"], "tokens are expanded the same way after a reload");
  const b1 = X.S.blocks[0];
  b1.text += " More.";
  T.eq(X.sbScan().filter((d) => d.state === "dirty").map((d) => d.kind), ["block"], "editing a block dirties only the block document");
  await X.sbFlush();
  X.deleteBlock(b1);
  T.eq(X.sbRemovedKeys().length, 1, "a block deleted here is queued for deletion in Supabase");
  await X.sbFlush();
  T.ok(![...world.docs.keys()].some((k) => k.startsWith("block|")), "...and then it is gone from Supabase");
}

/* -------------------------------------------------------------- push */
{
  T.section("push: an untouched prompt changes nothing in Airtable");
  const world = newWorld();
  const X = await bootClient({ world });
  for (const code of [10, 11, 12, 13, 22, 24, 35]) {
    const t = byCode(X, code);
    const before = rowJson(world, code);
    const m = await push(X, t);
    T.ok(m.phase === "done", "#" + code + " " + t.name + ": pushed");
    T.eq(rowJson(world, code), before, "#" + code + ": Airtable's row is byte for byte what it was");
  }
}
{
  T.section("push: a change, then drift");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const wf = byCode(X, 10);
  wf.c1.system[1].text += " ADDED.";
  const m = await push(X, wf);
  T.eq(m.phase, "done", "push ok");
  T.ok(pmRow(world, 10).fields["Call 1 System Prompt"].includes("ADDED."), "the new text is in Airtable");
  T.eq(X.status(wf).k, "ok", "the prompt is in step with Airtable afterwards");
  await X.sbFlush();
  T.ok(X.S.sb.docs["prompt:" + wf.id].rev >= 2 && JSON.parse(X.S.sb.docs["prompt:" + wf.id].body).last["Call 1 System Prompt"].includes("ADDED."), "the saved document remembers what Airtable now holds");
  T.ok(/逐字一致/.test(m.result.verify), "the read-back is compared with what was sent: " + m.result.verify);
  // somebody edits the row in Airtable
  pmRow(world, 10).fields["Call 1 System Prompt"] += "\nSOMEONE ELSE";
  wf.c1.system[1].text += " MINE.";
  X.S.sel = wf.id;
  await X.ACT["push-open"]();
  const m2 = X.S.modal;
  T.eq(m2.phase, "review", "the push dialog reads the row again first");
  T.eq(X.status(wf).k, "drift", "an edit made in Airtable is noticed");
  T.ok(!X.canPush(m2), "pushing is blocked until the person confirms the overwrite");
  m2.ack = true;
  T.ok(X.canPush(m2), "...and allowed once they do");
  X.S.modal = null;
  // pull instead
  X.pullFromSnapshot(wf);
  T.ok(wf.c1.system.map((c) => c.text).join("").includes("SOMEONE ELSE") && !wf.c1.system.map((c) => c.text).join("").includes("MINE."), "pulling takes Airtable's version");
  T.eq(X.status(wf).k, "ok", "...and the prompt is in step again");
}
{
  T.section("push: a new prompt, a new marketplace option");
  const world = newWorld();
  const env = { ...world.env };
  const X = await bootClient({ world, env });
  await X.sbFlush();
  const wf = byCode(X, 10);
  const fork = X.forkTemplate(wf, "zz9", false);
  X.S.tpls.push(fork);
  let m = await push(X, fork);
  T.eq(m.phase, "error", "without the schema token the server refuses a Marketplace that Prompt Manager has no option for (the page no longer checks it itself)");
  T.eq(m.error && m.error.code, "OPTION_MISSING", "...with the reason the server gives");
  T.ok(!world.calls.some((c) => c.method === "POST" && c.url.includes("Prompt%20Manager")), "nothing was written to Airtable");
  X.S.modal = null;
  // the admin configures the schema token
  env.AIRTABLE_SCHEMA_TOKEN = "at-schema";
  await X.__h.open();
  X.S.sb.auto = false;
  const fork2 = X.S.tpls.find((t) => t.name === "Wayfair-zz9") || (() => { const f = X.forkTemplate(byCode(X, 10), "zz9", false); X.S.tpls.push(f); return f; })();
  T.ok(X.S.caps.createOptions, "the page learns that options can be created");
  const n0 = world.table("Prompt Manager").records.length;
  m = await push(X, fork2, { publish: true, giBt: true });
  T.eq(m.phase, "done", "push + publish ok");
  T.eq(world.table("Prompt Manager").records.length, n0 + 1, "a new row was created");
  T.ok(Number.isInteger(fork2.code) && fork2.airtableId && /^rec/.test(fork2.airtableId), "the prompt got its Prompt Code #" + fork2.code + " and Airtable id");
  T.ok(["Prompt Manager", "Generation Items"].every((t) => world.table(t).meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-zz9")), "the option exists in both tables");
  T.ok(!world.table("Batches").meta.fields.find((f) => f.name === "Marketplace").options.choices.some((c) => c.name === "Wayfair-zz9"), "and Batches is left alone");
  T.eq([world.table("Generation Items").records.length, world.table("Batches").records.length], [0, 0], "the throwaway records are gone");
  T.ok(fork2.live && fork2.live.c2 > 0, "published: live versions " + JSON.stringify(fork2.live));
  T.ok(X.S.opts.gi.has("Wayfair-zz9"), "the page's Generation Items option list is updated");
  await X.sbFlush();
  const Y = await bootClient({ world, env });
  const again = Y.S.tpls.find((t) => t.airtableId === fork2.airtableId);
  T.ok(again && again.id === fork2.id && Y.status(again).k === "ok", "another browser pairs the document with the Airtable row");
  T.eq(Y.S.tpls.filter((t) => t.airtableId === fork2.airtableId).length, 1, "...exactly once");
}
{
  T.section("push: a production prompt needs its name typed to publish");
  const world = newWorld();
  const X = await bootClient({ world });
  const wf = byCode(X, 10);
  wf.c1.system[1].text += " PROD.";
  X.S.sel = wf.id;
  await X.ACT["push-open"]();
  const m = X.S.modal;
  m.publish = true;
  T.ok(!X.canPush(m), "publishing a production prompt is blocked until the marketplace is typed");
  m.confirm = "Wayfair";
  T.ok(X.canPush(m), "...and allowed after");
  await X.runPush();
  T.eq(X.S.modal.phase, "done", "published");
  T.ok(wf.live && wf.live.c1 > 33, "new live versions: " + JSON.stringify(wf.live));
  // another row of the same marketplace has its Publish box ticked
  const other = world.table("Prompt Manager").records.find((r) => r.fields.Marketplace === "Wayfair" && r.fields["Prompt Code"] !== 10);
  if (other) {
    other.fields.Publish = true;
    wf.c1.system[1].text += " AGAIN.";
    const m2 = await push(X, wf, { publish: true, confirm: "Wayfair" });
    T.eq(m2.phase, "error", "a row somebody else ticked blocks the publish");
    T.eq(m2.error.code, "OTHERS_PENDING", "...with a reason the page can explain");
    T.ok(X.errorHint(m2.error).includes("Publish"), "...and what to do about it");
    T.ok(pmRow(world, 10).fields["Call 1 System Prompt"].includes("AGAIN."), "(the row itself was pushed before the publish step)");
  }
}
{
  T.section("push: a locked Airtable field names itself");
  const world = newWorld();
  const X = await bootClient({ world });
  world.lockedFields.add("Call 1 Model");
  const wf = byCode(X, 10);
  wf.c1.model = X.DATA.options.c1model[0] === wf.c1.model ? X.DATA.options.c1model[1] : X.DATA.options.c1model[0];
  const m = await push(X, wf);
  T.eq(m.phase, "error", "the push fails");
  T.eq(m.error.code, "FIELD_NOT_WRITABLE", "...saying which kind of problem");
  T.eq(m.error.body && m.error.body.field, "Call 1 Model", "...and which field (the server says it; the page no longer words a hint for it)");
  T.ok(m.steps.some((s) => s.st === "err"), "the failing step is marked");
}

{
  T.section("a shared block: push everything it touches");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const wf = byCode(X, 10), t24 = byCode(X, 24);
  const role = wf.c1.system[0];
  const m = { tid: wf.id, stage: "c1", pos: "system", cellId: role.id, kind: "mp" };
  const b = X.applyShare({ T: wf, stage: "c1", pos: "system", cell: role, kind: "mp", name: X.blockNameFor("c1", "system", "ROLE", "wayfair"), members: X.shareCandidates(m).filter((c) => c.same).map((c) => ({ U: c.U, cell: c.cell })) });
  T.eq(X.usedTemplates(X.blockUsers(b)).length, 2, "Wayfair-all and Wayfair-0924 share ROLE");
  await X.sbFlush();
  b.text += " SHARED EDIT.";
  T.eq([wf, t24].map((t) => X.status(t).k), ["dirty", "dirty"], "editing the block makes both prompts differ from Airtable");
  // somebody edits one of the two rows in Airtable
  pmRow(world, 24).fields["Call 2 System Prompt"] += " BEHIND YOUR BACK";
  const r = await X.pushAffected(b);
  T.eq(r.pushed.map((t) => t.name), ["Wayfair-all"], "the prompt that can be pushed is pushed");
  T.eq(r.skipped.map(([t, why]) => t.name + ": " + why), ["Wayfair-0924: Airtable 里被人改过，要先看对比"], "the one whose Airtable row changed is skipped, with the reason");
  T.ok(pmRow(world, 10).fields["Call 1 System Prompt"].includes("SHARED EDIT."), "the pushed row has the new block text");
  T.ok(!pmRow(world, 24).fields["Call 1 System Prompt"].includes("SHARED EDIT."), "the skipped row was not touched");
  T.ok(world.calls.every((c) => !c.url.includes("sync-prompts")), "nothing was published");
}

/* -------------------------------------------------------------- retire and delete */
{
  T.section("delete: retire first, then confirm twice");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const am = byCode(X, 12);
  X.S.sel = am.id;
  await X.ACT["del-open"]();
  let m = X.S.modal;
  T.eq(m.phase, "check", "the dialog first asks Supabase what is live");
  T.eq(m.active.length, 2, "Amazon-all has live versions: " + X.activeText(m.active));
  T.ok(!X.MODALS.delprompt(m).foot.includes('id="del-next" data-act="del-next" disabled') === false, "continue is disabled until it is retired");
  T.ok(X.MODALS.delprompt(m).body.includes("必须先停用"), "the dialog says why");
  T.ok(!X.delRetireOk(m), "a production prompt needs its marketplace typed before it can be retired");
  m.retireConfirm = "Amazon";
  await X.ACT["del-retire"]();
  m = X.S.modal;
  T.eq(m.phase, "check", "retired");
  T.ok(am.retired && !am.live && am.scopes.length === 0, "the prompt is retired, nothing live");
  T.eq(pmRow(world, 12).fields.Scope.length, 1, "Airtable's Scope is the REMOVE row");
  T.eq(X.S.at[am.id].Scope, RETIRE, "the page knows");
  T.eq(m.active, [], "Supabase confirms nothing is live");
  m.ack = true;
  await X.ACT["del-next"]();
  T.eq(X.S.modal.phase, "confirm2", "first confirmation done, second one asks for the name");
  X.S.modal.typed = "wrong";
  await X.ACT["del-go"]();
  T.ok(X.S.tpls.includes(am), "a wrong name deletes nothing");
  X.S.modal.typed = am.name;
  const n = X.S.tpls.length;
  await X.ACT["del-go"]();
  T.eq(X.S.modal.phase, "done", "deleted");
  T.eq(X.S.tpls.length, n - 1, "the prompt is gone from the page");
  T.ok(!pmRow(world, 12), "...from Airtable");
  T.ok(![...world.docs.keys()].some((k) => k.includes(am.id)), "...and its source document from Supabase");
  T.ok(X.S.groups.every((g) => !g.members.includes(am.id)), "...and from groups");
}
{
  T.section("delete: refused while live; a prompt that never reached Airtable");
  const world = newWorld();
  const X = await bootClient({ world });
  const wf = byCode(X, 10);
  // the page's own guard, and the server's
  X.S.sel = wf.id;
  await X.ACT["del-open"]();
  const m = X.S.modal;
  m.typed = wf.name;
  await X.ACT["del-go"]();
  T.ok(X.S.tpls.includes(wf) && pmRow(world, 10), "the page will not go on while versions are live");
  try { await X.API.call("delete_prompt", { recordId: wf.airtableId, confirmName: wf.name }); T.ok(false, "the server must refuse too"); } catch (e) { T.eq(e.code, "STILL_LIVE", "the server refuses too (STILL_LIVE)"); }
  X.S.modal = null;
  const fork = X.forkTemplate(wf, "dd1", false);
  X.S.tpls.push(fork);
  await X.sbFlush();
  T.ok(world.docs.has("prompt|" + fork.id), "an unpushed prompt has a document");
  X.S.sel = fork.id;
  await X.ACT["del-open"]();
  const m2 = X.S.modal;
  T.eq(X.delInfo(fork, m2.active).inAirtable, false, "it is not in Airtable");
  m2.ack = true; await X.ACT["del-next"](); X.S.modal.typed = fork.name;
  await X.ACT["del-go"]();
  T.eq(X.S.modal.phase, "done", "deleted without touching Airtable");
  T.ok(!world.docs.has("prompt|" + fork.id), "its document is gone");
  T.ok(world.calls.every((c) => !(c.method === "DELETE")), "no Airtable DELETE was sent");
}

/* -------------------------------------------------------------- two people */
{
  T.section("two browsers: conflicts and duplicate imports");
  const world = newWorld();
  const A = await bootClient({ world });
  const B = await bootClient({ world });
  await A.sbFlush();                                   // A creates every document
  T.eq(world.docs.size, A.S.tpls.length, "A saved first");
  B.S.sb.auto = false;
  await B.sbFlush();                                   // B tries to create the same ones
  T.eq(B.S.tpls.length, A.S.tpls.length, "B ends up with the same prompts (duplicates dropped, A's documents adopted)");
  T.eq(world.docs.size, A.S.tpls.length, "...and Supabase still has one document per row");
  T.ok(B.sbScan().every((d) => d.state === "clean"), "...and B has nothing pending");

  const a = byCode(A, 11), b = byCode(B, 11);
  a.c1.system[1].text += " A.";
  b.c1.system[1].text += " B.";
  await A.sbFlush();
  await B.sbFlush();
  const key = "prompt:" + b.id;
  T.eq(B.sbScan().find((d) => d.key === key).state, "conflict", "B changed what A had saved: a conflict, not an overwrite");
  T.ok(world.docs.get("prompt|" + b.id).body.c1.system[1].text.includes(" A.") && !world.docs.get("prompt|" + b.id).body.c1.system[1].text.includes(" B."), "Supabase still holds A's text");
  T.ok(B.sbBlockers(b).length === 1, "B cannot push that prompt until it is resolved");
  B.sbPull(key);
  T.ok(b.c1.system[1].text.includes(" A.") && !b.c1.system[1].text.includes(" B."), "pulling takes A's version");
  T.eq(B.sbScan().find((d) => d.key === key).state, "clean", "...and is clean");
  b.c1.system[1].text += " B2.";
  await B.sbFlush();
  T.eq(A.sbScan().find((d) => d.key === key).state, "clean", "(A does not know yet: nobody told it)");
  await A.refreshDocs({ quiet: true });
  T.eq(A.sbScan().find((d) => d.key === key).state, "behind", "after A checks, B's newer save shows as 'behind'");
  // mine wins
  a.c1.system[1].text += " A2.";
  T.eq(A.sbScan().find((d) => d.key === key).state, "conflict", "A edits again on top of an old copy: conflict");
  A.sbOverwrite(key);
  await A.sbFlush();
  T.ok(world.docs.get("prompt|" + b.id).body.c1.system[1].text.includes(" A2."), "'mine wins' saves A's text on top");
  // somebody deletes a block's document
  const wf = byCode(A, 10);
  const role = wf.c1.system[0];
  A.applyShare({ T: wf, stage: "c1", pos: "system", cell: role, kind: "mp", name: A.blockNameFor("c1", "system", "ROLE", "wayfair"), members: [] });
  await A.sbFlush();
  await B.refreshDocs({ quiet: true });
  T.eq(B.S.blocks.length, 1, "B picks up the block A created (adopted on refresh)");
  T.ok(B.S.blocks[0].text === A.S.blocks[0].text, "...with its text");
}

/* -------------------------------------------------------------- refresh Airtable */
{
  T.section("refreshing Airtable: new rows, vanished rows");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  // a colleague adds a row in Airtable, another deletes one
  const src = pmRow(world, 10);
  const newRec = { id: "recNEWNEWNEW0001", createdTime: "x", fields: { ...JSON.parse(JSON.stringify(src.fields)), "Prompt Name": "Wayfair-colleague", "Prompt Code": 99, Marketplace: "Wayfair-xingyuan", "Live Info": "", "Live Status": "Not Published" } };
  world.table("Prompt Manager").records.push(newRec);
  const gone = pmRow(world, 13);
  world.table("Prompt Manager").records.splice(world.table("Prompt Manager").records.indexOf(gone), 1);
  const n = X.S.tpls.length;
  await X.refreshAirtable();
  T.eq(X.S.tpls.length, n + 1, "the new Airtable row is imported");
  const nw = X.S.tpls.find((t) => t.name === "Wayfair-colleague");
  T.ok(nw && nw.code === 99 && X.status(nw).k === "ok", "...in step with Airtable");
  const orphan = byCode(X, 13);
  T.ok(orphan.orphan && X.status(orphan).k === "drift", "a row deleted in Airtable is flagged on the page, not silently dropped");
  T.ok(X.S.tpls.includes(orphan), "(and the prompt itself is kept)");
}

/* -------------------------------------------------------------- pull everything that differs */
{
  T.section("pull from Airtable: every prompt that differs, in one go");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const a = byCode(X, 10), b = byCode(X, 11), c = byCode(X, 12);
  const text = (t) => t.c1.system.map((x) => x.text).join("");
  X.S.sel = a.id;
  const before = X.S.tpls.map((t) => t.id + ":" + X.status(t).k).join();
  // a: edited in Airtable only. b: edited here only. c: edited in both places, and its scope changed in Airtable
  pmRow(world, 10).fields["Call 1 System Prompt"] += "\nAIRTABLE-A";
  b.c1.system[0].text += " MINE-B.";
  pmRow(world, 12).fields["Call 1 System Prompt"] += "\nAIRTABLE-C";
  c.c1.system[0].text += " MINE-C.";
  await X.ACT["pullat-open"]();
  const m = X.S.modal;
  T.eq(m && m.type + "/" + m.phase, "pullat/review", "the dialog reads Airtable again and lists what differs");
  const by = (t) => m.items.find((d) => d.T === t);
  T.ok(by(a) && by(a).theirs.length && !by(a).mine.length, "a: only Airtable changed it");
  T.ok(by(b) && !by(b).theirs.length && by(b).mine.length, "b: only I changed it");
  T.ok(by(c) && by(c).theirs.length && by(c).mine.length, "c: both changed it");
  T.eq(m.items.length, 3, "prompts that are in step are not listed (" + m.items.length + ")");
  T.eq(m.sel.size, 3, "all are ticked to begin with");
  { const h = X.MODALS.pullat(m).body; T.ok(/没推送的改动|not pushed/.test(h), "the ones that would lose unpushed edits are called out" + (/pblock/.test(h) ? "" : " (no warning block)")); }
  X.CH["pullat-pick"]({ checked: false, dataset: { id: b.id } });
  X.ACT["pullat-go"]();
  T.eq(X.S.modal, null, "the dialog closed");
  T.ok(text(a).includes("AIRTABLE-A") && text(c).includes("AIRTABLE-C") && !text(c).includes("MINE-C."), "a and c now hold Airtable's text");
  T.ok(text(b).includes("MINE-B."), "b, which was unticked, keeps my edit");
  T.eq([X.status(a).k, X.status(c).k, X.status(b).k], ["ok", "ok", "dirty"], "a and c are in step again, b is still unpushed");
  T.eq(before.includes("drift"), false, "(to start with nothing was out of step)");
  // pulling is a step Ctrl+Z takes back
  X.histClear(); X.histRun(() => { pmRow(world, 10).fields["Call 1 System Prompt"] += "\nAGAIN"; });
  await X.ACT["pullat-open"]();
  const m2 = X.S.modal;
  T.eq(m2.items.map((d) => d.T.code).sort(), [10, 11], "a second look: a differs again, b is still listed");
  X.histClear(); X.histRun(() => X.ACT["pullat-go"]());
  T.ok(text(a).includes("AGAIN"), "pulled");
  X.ACT["undo"]();
  T.ok(!text(a).includes("AGAIN"), "Ctrl+Z puts the previous text back");
  X.S.modal = null;
  await X.ACT["pullat-open"]();
  const m3 = X.S.modal;
  X.S.modal = null;
  T.ok(m3.items.length >= 1, "...and after the undo the prompt is listed again (it differs from Airtable)");
  // nothing differs
  const w2 = newWorld();
  const Y = await bootClient({ world: w2 });
  await Y.sbFlush();
  await Y.ACT["pullat-open"]();
  T.eq([Y.S.modal.phase, Y.S.modal.items.length], ["review", 0], "when everything matches the list is empty");
  T.ok(/没有不一致|Nothing differs/.test(Y.MODALS.pullat(Y.S.modal).body), "...and the dialog says so");
  // a scope changed in Airtable comes across too
  Y.S.modal = null;
  const p = byCode(Y, 10);
  Y.S.at[p.id]["Scope"] = "Zz Alpha ; Zz Beta";
  Y.S.at[p.id]["Prompt Name"] = "Renamed in Airtable";
  Y.pullFromSnapshot(p);
  T.eq([p.scopes, p.name], [["Zz Alpha", "Zz Beta"], "Renamed in Airtable"], "scope and name come across with the text");
  T.eq(Y.status(p).k, "ok", "pulling a prompt makes it identical to Airtable");
}

/* -------------------------------------------------------------- bulk push */
{
  T.section("bulk push: every prompt with changes Airtable lacks");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const a = byCode(X, 10), b = byCode(X, 11), c = byCode(X, 12);
  const text = (code) => pmRow(world, code).fields["Call 1 System Prompt"];
  a.c1.system[0].text += " BULK-A.";
  b.c1.system[0].text += " BULK-B.";
  c.c1.system[0].text += " BULK-C.";
  pmRow(world, 12).fields["Call 1 System Prompt"] += " SOMEONE ELSE";     // c: Airtable edited behind our back
  await X.ACT["pushall-open"]();
  const m = X.S.modal;
  T.eq(m && m.type + "/" + m.phase, "pushall/review", "the dialog reads Airtable again and lists what is unpushed");
  const by = (t) => m.items.find((d) => d.T === t);
  T.ok(by(a) && !by(a).why && by(b) && !by(b).why, "a and b can go");
  T.ok(by(c) && by(c).why && !m.sel.has(c.id), "c, changed in Airtable by someone else, is listed with the reason and is not ticked");
  T.eq(m.sel.size, 2, "the two that can go are ticked");
  X.CH["pushall-pick"]({ checked: false, dataset: { id: b.id } });
  await X.ACT["pushall-go"]();
  T.eq(m.phase, "done", "finished");
  T.eq(m.results.map((r) => [r.T.code, r.why]), [[10, null]], "only a was pushed");
  T.ok(text(10).includes("BULK-A.") && !text(11).includes("BULK-B.") && !text(12).includes("BULK-C."), "Airtable has a's text, not b's (unticked) or c's (blocked)");
  T.eq([X.status(a).k, X.status(b).k, X.status(c).k], ["ok", "dirty", "drift"], "a is in step; b is still unpushed; c still needs a look");
  T.ok(!world.calls.some((cl) => /sync-prompts/.test(cl.url)), "nothing was published");
  X.S.modal = null;
  // nothing to push
  const Y = await bootClient({ world: newWorld() });
  await Y.sbFlush();
  await Y.ACT["pushall-open"]();
  T.ok(Y.S.modal.items.length === 0 && /没有要推送|Nothing to push/.test(Y.MODALS.pushall(Y.S.modal).body), "when everything is in Airtable the dialog says so");
}

{
  T.section("bulk push: Publish is optional, and production prompts need a typed confirmation");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const a = byCode(X, 10), b = byCode(X, 11);
  a.c1.system[0].text += " PUB-A.";
  b.c1.system[0].text += " PUB-B.";
  const liveA = a.live ? a.live.c1 : 0;
  await X.ACT["pushall-open"]();
  const m = X.S.modal;
  const prod = [a, b].filter((t) => X.isProd(t.marketplace)).length;
  T.ok(m.publish === false, "Publish is off to begin with");
  T.ok(X.canPushAll(m), "so pushing alone needs no confirmation");
  X.CH["pushall-publish"]({ checked: true });
  T.ok(/pushall-publish[^>]*checked/.test(X.MODALS.pushall(m).body), "the dialog shows the Publish box ticked");
  if (prod) {
    T.ok(!X.canPushAll(m), "publishing production prompts is blocked until the phrase is typed (" + prod + " production)");
    T.ok(X.MODALS.pushall(m).body.includes("publish " + prod), "the phrase asked for is 'publish " + prod + "'");
    X.IN["pushall-confirm"]({ value: "publish " + (prod + 1) });
    T.ok(!X.canPushAll(m), "a wrong number does not do");
    X.IN["pushall-confirm"]({ value: " Publish " + prod });
    T.ok(X.canPushAll(m), "'publish " + prod + "' is accepted (case and spaces do not matter)");
  }
  await X.ACT["pushall-go"]();
  T.eq(m.phase, "done", "finished");
  T.eq(m.results.map((r) => [r.T.code, r.why, r.pub && r.pub.why]), [[10, null, undefined], [11, null, undefined]], "both pushed and both published");
  T.ok(a.live && a.live.c1 > liveA, "the first one has a new live version: " + JSON.stringify(a.live));
  T.ok(world.calls.some((cl) => /sync-prompts/.test(cl.url)), "sync-prompts was called");
  T.ok(/已 Publish|published/.test(X.MODALS.pushall(m).body), "the result says how many were published");
  X.S.modal = null;
}

{
  T.section("the status says whether it is published, not only that it is pushed");
  const world = newWorld();
  const X = await bootClient({ world });
  const wf = byCode(X, 10);
  T.eq(X.status(wf).k, "ok", "a prompt in step with its row");
  const at = (ms) => new Date(Date.parse("2026-11-03T06:00:00Z") + ms).toISOString();
  // no timestamps (rows still read from Airtable): the old wording stays
  wf.live = { c1: 33, c2: 33 }; wf.syncedRaw = null; wf.rowUpdatedRaw = null;
  T.ok(/同步|In sync/.test(X.status(wf).label), "without timestamps it keeps 'in sync'");
  // pushed and published a moment ago: the publish also writes the row, a tenth of a second later
  wf.syncedRaw = at(0); wf.rowUpdatedRaw = at(90);
  let st = X.status(wf);
  T.ok(/已发布|Published/.test(st.label) && /v33/.test(st.label) && st.dot === "ok" && st.k === "ok", "published and the draft is what is live: '" + st.label + "'");
  // the row was pushed again afterwards
  wf.rowUpdatedRaw = at(120000);
  st = X.status(wf);
  T.ok(/旧的|older/.test(st.label) && st.dot === "dirty" && st.k === "ok", "pushed after the last publish: live is older: '" + st.label + "'");
  // never published, but it has a row
  wf.live = null; wf.syncedRaw = null; wf.rowUpdatedRaw = at(0);
  st = X.status(wf);
  T.ok(/还没发布|Not published/.test(st.label) && st.dot === "new", "never published: '" + st.label + "'");
  // the sync state still comes first
  wf.live = { c1: 33, c2: 33 }; wf.syncedRaw = at(0); wf.rowUpdatedRaw = at(90);
  wf.c1.system[1].text += " EDIT.";
  T.eq(X.status(wf).k, "dirty", "an unpushed edit still says so, whatever was published");
  X.renderAll();
}

{
  T.section("test prompts: delete in one step, and clean several up at once");
  const world = newWorld();
  const env = { ...world.env };
  env.AIRTABLE_SCHEMA_TOKEN = "at-schema";          // the server may create the Marketplace option of a new test marketplace
  const X = await bootClient({ world, env });
  await X.sbFlush();
  X.S.sb.auto = false;
  const wf = byCode(X, 10);
  // a test copy that is live
  const fork = X.forkTemplate(wf, "qd1", false);
  X.S.tpls.push(fork);
  const pm = await push(X, fork, { publish: true, giBt: true });
  T.eq(pm.phase, "done", "a test copy is pushed and published");
  T.ok(fork.live && fork.live.c2 > 0, "it has live versions");
  X.S.modal = null;
  X.S.sel = fork.id;
  await X.ACT["del-open"]();
  let m = X.S.modal;
  T.eq(m.phase, "check", "the delete dialog of a test prompt");
  T.ok(m.active.length > 0, "it is live");
  T.ok(X.MODALS.delprompt(m).foot.includes("del-quick"), "it offers 'delete in one step'");
  const rowsBefore = world.table("Prompt Manager").records.length;
  await X.ACT["del-quick"]();
  T.eq(X.S.modal.phase, "done", "one click: retired and deleted");
  T.ok(!X.S.tpls.includes(fork), "it is gone from the page");
  T.eq(world.table("Prompt Manager").records.length, rowsBefore - 1, "and its Airtable row is gone");
  T.ok(![...world.docs.keys()].some((k) => k.includes(fork.id)), "and its source document");
  T.ok(X.S.tpls.includes(wf) && pmRow(world, 10), "the production prompt next to it is untouched");
  X.S.modal = null;
  // a production prompt never gets the short way
  X.S.sel = wf.id;
  await X.ACT["del-open"]();
  m = X.S.modal;
  T.ok(!X.MODALS.delprompt(m).foot.includes("del-quick"), "no 'one step' for a production prompt");
  await X.ACT["del-quick"]();
  T.ok(X.S.tpls.includes(wf) && m.phase === "check", "...and calling it anyway does nothing");
  X.S.modal = null;

  // the clean-up list
  const a = X.forkTemplate(wf, "qd2", false), b = X.forkTemplate(wf, "qd3", false);
  X.S.tpls.push(a, b);
  const pa = await push(X, a, { publish: true, giBt: true });    // live
  X.S.modal = null;
  await X.sbFlush();
  X.ACT["cleanup-open"]();
  m = X.S.modal;
  const names = m.items.map((d) => d.T.name).sort();
  T.ok(names.includes(a.name) && names.includes(b.name) && !names.includes(wf.name), "it lists the test prompts, not the production ones: " + names.join(", "));
  T.ok(m.sel.has(b.id) && !m.sel.has(a.id), "ticked to begin with: the one that was never published; not the live one");
  X.CH["cleanup-pick"]({ checked: true, dataset: { id: a.id } });
  T.ok(!X.canCleanup(m), "nothing is deleted until the phrase is typed");
  X.IN["cleanup-confirm"]({ value: "delete " + (m.sel.size + 1) });
  T.ok(!X.canCleanup(m), "a wrong number does not do");
  X.IN["cleanup-confirm"]({ value: " Delete " + m.sel.size });
  T.ok(X.canCleanup(m), "'delete " + m.sel.size + "' does");
  const n = m.sel.size;
  await X.ACT["cleanup-go"]();
  T.eq(m.phase, "done", "finished");
  T.eq(m.results.filter((r) => !r.why).length, n, "all " + n + " were deleted: " + JSON.stringify(m.results.map((r) => r.why || "ok")));
  T.ok(!X.S.tpls.includes(a) && !X.S.tpls.includes(b) && X.S.tpls.includes(wf), "the test prompts are gone, the production prompt stays");
  T.ok(pmRow(world, 10), "its row is still in Airtable");
  X.S.modal = null;
}

/* -------------------------------------------------------------- everything renders */
{
  T.section("every screen renders");
  const world = newWorld();
  const X = await bootClient({ world });
  await X.sbFlush();
  const wf = byCode(X, 10);
  X.applyShare({ T: wf, stage: "c1", pos: "system", cell: wf.c1.system[0], kind: "mp", name: X.blockNameFor("c1", "system", "ROLE", "wayfair"), members: [] });
  let rendered = 0;
  for (const t of X.S.tpls) {
    for (const stage of t.calls === 2 ? ["c1", "c2"] : ["c1"]) {
      X.S.sel = t.id; X.S.stage = stage;
      for (const k of ["system", "optim", "user"]) (t[stage][k] || []).forEach((c) => X.S.open.add(c.id));
      X.S.closed = new Set();
      for (const side of ["preview", "checks", "diff"]) { X.S.side = side; X.renderAll(); rendered++; }
    }
  }
  T.ok(rendered > 20, "rail, editor and side panel rendered " + rendered + " times without an error");
  const modals = [
    { type: "store" }, { type: "library", tab: "blocks", sel: null, pvTid: null, armDel: false, armPush: false, gname: "", gslug: "" },
    { type: "library", tab: "groups", gname: "", gslug: "" }, { type: "library", tab: "suggest", gname: "", gslug: "" },
    X.shareState(wf, "c1", "system", wf.c1.system[2]), X.afState(wf, "c1", { cellId: wf.c1.system[2].id }), { type: "crossref", tid: wf.id, path: null, picks: {}, cells: {} },
    { type: "scope", tid: wf.id, sel: wf.scopes.slice(), q: "" }, { type: "wl", tid: wf.id, kind: "facts", sel: [], q: "" },
    { type: "copycell", tid: wf.id, stage: "c1", pos: "system", q: "", all: false, sel: [], rename: true, dup: "both", replaceId: null },
    { type: "fork", tid: wf.id, suffix: "t1", keepShared: false }, X.newModalState(), { type: "link", tid: wf.id, stage: "c2", plan: X.planLink(wf, "c2") },
    { type: "flatten", tid: wf.id, stage: "c2" },
    { type: "delprompt", tid: wf.id, name: wf.name, code: wf.code, phase: "check", active: [{ prompt_code: "10-write", version: 3 }], ack: false, typed: "", retireConfirm: "" },
    { type: "delprompt", tid: wf.id, name: wf.name, code: wf.code, phase: "confirm2", active: [], ack: true, typed: "", retireConfirm: "" },
    { type: "push", tid: wf.id, phase: "review", publish: false, confirm: "", ack: false, giBt: false },
    { type: "push", tid: wf.id, phase: "error", error: { message: "x", code: "OPTION_MISSING", body: {} }, steps: [{ st: "err", label: "a", note: "b" }] },
  ];
  let ok = 0;
  for (const m of modals) { X.S.modal = m; try { X.renderModal(); ok++; } catch (e) { T.ok(false, "modal " + m.type + "/" + m.phase + " failed to render: " + e.message); } }
  T.eq(ok, modals.length, "all " + modals.length + " dialogs render");
  X.S.modal = null;
}

process.exitCode = T.done() ? 1 : 0;
