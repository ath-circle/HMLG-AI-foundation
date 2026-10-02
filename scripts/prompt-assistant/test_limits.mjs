// Limits, Schema variables and linking prose <-> Schema <-> Validation
// The page's model modules (cells, limits, Schema, refactoring, blocks, checks) run in Node against the real
// Prompt Manager rows from airtable-backup/ (served through the real Edge Function handler + a fake Airtable).
import { bootClient } from "./harness.mjs";
const X = await bootClient();
const boot = await X.API.call("load");
const initState = () => { X.loadWorkspace(JSON.parse(JSON.stringify(boot))); X.S.sb.auto = false; };
const { S, status, toAirtable, changedKeys, clone } = X;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  FAIL:', m); } else console.log('  ok:', m); };

initState();
console.log('== statuses');
console.log(S.tpls.map(t => t.name + '=' + status(t).k).join(', '));
ok(S.tpls.every(t => t.code === 35 || status(t).k === 'ok'), 'all templates in sync after import (except the demo drift)');

console.log('== nodes (Wayfair-all)');
const wf = S.tpls.find(t => t.code === 10);
for (const st of ['c1', 'c2']) {
  const nodes = X.nodesOf(wf, st);
  console.log(st, nodes.map(n => '  '.repeat(n.depth) + n.path + ' [' + n.kind + (n.enum ? ' enum' : '') + (n.required ? ' req' : '') + ']').join('\n'));
}

console.log('== analysis Wayfair c2');
let A = X.analyzeStage(wf, 'c2');
A.groups.forEach(g => console.log(' ', g.key, g.status, 'p=' + X.limitRange(g.p), 's=' + X.limitRange(g.s), 'v=' + X.limitRange(g.v), g.mismatch ? 'MISMATCH' : ''));
ok(A.groups.find(g => g.key === 'feature_bullets.ichars').mismatch, 'bullets item chars mismatch is found');
ok(A.beyond.length === 1, 'preferred target beyond hard range found');

console.log('== analysis Wayfair c1');
A = X.analyzeStage(wf, 'c1');
A.groups.forEach(g => console.log(' ', g.key, g.status, 'p=' + X.limitRange(g.p), 's=' + X.limitRange(g.s), 'v=' + X.limitRange(g.v)));
const props = X.listProposals(wf, 'c1');
console.log('list proposals:', props.map(p => p.cand.type + ':' + p.cand.path + (p.same ? '' : ' (reformat)')).join(' | '));
ok(props.length === 5, 'five bullet lists in Call 1 mirror the schema');
ok(props.every(p => p.same), 'generated lists are identical to what is written');

console.log('== link Wayfair c2 (default plan) and compare resolved output');
let T = clone(wf); S.tpls.push(T); T.id = 'tx1';
let before = toAirtable(T);
let plan = X.planLink(T, 'c2');
console.log(' plan groups on:', plan.groups.filter(g => g.on).map(g => g.key).join(', '));
let r = X.applyPlan(T, 'c2', plan);
console.log(' applied', JSON.stringify(r));
let after = toAirtable(T);
console.log(' changed fields:', JSON.stringify(changedKeys(before, after)));
ok(JSON.stringify(changedKeys(before, after)) === '["Call 2 System Prompt"]', 'only the prose changes (90 -> 110 reconciled to the Schema value)');
ok(after['Call 2 Output Schema'] === before['Call 2 Output Schema'], 'Output Schema text is byte-identical after tokenising');
ok(after['Call 2 Validation Rules'] === before['Call 2 Validation Rules'], 'Validation text is byte-identical after tokenising');
console.log(' raw schema now:', T.c2.schema.slice(0, 200));
console.log(' raw validation sample:', T.validation.slice(0, 120).replace(/\n/g, ' '));
A = X.analyzeStage(T, 'c2');
console.log(' statuses:', A.groups.map(g => g.key + '=' + g.status).join(', '));

console.log('== link Wayfair c1 (lists + counts)');
T = clone(wf); T.id = 'tx2'; S.tpls.push(T);
before = toAirtable(T);
plan = X.planLink(T, 'c1');
console.log(' plan groups:', plan.groups.map(g => g.key + (g.on ? '*' : '')).join(', '), '| lists:', plan.lists.length);
r = X.applyPlan(T, 'c1', plan);
console.log(' applied', JSON.stringify(r));
after = toAirtable(T);
console.log(' changed fields:', JSON.stringify(changedKeys(before, after)));
ok(changedKeys(before, after).length === 0, 'Call 1 resolves to exactly the same text after linking');
console.log(' TITLE cell raw:\n' + T.c1.system.find(c => /^TITLE/.test(c.title)).text.split('\n').slice(0, 14).join('\n'));

console.log('== edit enum in the schema -> prose list follows');
const before2 = toAirtable(T);
T.c1.schema = T.c1.schema.replace('"fit_fact"', '"fit_fact",\n                  "warranty"');
const after2 = toAirtable(T);
ok(after2['Call 1 System Prompt'].includes('- fit_fact\n- warranty'), 'new enum value shows up in the prose list');
ok(changedKeys(before2, after2).includes('Call 1 System Prompt'), 'Call 1 System Prompt differs');

console.log('== unlink / flatten');
flatten: {
  const t3 = clone(T); t3.id = 'tx3'; S.tpls.push(t3);
  const resolved = toAirtable(t3);
  X.flattenStage(t3, 'c1');
  const flat = toAirtable(t3);
  ok(changedKeys(resolved, flat).length === 0, 'flatten keeps the pushed text identical');
  ok(!/⟦/.test(t3.c1.system.map(c => c.text).join('') + t3.c1.schema), 'no variables left after flatten');
}

console.log('== other marketplaces analyse without errors');
for (const t of S.tpls.filter(x => ['10', '11', '12', '13', '22', '24', '33', '35'].includes(String(x.code)))) {
  for (const st of (t.calls === 2 ? ['c1', 'c2'] : ['c1'])) {
    try {
      const a = X.analyzeStage(t, st);
      const pr = X.listProposals(t, st).length, mm = X.listMismatches(t, st).length;
      console.log(' ', t.name, st, 'nodes=' + a.nodes.length, 'groups=' + a.groups.length, 'mismatch=' + a.groups.filter(g => g.mismatch).length, 'lists=' + pr, 'nearMiss=' + mm, 'valInfo=' + JSON.stringify(a.validation));
    } catch (e) { fails++; console.log('  FAIL', t.name, st, e.stack); }
  }
}
console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exitCode = fails ? 1 : 0;
