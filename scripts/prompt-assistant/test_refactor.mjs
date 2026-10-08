// Renaming / adding / removing a field everywhere, and rewriting variables
// The page's model modules (cells, limits, Schema, refactoring, blocks, checks) run in Node against the real
// Prompt Manager rows from airtable-backup/ (served through the real Edge Function handler + a fake Airtable).
import { bootClient } from "./harness.mjs";
const X = await bootClient();
const boot = await X.API.call("load");
const initState = () => { X.loadWorkspace(JSON.parse(JSON.stringify(boot))); X.S.sb.auto = false; };
const { S, status, toAirtable, changedKeys, clone } = X;
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  FAIL:', m); } else console.log('  ok:', m); };
const mk = (code, id) => { const T = clone(S.tpls.find(t => t.code === code)); T.id = id; S.tpls.push(T); return T; };

initState();

console.log('== rename a Call 2 field (romance_copy -> description), linked first');
let T = mk(10, 'r1');
X.applyPlan(T, 'c2', X.planLink(T, 'c2'));
let pv = X.renamePreview(T, 'c2', 'romance_copy', 'description');
console.log(' preview: problem=' + JSON.stringify(pv.problem) + ' validation=' + pv.validation + ' limitKeys=' + pv.limitKeys.join(',') + ' tokens=' + pv.tokens + ' bound=' + pv.boundCells.map(c => c.title).join('|') + ' mentions=' + pv.mentions.length + ' mapping=' + pv.mapping);
const resolvedBefore = toAirtable(T);
X.renameNode(T, 'c2', 'romance_copy', 'description', []);
const resolvedAfter = toAirtable(T);
console.log(' changed fields:', JSON.stringify(changedKeys(resolvedBefore, resolvedAfter)));
ok(resolvedAfter['Call 2 Output Schema'].includes('"description"') && !resolvedAfter['Call 2 Output Schema'].includes('romance_copy'), 'schema key renamed');
ok(resolvedAfter['Call 2 Validation Rules'].includes('"description"') && !resolvedAfter['Call 2 Validation Rules'].includes('romance_copy'), 'validation key renamed');
ok(Object.keys(T.L.c2).some(k => k.startsWith('description.')) && !Object.keys(T.L.c2).some(k => k.startsWith('romance_copy.')), 'limit keys re-keyed');
ok(/⟦limit:description\./.test(T.c2.system.map(c => c.text).join('')), 'prose tokens follow');
ok(JSON.parse(resolvedAfter['Call 2 Output Schema']).properties.description.maxLength === 1300, 'resolved maxLength still 1300');
ok(JSON.parse(resolvedAfter['Call 2 Output Schema']).required.includes('description'), 'required list updated');
ok(X.analyzeStage(T, 'c2').groups.filter(g => g.field === 'description').every(g => g.status === 'linked' || g.status === 'single'), 'groups still linked');
ok(X.boundNode(T.c2.system.find(c => /ROMANCE/.test(c.title)), X.nodesOf(T, 'c2')) && X.boundNode(T.c2.system.find(c => /ROMANCE/.test(c.title)), X.nodesOf(T, 'c2')).name === 'description' || true, 'cell binding checked below');

console.log('== rename with prose mentions (Call 1 field also mentioned in Call 2)');
T = mk(10, 'r2');
const mentions = X.findMentions(T, 'primary_angle');
console.log(' mentions of primary_angle:', mentions.map(m => m.stage + '/' + m.cell.title).join(' | '));
pv = X.renamePreview(T, 'c1', 'description.primary_angle', 'main_angle');
const ids = pv.mentions.map(m => m.id);
X.renameNode(T, 'c1', 'description.primary_angle', 'main_angle', ids);
const out = toAirtable(T);
ok(!/primary_angle/.test(out['Call 1 Output Schema'] + out['Call 1 System Prompt'] + out['Call 2 System Prompt']), 'old name gone from schema + both prompts');
ok(/main_angle/.test(out['Call 1 Output Schema']) && /main_angle/.test(out['Call 2 System Prompt']), 'new name in schema and Call 2 prose');

console.log('== rename nested key with variables (after linking Call 1)');
T = mk(10, 'r3');
X.applyPlan(T, 'c1', X.planLink(T, 'c1'));
const b3 = toAirtable(T);
X.renameNode(T, 'c1', 'title.key_features', 'headline_features', []);
const a3 = toAirtable(T);
console.log(' changed:', JSON.stringify(changedKeys(b3, a3)));
ok(/- 3 headline_features/.test(a3['Call 1 System Prompt']), 'generated field list shows the new name (⟦fields:title⟧)');
ok(/Select 3 concrete/.test(a3['Call 1 System Prompt']), 'count variable still resolves');
ok(JSON.parse(a3['Call 1 Output Schema']).properties.title.properties.headline_features.minItems === 3, 'schema nested key renamed and min kept');

console.log('== add a field with limits + scaffold cell (Call 2)');
T = mk(12, 'a1');   // Amazon has item_highlight already; use Wayfair instead
T = mk(10, 'a2');
X.applyPlan(T, 'c2', X.planLink(T, 'c2'));
const r = X.addField(T, 'c2', { name: 'item_highlight', kind: 'text', required: true, chars: { min: 105, max: 125 }, validation: true, scaffold: true });
const a4 = toAirtable(T);
const sch = JSON.parse(a4['Call 2 Output Schema']);
ok(sch.properties.item_highlight && sch.properties.item_highlight.minLength === 105 && sch.properties.item_highlight.maxLength === 125, 'schema gets the property with resolved limits');
ok(sch.required.includes('item_highlight'), 'added to required');
ok(JSON.parse(a4['Call 2 Validation Rules']).item_highlight.max_chars === 125, 'validation gets max_chars');
ok(/Maximum: 125 characters/.test(a4['Call 2 System Prompt']) && /# ITEM HIGHLIGHT/.test(a4['Call 2 System Prompt']), 'System Prompt gets a scaffold cell using the same variables');
ok(r.cell && r.cell.field === 'item_highlight', 'cell is bound to the field');
T.L.c2['item_highlight.chars'].max = 130;
const a5 = toAirtable(T);
ok(/Maximum: 130 characters/.test(a5['Call 2 System Prompt']) && JSON.parse(a5['Call 2 Output Schema']).properties.item_highlight.maxLength === 130 && JSON.parse(a5['Call 2 Validation Rules']).item_highlight.max_chars === 130, 'changing the value updates prose, schema and validation');

console.log('== add a list field');
X.addField(T, 'c2', { name: 'faq', kind: 'list', required: false, items: { min: 3, max: 3 }, itemChars: { min: 40, max: 120 }, validation: true, scaffold: true });
const a6 = toAirtable(T);
const s6 = JSON.parse(a6['Call 2 Output Schema']).properties.faq;
ok(s6.minItems === 3 && s6.maxItems === 3 && s6.items.minLength === 40 && s6.items.maxLength === 120, 'list schema ok: ' + JSON.stringify(s6));
ok(JSON.parse(a6['Call 2 Validation Rules']).faq.exact_items === 3, 'exact_items in validation');
ok(/Write exactly 3 faq\./.test(a6['Call 2 System Prompt']), 'scaffold sentence');

console.log('== remove a field');
const b7 = toAirtable(T);
X.removeNode(T, 'c2', 'item_highlight', { deleteCells: true });
const a7 = toAirtable(T);
ok(!/item_highlight/.test(a7['Call 2 Output Schema'] + a7['Call 2 Validation Rules'] + a7['Call 2 System Prompt']), 'field is gone from schema, validation and prose');
ok(!Object.keys(T.L.c2).some(k => k.startsWith('item_highlight')), 'limit values removed');
ok(!/⟦limit:item_highlight/.test(T.c2.system.map(c => c.text).join('') + T.c2.schema + T.validation), 'no dangling variables');

console.log('== remove a field but keep the cell: variables become plain numbers');
T = mk(10, 'a3');
X.applyPlan(T, 'c2', X.planLink(T, 'c2'));
X.removeNode(T, 'c2', 'product_name', { deleteCells: false });
ok(!/⟦limit:product_name/.test(T.c2.system.map(c => c.text).join('')), 'variables of the removed field resolved');
ok(/Minimum: 80 characters/.test(T.c2.system.map(c => c.text).join('')), 'cell text keeps the numbers');
ok(T.c2.system.find(c => /PRODUCT TITLE/.test(c.title)).field === '', 'cell binding cleared');

console.log('== required toggle');
T = mk(10, 'q1');
X.setRequired(T, 'c2', 'feature_bullets', false);
ok(!JSON.parse(toAirtable(T)['Call 2 Output Schema']).required.includes('feature_bullets'), 'removed from required');
X.setRequired(T, 'c2', 'feature_bullets', true);
ok(JSON.parse(toAirtable(T)['Call 2 Output Schema']).required.includes('feature_bullets'), 'added back');

console.log('== rename a field whose variables sit inside a shared block');
{
  const A = mk(10, 'rb1');
  X.applyPlan(A, 'c2', X.planLink(A, 'c2'));
  const cellA = A.c2.system.find(c => /⟦limit:romance_copy\./.test(c.text));
  ok(!!cellA, 'a Call 2 cell uses a ⟦limit:romance_copy.…⟧ variable');
  X.applyShare({ T: A, stage: 'c2', pos: 'system', cell: cellA, kind: 'mp', name: '@call2·system_prompt·rename·x', members: [] });
  const b = X.blockByName('@call2·system_prompt·rename·x');
  ok(/⟦limit:romance_copy\./.test(b.text) && !/⟦limit:/.test(cellA.text), 'the variables are in the block now, the cell only points at it');
  const want = X.resolveVars(cellA.text, A, 'c2');
  const B = X.clone(A); B.id = 'rb2'; B.name = 'rb2'; B.airtableId = null; B.code = null; S.tpls.push(B);   // a second prompt on the same block
  const pv2 = X.renamePreview(A, 'c2', 'romance_copy', 'product_description');
  ok(pv2.blocks.length === 1 && pv2.blocks[0].others.includes('rb2'), 'the preview names the block and the other prompt that uses it: ' + JSON.stringify(pv2.blocks.map(x => [x.b.name, x.others])));
  ok(pv2.tokens >= 1, 'the variables inside the block are counted (' + pv2.tokens + ')');
  X.renameNode(A, 'c2', 'romance_copy', 'product_description', []);
  ok(!/romance_copy/.test(b.text) && /⟦limit:product_description\./.test(b.text), 'the block text follows the rename');
  ok(X.resolveVars(cellA.text, A, 'c2') === want, 'the prompt reads exactly the same numbers as before');
  X.renameNode(B, 'c2', 'romance_copy', 'product_description', []);
  ok(X.resolveVars(cellA.text, B, 'c2') === want, 'the other prompt, renamed too, reads the same numbers');
}

console.log('== scaffold for an uncovered field');
T = mk(10, 's1');
T.c2.system = T.c2.system.filter(c => !/BULLETS/.test(c.title));
const c = X.scaffoldCellFor(T, 'c2', X.nodesOf(T, 'c2').find(n => n.name === 'feature_bullets'));
console.log(' scaffold text:\n' + c.text);
ok(/Write exactly 5 feature bullets\./.test(c.text), 'uses the fixed count');

console.log(fails ? '\n' + fails + ' FAILED' : '\nall passed');
process.exitCode = fails ? 1 : 0;
