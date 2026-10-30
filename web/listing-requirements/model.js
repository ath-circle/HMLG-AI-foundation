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

// Facts and attributes are shown as one list of fields; these groups are what lets an account manager narrow
// 65 names down. A name that is in no group (a field added later) lands in 'other' until it is added here.
export const FIELD_GROUPS = [
  { key: 'identity', zh: '身份与分类', en: 'Identity & category' },
  { key: 'copy', zh: '文案与描述', en: 'Copy & descriptions' },
  { key: 'dims', zh: '尺寸', en: 'Dimensions' },
  { key: 'weight', zh: '重量、包装与产地', en: 'Weight, packing & origin' },
  { key: 'material', zh: '材质与颜色', en: 'Material & color' },
  { key: 'function', zh: '功能与特性', en: 'Function & features' },
  { key: 'filter', zh: '平台筛选属性', en: 'Filter attributes' },
  { key: 'other', zh: '其他', en: 'Other' },
]

const GROUP_MEMBERS = {
  identity: ['model_number', 'collection_name', 'marketplace_collection_name', 'product_type', 'product_style',
    'internal_category_code', 'mbs_type', 'variant_group_key', 'sellable_standalone', 'bundle_components'],
  copy: ['description', 'long_description', 'features', 'selling_features', 'collection_marketing_copy'],
  dims: ['setup_size_raw', 'carton_dimension_raw', 'cbf', 'seat_width', 'seat_height', 'seat_depth', 'arm_height', 'arm_width',
    'leg_height', 'headboard_height', 'headboard_width', 'footboard_height', 'footboard_width', 'pillow_dimension',
    'doorway_width', 'distance_between_legs', 'fully_reclined_height', 'fully_reclined_length', 'required_back_clearance',
    'rail_to_floor', 'length_of_leaf', 'shelf_interior', 'drawer_interior'],
  weight: ['net_weight', 'gross_weight', 'pieces_per_carton', 'case_pack', 'weight_capacity', 'country_of_origin'],
  material: ['fabric_color', 'fabric_content', 'fabric_type', 'fabric_cleaning_code', 'filter_color', 'filter_upholstery_material'],
  function: ['swivel', 'assembly_required'],
}
const GROUP_OF = Object.fromEntries(Object.entries(GROUP_MEMBERS).flatMap(([g, names]) => names.map(n => [n, g])))

export const fieldGroup = name => GROUP_OF[name] ?? (name.startsWith('filter_') ? 'filter' : 'other')

// The marketplaces an account manager can write requirements for: the ones the generators work with. This is a
// fixed list on purpose; the marketplaces table also holds test marketplaces ("Wayfair-xingyuan"...) and long
// display names ("Overstock / BB&B") that people should not have to pick between.
export const MARKETPLACES = ['Wholesale', 'Wayfair', 'Amazon', 'Home Depot', 'Overstock', 'Walmart']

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
  return { id: newId(), name, format: [], examples: [''], info: [], avoid: [], length: { unit: 'characters', min: '', max: '' }, bullets: '', note: '' }
}

export function blankSheet() {
  return {
    title: '', marketplace: '', taxonomies: [], brand_voice: '',
    unit_pref: { dim: '', weight: '', sep: '', num: '', note: '' },
    final_format: { type: '', note: '', example: '' },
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

// A format filled in with one product's values, for the live preview.
// values: field name -> value (strings, numbers, arrays or objects are all fine).
// Returns parts [{ k: 'text'|'val'|'miss'|'ai', v }], the text length without the AI parts, and whether there are AI parts.
export function renderFormat(tokens, values = {}) {
  const parts = []
  let text = ''
  let hasAi = false
  for (const tk of tokens ?? []) {
    if (tk.t === 'ai') { hasAi = true; parts.push({ k: 'ai', v: tk.v }); continue }
    if (tk.t === 'text') { parts.push({ k: 'text', v: tk.v }); text += tk.v; continue }
    const raw = values[tk.v]
    const v = raw == null || raw === '' ? null : Array.isArray(raw) ? raw.join(', ') : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
    if (v == null) parts.push({ k: 'miss', v: `{${tk.v}}` })
    else { parts.push({ k: 'val', v }); text += v }
  }
  return { parts, text, hasAi }
}

// How long a piece of text is, in the unit the section uses.
export const measure = (text, unit) => unit === 'words' ? (text.trim() ? text.trim().split(/\s+/).length : 0) : text.length

// What is still missing before the sheet can be sent on. Returns plain English lines.
// The form has three steps: 1 basics (title, marketplace, taxonomy, voice, units), 2 format rules (sections),
// 3 final format. Each problem says which step it is fixed in.
export const STEPS = [
  { n: 1, zh: '基本信息', en: 'Basics' },
  { n: 2, zh: 'Format 规则', en: 'Format rules' },
  { n: 3, zh: 'Final format', en: 'Final format' },
]

export function problemItems(sheet) {
  const out = []
  const add = (step, text) => out.push({ step, text })
  if (!sheet.title.trim()) add(1, 'Give the sheet a title')
  if (!sheet.marketplace) add(1, 'Pick a marketplace')
  if (!sheet.taxonomies.length) add(1, 'Pick at least one taxonomy')
  if (!sheet.final_format.type) add(3, 'Pick a final format')
  if (!sheet.sections.length) add(2, 'Add at least one section')
  sheet.sections.forEach((s, i) => {
    const n = s.name.trim() || `Section ${i + 1}`
    if (!s.name.trim()) add(2, `Section ${i + 1} needs a name`)
    if (!s.format.length) add(2, `${n}: write the format`)
    if (!s.examples.some(e => e.trim())) add(2, `${n}: add at least one example`)
    const { min, max } = s.length
    if (min !== '' && max !== '' && Number(min) > Number(max)) add(2, `${n}: the minimum is larger than the maximum`)
    if (s.bullets !== '' && !(Number.isInteger(Number(s.bullets)) && Number(s.bullets) >= 1)) add(2, `${n}: the bullets amount must be a whole number`)
  })
  return out
}

export const problems = sheet => problemItems(sheet).map(p => p.text)

// ----- CSV -----
export const CSV_HEADER = [
  'Sheet ID', 'Title', 'Status', 'Marketplace', 'Taxonomy', 'Brand voice',
  'Dimension unit', 'Weight unit', 'Dimension separator', 'Number style', 'Unit notes',
  'Final format', 'Final format notes', 'Final format example',
  'Section', 'Format', 'Examples',
  'Info for AI: Facts', 'Info for AI: Attributes', 'Avoid: Facts', 'Avoid: Attributes', 'Avoid: Words',
  'Length unit', 'Min length', 'Max length', 'Bullets amount', 'Section notes',
  'Created by', 'Updated',
]

// kind: 'fact' | 'attr' | 'custom' (a word the account manager typed)
const itemsText = (items, kind) => (items ?? []).filter(it => it.kind === kind)
  .map(it => kind === 'custom' ? `"${it.name}"` : `{${it.name}}`).join('; ')
const numberedList = list => list.filter(x => x.trim()).map((x, i) => `${i + 1}) ${x.trim()}`).join('\n')

// One row per section; a sheet with no sections still gets one row so it is not lost from the file.
export function csvRows(rows) {
  const out = [CSV_HEADER]
  for (const raw of rows) {
    const s = normalizeSheet(raw)
    const head = [
      raw.id ?? '', s.title, s.status, s.marketplace, s.taxonomies.join('; '), s.brand_voice,
      s.unit_pref.dim, s.unit_pref.weight, s.unit_pref.sep, s.unit_pref.num, s.unit_pref.note,
      s.final_format.type, s.final_format.note, s.final_format.example,
    ]
    const tail = [raw.created_by_name ?? '', raw.updated_at ?? '']
    if (!s.sections.length) out.push([...head, ...Array(CSV_HEADER.length - head.length - tail.length).fill(''), ...tail])
    for (const sec of s.sections) {
      out.push([
        ...head, sec.name, formatText(sec.format), numberedList(sec.examples),
        itemsText(sec.info, 'fact'), itemsText(sec.info, 'attr'),
        itemsText(sec.avoid, 'fact'), itemsText(sec.avoid, 'attr'), itemsText(sec.avoid, 'custom'),
        sec.length.unit, sec.length.min, sec.length.max, sec.bullets, sec.note,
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
