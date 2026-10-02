// Shared blocks, field sync from prompt lists, Call 1 -> Call 2
// The page's model modules (cells, limits, Schema, refactoring, blocks, checks) run in Node against the real
// Prompt Manager rows from airtable-backup/ (served through the real Edge Function handler + a fake Airtable).
import { bootClient } from "./harness.mjs";
const X = await bootClient();
const boot = await X.API.call("load");
const initState = () => { X.loadWorkspace(JSON.parse(JSON.stringify(boot))); X.S.sb.auto = false; };
const { S, status, toAirtable, changedKeys, clone } = X;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  FAIL:', m); } else console.log('  ok:', m); };

// two shared blocks, like the ones a person would make: Wayfair's Call 1 ROLE (per marketplace) and the
// ATTRIBUTE -> BENEFIT preference (a group of all production prompts)
function seedBlocks() {
  const wf = S.tpls.find(t => t.code === 10);
  const role = wf.c1.system.find(c => c.title === 'ROLE');
  const m = { tid: wf.id, stage: 'c1', pos: 'system', cellId: role.id, kind: 'mp' };
  X.applyShare({ T: wf, stage: 'c1', pos: 'system', cell: role, kind: 'mp', name: X.blockNameFor('c1', 'system', 'ROLE', X.slugOf(wf.base)), members: X.shareCandidates(m).filter(c => c.same).map(c => ({ U: c.U, cell: c.cell })) });
  const first = S.tpls.filter(t => X.isProd(t.marketplace) && !t.retired).find(t => t.c1.optim.some(c => /BENEFIT/i.test(c.title)));
  const opt = first.c1.optim.find(c => /BENEFIT/i.test(c.title));
  const m2 = { tid: first.id, stage: 'c1', pos: 'optim', cellId: opt.id, kind: 'group' };
  X.applyShare({ T: first, stage: 'c1', pos: 'optim', cell: opt, kind: 'group', groupName: '全部生产 prompt', groupSlug: 'all_prod', name: X.blockNameFor('c1', 'optim', opt.title, 'all_prod'), members: X.shareCandidates(m2).filter(c => c.same && X.isProd(c.U.marketplace)).map(c => ({ U: c.U, cell: c.cell })) });
}
initState();
seedBlocks();
console.log('== seed');
console.log(S.blocks.map(b => b.name + ' kind=' + b.kind + ' users=' + X.blockUsers(b).map(u => u.T.name).join('|')).join('\n'));
console.log('groups', S.groups.map(g => g.name + ':' + g.members.length));
ok(S.blocks.length === 2, 'two seeded blocks');
ok(S.tpls.every(t => t.code === 35 || status(t).k === 'ok'), 'every prompt still in sync after seeding (expanded text identical)');
const wf = S.tpls.find(t => t.code === 10);

console.log('== editing a block changes every user');
const b1 = S.blocks[0];
b1.text += ' Extra sentence.';
const dirty = S.tpls.filter(t => status(t).k === 'dirty').map(t => t.name);
console.log('dirty after edit:', dirty.join(', '));
const nTpl = new Set(X.blockUsers(b1).map(u => u.T)).size;
ok(dirty.length === nTpl && nTpl >= 2, 'exactly the users became dirty: ' + nTpl);

console.log('== fork detaches by default');
const f1 = X.forkTemplate(wf, 'zz', false);
ok(!f1.c1.system.some(c => /⟦@/.test(c.text)), 'fork has no block tokens');
ok(f1.c1.system[0].text.includes('Extra sentence.'), 'fork got the current block text');
const f2 = X.forkTemplate(wf, 'yy', true);
ok(f2.c1.system.some(c => /⟦@/.test(c.text)), 'fork with keepShared keeps the token');
S.tpls.push(f2);
ok(X.resolveBlock(b1.name, f2, 'c1') != null, 'kept-shared fork renders the block (mp scope)');
const g = S.groups[0];
const optB = S.blocks[1];
const f3 = X.forkTemplate(wf, 'xx', true);
S.tpls.push(f3);
ok(g.members.includes(f3.id) || !wf.c1.optim.some(c => X.soleBlock(c)), 'kept-shared fork joins the group');

console.log('== delete block expands');
const nUsers = X.blockUsers(optB).length;
X.deleteBlock(optB);
ok(!S.tpls.some(t => (t.c1.optim || []).some(c => /⟦@/.test(c.text))), 'no tokens left after delete');
ok(nUsers >= 2, 'it had users: ' + nUsers);

console.log('== suggestions');
initState();
seedBlocks();
const sug = X.shareSuggestions();
console.log(sug.map(s => s.kind + ' ' + s.stage + '.' + s.pos + ' # ' + s.title + ' x ' + s.users.length).join('\n'));

console.log('== fieldSync (Amazon lists miss title_mode / story_beats)');
const am = S.tpls.find(t => t.code === 12);
const fs1 = X.fieldSync(am, 'c1');
console.log('adds', fs1.adds.map(a => a.cand.path + '+' + a.name).join(','), '| fills', fs1.fills.map(a => a.cand.path + '->' + a.name).join(','));
const wl = S.tpls.find(t => t.code === 10);
const fs2 = X.fieldSync(wl, 'c1');
console.log('wayfair adds', fs2.adds.length, 'fills', fs2.fills.length);

console.log('== typed list line -> schema');
const T = clone(wl); T.id = 'tx'; S.tpls.push(T); S.at.tx = null;
const tcell = T.c1.system.find(c => /^TITLE/.test(c.title));
console.log(tcell.text.slice(0, 300));
const lb = X.listBlocks(tcell.text)[0];
tcell.text = tcell.text.slice(0, lb.b) + '\n- color_family' + tcell.text.slice(lb.b);
const fs3 = X.fieldSync(T, 'c1');
console.log('adds', fs3.adds.map(a => a.cand.path + '+' + a.name).join(','));
ok(fs3.adds.length === 1 && fs3.adds[0].name === 'color_family', 'new list line is a proposal');
const r = X.autoSync(T, 'c1');
ok(r && r.names[0] === 'color_family', 'autoSync reports it');
ok(X.nodesOf(T, 'c1').some(n => n.path === 'title.color_family'), 'field exists in the Output Schema now');
ok(X.fieldSync(T, 'c1').adds.length === 0, 'no more pending');
console.log(JSON.stringify(JSON.parse(T.c1.schema).properties.title.required));

console.log('== schema-only field -> prose list');
const T2 = clone(wl); T2.id = 'ty'; S.tpls.push(T2);
X.addField(T2, 'c1', { name: 'material_note', parent: 'title', kind: 'text', required: true, validation: false });
const t2cell = T2.c1.system.find(c => /^TITLE/.test(c.title));
ok(/- material_note/.test(t2cell.text), 'addField child also added the line to the literal list');
ok(X.fieldSync(T2, 'c1').fills.length === 0 && X.fieldSync(T2, 'c1').adds.length === 0, 'list and schema agree');

console.log('== object field from a new cell');
const T3 = clone(wl); T3.id = 'tz'; S.tpls.push(T3);
const nc = X.mkCell({ title: 'ITEM HIGHLIGHT — CONTENT SELECTION', text: 'Select the highlight.\n\n- fact\n- shopper_value', orig: '' });
T3.c1.system.push(nc);
const pr = X.proposeFields(T3, 'c1');
ok(pr.length === 1 && pr[0].name === 'item_highlight', 'proposal from a fresh cell: ' + (pr[0] && pr[0].name));
X.applyProposal(T3, 'c1', pr[0]);
ok(X.nodesOf(T3, 'c1').some(n => n.path === 'item_highlight.shopper_value'), 'object field with children in schema');
ok(nc.field === 'item_highlight' && /⟦fields:item_highlight⟧/.test(nc.text), 'cell bound and list tokenised');
const imp = [];
for (const t of S.tpls.filter(t => t.code)) for (const st of ['c1', 'c2']) imp.push(...X.proposeFields(t, st).map(p => t.name + ':' + p.name));
ok(imp.length === 0, 'no proposals on untouched imported cells (' + imp.join(',') + ')');

console.log('== Call 1 -> Call 2');
const ci = X.crossInfo(wl);
console.log(ci.rows.map(r => r.node.path + ':' + r.state + (r.map && r.map.cell ? '->' + r.map.cell.title : '')).join('\n'));
console.log('dangling', ci.dangling.map(d => d.name).join(','), '| unused', ci.unused.map(r => r.node.path).join(','));
const T4 = clone(wl); T4.id = 'tw'; S.tpls.push(T4);
const before4 = toAirtable(T4)['Call 2 System Prompt'];
const n = X.linkCrossMentions(T4, null);
console.log('linked mentions:', n);
ok(toAirtable(T4)['Call 2 System Prompt'] === before4, 'linking mentions leaves the resolved text identical');
ok(/⟦in:/.test(T4.c2.system.map(c => c.text).join('')), 'tokens placed');
X.renameNode(T4, 'c1', 'description.primary_angle', 'main_angle', []);
ok(/⟦in:description\.main_angle⟧/.test(T4.c2.system.map(c => c.text).join('')) && /main_angle/.test(toAirtable(T4)['Call 2 System Prompt']), 'rename in Call 1 follows into Call 2');
X.removeNode(T4, 'c1', 'description.main_angle', {});
ok(!/⟦in:description\.main_angle/.test(T4.c2.system.map(c => c.text).join('')) && /main_angle/.test(toAirtable(T4)['Call 2 System Prompt']), 'removing it leaves the plain name behind');
const T5 = clone(wl); T5.id = 'tv'; S.tpls.push(T5);
X.addField(T5, 'c1', { name: 'care_note', kind: 'text', required: true, chars: { min: 20, max: 60 }, validation: false, scaffold: false });
const ci5 = X.crossInfo(T5);
ok(ci5.unused.some(r => r.node.path === 'care_note'), 'a new Call 1 field is reported as unused by Call 2');
const cc = X.insertCrossRef(T5, 'care_note', null);
console.log('inserted into:', cc.title);
ok(/Use the approved care_note/.test(toAirtable(T5)['Call 2 System Prompt']), 'Call 2 prompt now names it');
console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exitCode = fails ? 1 : 0;
