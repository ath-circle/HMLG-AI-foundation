// node scripts/test_listing_requirements.mjs
// Tests the pure logic of web/listing-requirements/model.js: blank sheet, fork, format parsing,
// the "what is missing" check, and the CSV.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { makeSteps, demoSheet } from '../web/listing-requirements/tour.js'
import {
  blankSheet, blankSection, normalizeSheet, forkSheet, parseFormat, formatText, renderFormat, measure, fieldGroup, FIELD_GROUPS, MARKETPLACES, problems, csvRows, csvFileName, CSV_HEADER,
} from '../web/listing-requirements/model.js'

let n = 0
const test = (name, fn) => { fn(); n++; console.log('ok', name) }

test('a blank sheet has the three default sections', () => {
  const s = blankSheet()
  assert.deepEqual(s.sections.map(x => x.name), ['Product Title', 'Description', 'Feature Bullets'])
  assert.equal(new Set(s.sections.map(x => x.id)).size, 3)
})

test('format text round-trips through parseFormat', () => {
  const text = 'Seat height: {seat_height} in, [AI generated: one line on comfort]'
  const tokens = parseFormat(text)
  assert.deepEqual(tokens, [
    { t: 'text', v: 'Seat height: ' }, { t: 'attr', v: 'seat_height' }, { t: 'text', v: ' in, ' },
    { t: 'ai', v: 'one line on comfort' },
  ])
  assert.equal(formatText(tokens), text)
  assert.deepEqual(parseFormat('[AI]'), [{ t: 'ai', v: '' }])
  assert.equal(formatText(parseFormat('plain only')), 'plain only')
})

test('normalizeSheet fills in what an older row lacks', () => {
  const s = normalizeSheet({ title: 'x', sections: [{ name: 'A' }] })
  assert.equal(s.sections[0].examples.length, 1)
  assert.deepEqual(s.sections[0].length, { unit: 'characters', min: '', max: '' })
  assert.equal(s.unit_pref.note, '')
  assert.equal(s.status, 'draft')
  assert.ok(s.sections[0].id)
})

const filled = () => {
  const s = blankSheet()
  s.title = 'Wayfair Seating'; s.marketplace = 'Wayfair'; s.final_format.type = 'HTML'; s.taxonomies = ['Seating', 'Seating | Sofas']
  for (const sec of s.sections) { sec.format = parseFormat('{seat_width} wide'); sec.examples = ['20 wide'] }
  s.sections[0].avoid = [{ kind: 'custom', name: 'perfect' }]
  s.sections[0].info = [{ kind: 'attr', name: 'seat_width' }, { kind: 'fact', name: 'fabric_color' }]
  return s
}

test('problems lists what is missing and is empty when complete', () => {
  assert.ok(problems(blankSheet()).length >= 4)
  assert.deepEqual(problems(filled()), [])
  const s = filled(); s.sections[1].length = { unit: 'words', min: '50', max: '10' }
  assert.ok(problems(s).some(p => p.includes('minimum is larger')))
  const t = filled(); t.sections[2].name = ''
  assert.ok(problems(t).some(p => p.includes('needs a name')))
})

test('bullets amount and note are optional, and a bad bullets amount is a problem', () => {
  const s = filled()
  assert.deepEqual(problems(s), [])
  s.sections[2].bullets = '5'; s.sections[2].note = 'x'
  assert.deepEqual(problems(s), [])
  for (const bad of ['0', '2.5', '-1', 'abc']) {
    s.sections[2].bullets = bad
    assert.ok(problems(s).some(p => p.includes('bullets amount')), bad)
  }
  assert.equal(normalizeSheet({ sections: [{ name: 'old' }] }).sections[0].bullets, '')
  assert.equal(forkSheet({ ...filled(), id: 'x', sections: [{ ...blankSection('B'), bullets: '4', note: 'n' }] }).sections[0].bullets, '4')
})

test('fork copies content, new ids, a draft, remembers the source', () => {
  const src = { ...filled(), id: 'abc', status: 'submitted', created_by: 'u1', created_by_name: 'Pat', updated_at: 't' }
  const f = forkSheet(src)
  assert.equal(f.title, 'Wayfair Seating (copy)')
  assert.equal(f.status, 'draft')
  assert.equal(f.forked_from, 'abc')
  assert.equal(f.id, undefined); assert.equal(f.created_by, undefined); assert.equal(f.created_by_name, undefined)
  assert.deepEqual(f.taxonomies, src.taxonomies)
  assert.deepEqual(f.sections.map(x => x.name), src.sections.map(x => x.name))
  assert.ok(f.sections.every((x, i) => x.id !== src.sections[i].id))
  f.sections[0].avoid.push({ kind: 'custom', name: 'only in fork' })
  assert.equal(src.sections[0].avoid.length, 1, 'editing the fork must not touch the source')
})

test('csv: one row per section, header width, multi-value cells', () => {
  const a = { ...filled(), id: 'a1', created_by_name: 'Pat', updated_at: '2026-10-30' }
  a.sections[0].examples = ['one', 'two']
  a.sections[0].bullets = '5'; a.sections[0].note = 'first bullet: material'
  const rows = csvRows([a, { ...filled(), id: 'b2', title: 'Other' }])
  assert.equal(rows[0], CSV_HEADER)
  assert.equal(rows.length, 1 + 6)
  assert.ok(rows.every(r => r.length === CSV_HEADER.length))
  const first = rows[1]
  assert.equal(first[CSV_HEADER.indexOf('Taxonomy')], 'Seating; Seating | Sofas')
  assert.equal(first[CSV_HEADER.indexOf('Format')], '{seat_width} wide')
  assert.equal(first[CSV_HEADER.indexOf('Examples')], '1) one\n2) two')
  assert.equal(first[CSV_HEADER.indexOf('Info for AI: Attributes')], '{seat_width}')
  assert.equal(first[CSV_HEADER.indexOf('Info for AI: Facts')], '{fabric_color}')
  assert.equal(first[CSV_HEADER.indexOf('Avoid: Words')], '"perfect"')
  assert.equal(first[CSV_HEADER.indexOf('Avoid: Facts')], '')
  assert.equal(first[CSV_HEADER.indexOf('Avoid: Attributes')], '')
  assert.equal(first[CSV_HEADER.indexOf('Created by')], 'Pat')
  assert.equal(first[CSV_HEADER.indexOf('Bullets amount')], '5')
  assert.equal(first[CSV_HEADER.indexOf('Section notes')], 'first bullet: material')
})

test('csv: a sheet with no sections still gets a row', () => {
  const s = { ...filled(), sections: [] }
  const rows = csvRows([s])
  assert.equal(rows.length, 2)
  assert.equal(rows[1].length, CSV_HEADER.length)
})

test('csv file name is safe', () => {
  assert.equal(csvFileName([{ title: 'Wayfair / Seating: 2026?' }]), 'Wayfair-Seating-2026.csv')
  assert.equal(csvFileName([{ title: 'a' }, { title: 'b' }]), 'requirements-2-sheets.csv')
  assert.equal(csvFileName([{ title: '' }]), 'requirements.csv')
})

test('renderFormat fills values and flags missing ones and AI parts', () => {
  const r = renderFormat(parseFormat('Seat {seat_width} x {seat_depth}, [AI generated: tone]'), { seat_width: '21 in', seat_depth: null })
  assert.deepEqual(r.parts.map(p => p.k), ['text', 'val', 'text', 'miss', 'text', 'ai'])
  assert.equal(r.text, 'Seat 21 in x , ')
  assert.ok(r.hasAi)
  assert.equal(renderFormat([{ t: 'attr', v: 'f' }], { f: ['a', 'b'] }).text, 'a, b')
  assert.equal(measure('one two  three', 'words'), 3)
  assert.equal(measure('', 'words'), 0)
  assert.equal(measure('abc', 'characters'), 3)
})

test('a missing final format is a problem', () => {
  const s = filled(); s.final_format.type = ''
  assert.deepEqual(problems(s), ['Pick a final format'])
})

test('a line break in fixed text survives parsing and the CSV format column', () => {
  const tokens = parseFormat('• {seat_width}\n• {seat_depth}')
  assert.equal(formatText(tokens), '• {seat_width}\n• {seat_depth}')
  assert.equal(tokens.filter(t => t.t === 'attr').length, 2)
})

test('every fact and attribute name in the field-prompt reference lists has a group', () => {
  // prompt_ref_fact_fields / prompt_ref_attribute_fields as saved by scripts/export_config_backup.py
  const cfg = JSON.parse(fs.readFileSync(new URL('../airtable-backup/field-config.json', import.meta.url), 'utf8'))
  const names = [...cfg.prompt_ref_fact_fields, ...cfg.prompt_ref_attribute_fields].map(r => r.name)
  assert.ok(names.length >= 60)
  assert.deepEqual(names.filter(n => fieldGroup(n) === 'other'), [])
  assert.ok(FIELD_GROUPS.every(g => g.zh && g.en))
  assert.equal(fieldGroup('filter_new_thing'), 'filter')
  assert.equal(fieldGroup('totally_new'), 'other')
})

test('the tour: every step has both languages, and the sample sheet is complete', () => {
  const steps = makeSteps({ edit: () => {} })
  assert.ok(steps.length >= 15)
  for (const st of steps) {
    assert.ok(st.target, 'target')
    for (const k of ['title', 'body']) {
      assert.ok(st[k].zh && st[k].en, `${k} needs zh and en`)
      assert.ok(!/[一-鿿]/.test(st[k].en), `${k}: the English text has Chinese in it`)
      if (k === 'body') assert.ok(/[一-鿿]/.test(st[k].zh), 'body: the Chinese text has no Chinese in it')
    }
  }
  assert.deepEqual(problems(demoSheet()), [])
})

test('the guide: same chapters in the nav and the page, English text has no Chinese', () => {
  const html = fs.readFileSync(new URL('../web/listing-requirements/guide.html', import.meta.url), 'utf8')
  const nav = [...html.matchAll(/<nav>([\s\S]*?)<\/nav>/g)][0][1]
  const ids = [...nav.matchAll(/href="#([a-z]+)"/g)].map(m => m[1])
  assert.ok(ids.length >= 6)
  for (const id of ids) assert.ok(html.includes(`id="${id}"`), id)
  const body = html.slice(html.indexOf('<div class="main">')).replace(/ data-zh="[^"]*"/g, '')
  assert.ok(!/[一-鿿]/.test(body), 'Chinese text outside data-zh')
})

test('the marketplace list is the fixed six', () => {
  assert.deepEqual(MARKETPLACES, ['Wholesale', 'Wayfair', 'Amazon', 'Home Depot', 'Overstock', 'Walmart'])
})

test('blankSection ids are unique', () => {
  assert.equal(new Set(Array.from({ length: 200 }, () => blankSection().id)).size, 200)
})

console.log(`\n${n} tests passed`)
