// The checks (what can be wrong with a prompt) and copying cells between prompts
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

console.log('== checks per template');
for (const T of S.tpls) {
  const r = X.runChecks(T);
  console.log('## ' + T.name + ' err=' + r.err + ' warn=' + r.warn + ' info=' + r.info + ' ok=' + r.ok.length);
  r.items.forEach(i => console.log('   [' + i.sev + '] ' + i.title + '  ::  ' + i.detail.slice(0, 90)));
}

console.log('== near-miss lists (Amazon Call 1)');
const amz = S.tpls.find(t => t.code === 12);
X.listMismatches(amz, 'c1').forEach(m => console.log('  ', m.cell.title, '→', m.cand.path, 'missing=' + m.missing.join(','), 'extra=' + m.extra.join(',')));

console.log('== after linking Wayfair c1+c2 the checks calm down');
const wf = clone(S.tpls.find(t => t.code === 10)); wf.id = 'x1'; wf.marketplace = 'Wayfair-zz'; S.tpls.push(wf);
X.applyPlan(wf, 'c1', X.planLink(wf, 'c1'));
X.applyPlan(wf, 'c2', X.planLink(wf, 'c2'));
const r = X.runChecks(wf);
r.items.forEach(i => console.log('   [' + i.sev + '] ' + i.title));
ok(!r.items.some(i => /写得不一样|对不上|还有/.test(i.title)), 'no length disagreements left');

console.log('== shared cells still detected without the marketplace variable');
const w = S.tpls.find(t => t.code === 10);
const role = w.c1.system[0];
const peers = X.sharedPeers(w, 'c1', 'system', role);
console.log('  ROLE shared with:', peers.map(p => p.U.name).join(', '));
ok(peers.length >= 2, 'ROLE is shared with other marketplaces (name ignored)');
const gsl = w.c1.system.find(c => /GLOBAL/.test(c.title));
ok(X.sharedPeers(w, 'c1', 'system', gsl).length >= 4, 'GLOBAL SELECTION LOGIC shared by 4+');

console.log('== copy template with name swap');
const cp = X.copyTemplate(S.tpls.find(t => t.code === 12), { name: 'Amazon->Wayfair2', marketplace: 'Wayfair-t9', base: 'Wayfair', scopes: ['x'], calls: 2, renameText: true });
ok(!/Amazon/.test(cp.c1.system.map(c => c.text).join('')), 'no "Amazon" left in the copied Call 1 prompt');
ok(/Wayfair/.test(cp.c1.system[0].text), 'name replaced by Wayfair');

console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exitCode = fails ? 1 : 0;
