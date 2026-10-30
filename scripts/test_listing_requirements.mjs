// node scripts/test_listing_requirements.mjs
// Tests the pure logic of web/listing-requirements/model.js: blank sheet, fork, format parsing,
// the "what is missing" check, and the CSV.
import assert from 'node:assert/strict'
import {
  blankSheet, blankSection, normalizeSheet, forkSheet, parseFormat, formatText, problems, csvRows, csvFileName, CSV_HEADER,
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
  s.title = 'Wayfair Seating'; s.marketplace = 'Wayfair'; s.taxonomies = ['Seating', 'Seating | Sofas']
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
  const rows = csvRows([a, { ...filled(), id: 'b2', title: 'Other' }])
  assert.equal(rows[0], CSV_HEADER)
  assert.equal(rows.length, 1 + 6)
  assert.ok(rows.every(r => r.length === CSV_HEADER.length))
  const first = rows[1]
  assert.equal(first[CSV_HEADER.indexOf('Taxonomy')], 'Seating; Seating | Sofas')
  assert.equal(first[CSV_HEADER.indexOf('Format')], '{seat_width} wide')
  assert.equal(first[CSV_HEADER.indexOf('Examples')], '1) one\n2) two')
  assert.equal(first[CSV_HEADER.indexOf('Info for AI')], '{seat_width}; {fabric_color}')
  assert.equal(first[CSV_HEADER.indexOf('Avoid')], '"perfect"')
  assert.equal(first[CSV_HEADER.indexOf('Created by')], 'Pat')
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

test('blankSection ids are unique', () => {
  assert.equal(new Set(Array.from({ length: 200 }, () => blankSection().id)).size, 200)
})

console.log(`\n${n} tests passed`)
