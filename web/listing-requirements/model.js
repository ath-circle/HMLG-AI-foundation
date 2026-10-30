// Listing Requirements: the shape of a requirement sheet and everything that is a pure function of it
// (blank sheets, fork, validation, CSV). No DOM and no network, so scripts/test_listing_requirements.mjs
// can import this file under plain Node.
//
// A sheet:
//   { title, marketplace, taxonomies[], brand_voice, unit_pref{}, final_format{}, sections[], status }
// A section:
//   { id, name, format[], examples[], info[], avoid[], length{ unit, min, max } }
// format  = list of tokens: { t:'attr', v:'seat_width' } | { t:'text', v:'Seat height: ' } | { t:'ai', v:'one sentence on comfort' }
// info/avoid = list of { kind:'fact'|'attr'|'custom', name }

export const DEFAULT_SECTIONS = ['Product Title', 'Description', 'Feature Bullets']

export const UNIT_CHOICES = {
  dim:    ['"', 'in', 'inch', 'inches'],
  weight: ['lb', 'lbs', 'pounds'],
  sep:    ['x', '×', 'by'],
  num:    ['Decimals (21.5)', 'Fractions (21 1/2)'],
}

export const FINAL_FORMATS = ['Plain text', 'HTML', 'Markdown', 'Other']

export const LENGTH_UNITS = ['characters', 'words']

let seq = 0
export const newId = () => 's' + Date.now().toString(36) + (seq++).toString(36) + Math.random().toString(36).slice(2, 6)

export function blankSection(name = '') {
  return { id: newId(), name, format: [], examples: [''], info: [], avoid: [], length: { unit: 'characters', min: '', max: '' } }
}

export function blankSheet() {
  return {
    title: '', marketplace: '', taxonomies: [], brand_voice: '',
    unit_pref: { dim: '', weight: '', sep: '', num: '', note: '' },
    final_format: { type: '', note: '' },
    sections: DEFAULT_SECTIONS.map(blankSection),
    status: 'draft',
  }
}

const clone = x => JSON.parse(JSON.stringify(x))

// Rows from the database come back with whatever an older page saved; fill in anything missing.
export function normalizeSheet(row) {
  const b = blankSheet()
  const sections = Array.isArray(row?.sections) ? row.sections : b.sections
  return {
    ...row,
    title: row?.title ?? '',
    marketplace: row?.marketplace ?? '',
    taxonomies: Array.isArray(row?.taxonomies) ? row.taxonomies : [],
    brand_voice: row?.brand_voice ?? '',
    unit_pref: { ...b.unit_pref, ...(row?.unit_pref ?? {}) },
    final_format: { ...b.final_format, ...(row?.final_format ?? {}) },
    sections: sections.map(s => ({
      ...blankSection(), ...s,
      id: s.id || newId(),
      format: Array.isArray(s.format) ? s.format : [],
      examples: Array.isArray(s.examples) && s.examples.length ? s.examples : [''],
      info: Array.isArray(s.info) ? s.info : [],
      avoid: Array.isArray(s.avoid) ? s.avoid : [],
      length: { unit: 'characters', min: '', max: '', ...(s.length ?? {}) },
    })),
    status: row?.status === 'submitted' ? 'submitted' : 'draft',
  }
}

// Fork = a new draft with the same content, fresh section ids, remembering where it came from.
export function forkSheet(row) {
  const s = clone(normalizeSheet(row))
  s.title = (s.title ? s.title + ' ' : '') + '(copy)'
  s.status = 'draft'
  s.forked_from = row.id ?? null
  s.sections.forEach(x => { x.id = newId() })
  delete s.id; delete s.created_by; delete s.created_by_name; delete s.created_at; delete s.updated_at
  return s
}

// ----- format tokens -----
export const tokenText = tk => tk.t === 'attr' ? `{${tk.v}}` : tk.t === 'ai' ? `[AI generated${tk.v ? ': ' + tk.v : ''}]` : tk.v
export const formatText = tokens => (tokens ?? []).map(tokenText).join('')

// "Seat height: {seat_height}" typed as text -> tokens, so a pasted format works too.
export function parseFormat(text) {
  const out = []
  const re = /\{([A-Za-z0-9_]+)\}|\[AI(?: generated)?(?::\s*([^\]]*))?\]/g
  let last = 0, m
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) })
    out.push(m[1] ? { t: 'attr', v: m[1] } : { t: 'ai', v: (m[2] ?? '').trim() })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) })
  return out
}

export const itemText = it => it.name

// What is still missing before the sheet can be sent on. Returns plain English lines.
export function problems(sheet) {
  const out = []
  if (!sheet.title.trim()) out.push('Give the sheet a title')
  if (!sheet.marketplace) out.push('Pick a marketplace')
  if (!sheet.taxonomies.length) out.push('Pick at least one taxonomy')
  if (!sheet.sections.length) out.push('Add at least one section')
  sheet.sections.forEach((s, i) => {
    const n = s.name.trim() || `Section ${i + 1}`
    if (!s.name.trim()) out.push(`Section ${i + 1} needs a name`)
    if (!s.format.length) out.push(`${n}: write the format`)
    if (!s.examples.some(e => e.trim())) out.push(`${n}: add at least one example`)
    const { min, max } = s.length
    if (min !== '' && max !== '' && Number(min) > Number(max)) out.push(`${n}: the minimum is larger than the maximum`)
  })
  return out
}

// ----- CSV -----
export const CSV_HEADER = [
  'Sheet ID', 'Title', 'Status', 'Marketplace', 'Taxonomy', 'Brand voice',
  'Dimension unit', 'Weight unit', 'Dimension separator', 'Number style', 'Unit notes',
  'Final format', 'Final format notes',
  'Section', 'Format', 'Examples', 'Info for AI', 'Avoid', 'Length unit', 'Min length', 'Max length',
  'Created by', 'Updated',
]

const itemsText = items => (items ?? []).map(it => it.kind === 'custom' ? `"${it.name}"` : `{${it.name}}`).join('; ')
const numberedList = list => list.filter(x => x.trim()).map((x, i) => `${i + 1}) ${x.trim()}`).join('\n')

// One row per section; a sheet with no sections still gets one row so it is not lost from the file.
export function csvRows(rows) {
  const out = [CSV_HEADER]
  for (const raw of rows) {
    const s = normalizeSheet(raw)
    const head = [
      raw.id ?? '', s.title, s.status, s.marketplace, s.taxonomies.join('; '), s.brand_voice,
      s.unit_pref.dim, s.unit_pref.weight, s.unit_pref.sep, s.unit_pref.num, s.unit_pref.note,
      s.final_format.type, s.final_format.note,
    ]
    const tail = [raw.created_by_name ?? '', raw.updated_at ?? '']
    if (!s.sections.length) out.push([...head, '', '', '', '', '', '', '', '', ...tail])
    for (const sec of s.sections) {
      out.push([
        ...head, sec.name, formatText(sec.format), numberedList(sec.examples),
        itemsText(sec.info), itemsText(sec.avoid), sec.length.unit, sec.length.min, sec.length.max,
        ...tail,
      ])
    }
  }
  return out
}

// A safe-ish file name from the sheet title(s).
export function csvFileName(rows) {
  const base = rows.length === 1 ? (rows[0].title || 'requirements') : `requirements-${rows.length}-sheets`
  return base.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) + '.csv'
}
