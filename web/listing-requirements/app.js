// Listing Requirements page. A marketplace account manager fills in what a listing must look like; the
// sheet is stored in listing_requirements (sql/124) and can be forked or exported as CSV.
// Pure data logic lives in ./model.js (tested under Node); this file is the DOM and the network.
//
// Rendering: structural changes re-render #main; typing never does (it only writes S.sheet), so focus
// survives. The field panel (#side) is painted on its own.
import { sb, $, esc, lang, initPrefs, initAuth, toast, downloadCsv } from '/export-template/shared.js'
import {
  UNIT_CHOICES, FINAL_FORMATS, MARKETPLACES, LENGTH_UNITS, blankSheet, blankSection, normalizeSheet, forkSheet,
  parseFormat, formatText, renderFormat, measure, fieldGroup, FIELD_GROUPS, STEPS, problemItems, csvRows, csvFileName,
} from './model.js'
import { makeSteps, demoSheet } from './tour.js'

const tr = (zh, en) => lang() === 'zh' ? zh : en

const S = {
  view: 'list',        // list | edit
  session: null, uid: null, isAdmin: false, userName: '',
  rows: [], opts: null, example: null, loading: false, err: null,
  q: '', mp: '', sel: new Set(),
  id: null, meta: null, sheet: null, dirty: false, saving: false, showProblems: false,
  zone: null,          // { sid, kind: 'format' | 'info' | 'avoid' }
  fg: '', fq: '', txq: '',   // side panel: group filter and search; taxonomy search
  tab: 'active',       // list: active | archived
  fields: [],          // every fact + attribute as { n, kind, g }, in group order
  fold: new Set(),     // keys of collapsed cards / sections
  step: 1,             // editor: 1 basics | 2 format rules | 3 final format
}

const ARCHIVE_DAYS = 30
// Any signed-in user can change any sheet (sql/126); only an archived sheet is read-only until it is restored.
const canEdit = () => !S.meta?.archived_at
const daysLeft = r => Math.max(0, ARCHIVE_DAYS - Math.floor((Date.now() - new Date(r.archived_at)) / 864e5))
const groupLabel = k => { const g = FIELD_GROUPS.find(x => x.key === k); return tr(g.zh, g.en) }
const sec = sid => S.sheet.sections.find(s => s.id === sid)
const mark = () => { S.dirty = true; refreshStepper() }
const REQ = `<span class="req" title="${tr('必填', 'Required')}">*</span>`
const keepScroll = fn => { const m = $('main'); const y = m.scrollTop; fn(); m.scrollTop = y }

initPrefs(() => { paintTop(); _tour?.refresh(); render() })
initAuth(async session => {
  const was = S.session?.user?.id
  S.session = session
  S.uid = session?.user?.id ?? null
  if (session && was !== S.uid) setTimeout(loadAll, 0)   // not inside onAuthStateChange: supabase-js holds a lock there
  if (!session) render()
})
function paintTop() {
  $('ttl').textContent = tr('Listing 需求单', 'Listing Requirements')
  $('tourbtn').textContent = tr('导览', 'Tour')
  $('tourbtn').title = tr('按步骤带你认识这个页面', 'A guided walk through this page')
  $('guidelink').textContent = tr('使用说明', 'Guide')
  $('guidelink').title = tr('完整的使用说明', 'The full guide')
}
paintTop()
window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = '' } })

// ---------------------------------------------------------------- data
async function loadAll() {
  S.loading = true; S.err = null; render()
  const [opts, rows, me] = await Promise.all([
    sb.rpc('listing_req_options'),
    sb.from('listing_requirements').select('*').order('updated_at', { ascending: false }),
    sb.from('app_users').select('display_name, role, active').eq('user_id', S.uid).maybeSingle(),
  ])
  S.loading = false
  if (opts.error || rows.error) {
    S.err = (opts.error || rows.error).message
    return render()
  }
  S.opts = opts.data
  S.fields = buildFields(S.opts)
  S.rows = rows.data ?? []
  S.isAdmin = !!(me.data?.active && me.data.role === 'admin')
  S.userName = me.data?.display_name || S.session.user.email
  render()
  setupTour()
}

// Facts and attributes are one list on the page; the kind is kept only so the CSV can put them in two columns.
function buildFields(opts) {
  const order = k => FIELD_GROUPS.findIndex(g => g.key === k)
  return [...opts.facts.map(n => ({ n, kind: 'fact' })), ...opts.attributes.map(n => ({ n, kind: 'attr' }))]
    .map(f => ({ ...f, g: fieldGroup(f.n) }))
    .sort((a, b) => order(a.g) - order(b.g) || a.n.localeCompare(b.n))
}
const fieldOptions = () => FIELD_GROUPS.map(g => {
  const items = S.fields.filter(f => f.g === g.key)
  return items.length ? `<optgroup label="${esc(tr(g.zh, g.en))}">${items.map(f => `<option>${esc(f.n)}</option>`).join('')}</optgroup>` : ''
}).join('')

async function loadExample(model) {
  const { data, error } = await sb.rpc('listing_req_example', { p_model: model || null })
  if (error) { toast(error.message); return }
  if (!data.found) { toast(tr('找不到这个型号', 'Model not found')); return }
  S.example = data
  paintSide(); paintPrev()
}

async function refreshRows() {
  const { data, error } = await sb.from('listing_requirements').select('*').order('updated_at', { ascending: false })
  if (!error) S.rows = data ?? []
}

async function save(status) {
  const sh = S.sheet
  if (status === 'submitted') {
    const p = problemItems(sh)
    if (p.length) { S.showProblems = true; render(); window.scrollTo(0, 0); $('main').scrollTop = 0; return }
  }
  S.saving = true; render()
  const body = {
    title: sh.title.trim(), marketplace: sh.marketplace, taxonomies: sh.taxonomies, brand_voice: sh.brand_voice,
    unit_pref: sh.unit_pref, final_format: sh.final_format, sections: sh.sections, status,
  }
  let res
  if (S.id) res = await sb.from('listing_requirements').update(body).eq('id', S.id).select().single()
  else res = await sb.from('listing_requirements')
    .insert({ ...body, forked_from: sh.forked_from ?? null, created_by_name: S.userName }).select().single()
  S.saving = false
  if (res.error) { toast(res.error.message); render(); return }
  S.id = res.data.id; S.meta = res.data
  S.sheet = normalizeSheet(res.data)
  S.dirty = false; S.showProblems = false
  await refreshRows()
  toast(status === 'submitted' ? tr('已提交', 'Submitted') : tr('已保存', 'Saved'))
  render()
}

// Nothing is deleted from the page: a sheet is archived, and sql/125's daily job deletes it after 30 days.
async function setArchived(id, on) {
  const row = S.rows.find(r => r.id === id)
  if (on && !confirm(tr(`归档「${row?.title || '未命名'}」？会保留 ${ARCHIVE_DAYS} 天，之后自动删除，期间可以恢复。`,
    `Archive "${row?.title || 'Untitled'}"? It is kept for ${ARCHIVE_DAYS} days and then deleted automatically. You can restore it until then.`))) return false
  const { error } = await sb.from('listing_requirements').update({ archived_at: on ? new Date().toISOString() : null }).eq('id', id)
  if (error) { toast(error.message); return false }
  S.sel.delete(id)
  await refreshRows()
  toast(on ? tr('已归档', 'Archived') : tr('已恢复', 'Restored'))
  return true
}

async function archiveCur() {
  if (await setArchived(S.id, true)) { S.view = 'list'; S.dirty = false; S.zone = null; render() }
}
async function restoreCur() {
  if (await setArchived(S.id, false)) { S.meta = S.rows.find(r => r.id === S.id) ?? S.meta; render() }
}

// ---------------------------------------------------------------- guided tour
// tour.js has the steps. The tour may open a sample sheet in the editor; this puts the page back afterwards.
// The engine is loaded only once there is something on screen; if it cannot load, nothing else changes.
let _tour = null, _tourLoading = false, _tourSnap = null
async function setupTour() {
  if (_tour || _tourLoading) return
  _tourLoading = true
  try {
    const { initTour } = await import('/export-template/tour.js')
    _tour = initTour({ id: 'listing-requirements', steps: makeSteps({ edit: tourEdit }), onStart: tourBegin, onEnd: tourEnd })
    $('tourbtn').classList.remove('hidden')
  } catch (e) {
    console.warn('The tour could not load (the page works without it):', e)
  } finally {
    _tourLoading = false
  }
}
$('tourbtn').addEventListener('click', () => _tour?.start())

const TOUR_KEYS = ['view', 'id', 'meta', 'sheet', 'dirty', 'step', 'zone', 'tab', 'showProblems']
function tourBegin() { _tourSnap = Object.fromEntries(TOUR_KEYS.map(k => [k, S[k]])) }
function tourEnd() {
  if (_tourSnap) Object.assign(S, _tourSnap)
  _tourSnap = null
  render()
}

// Put the editor on a step. From the list this opens a sample sheet (nothing is saved); the engine calls this
// on every redraw of a step, so it only re-renders when something actually changes.
function tourEdit(step, zone) {
  const opening = S.view !== 'edit'
  if (opening) {
    S.id = null; S.meta = null; S.sheet = demoSheet(); S.view = 'edit'; S.dirty = false; S.showProblems = false
    if (!S.example) loadExample(null)
  }
  const sid = S.sheet.sections[0]?.id
  const want = zone && sid ? { sid, kind: zone } : null
  if (!opening && S.step === step && JSON.stringify(S.zone) === JSON.stringify(want)) return
  S.step = step; S.zone = want
  render()
}

// ---------------------------------------------------------------- navigation
function openSheet(row, { fork = false } = {}) {
  if (fork) { S.id = null; S.meta = null; S.sheet = forkSheet(row); S.dirty = true }
  else if (row) { S.id = row.id; S.meta = row; S.sheet = normalizeSheet(row); S.dirty = false }
  else { S.id = null; S.meta = null; S.sheet = blankSheet(); S.dirty = false }
  S.view = 'edit'; S.step = 1; S.zone = null; S.showProblems = false; S.txq = ''
  if (!S.example) loadExample(null)
  render(); $('main').scrollTop = 0
}

function back() {
  if (S.dirty && !confirm(tr('有没保存的改动，确定离开？', 'You have unsaved changes. Leave anyway?'))) return
  S.view = 'list'; S.dirty = false; S.zone = null
  render()
}

// ---------------------------------------------------------------- render
function render() {
  const main = $('main')
  if (!S.session) { main.innerHTML = ''; $('side').classList.add('hidden'); return }
  if (S.loading) { main.innerHTML = `<div class="lr-empty">${tr('读取中…', 'Loading…')}</div>`; return }
  if (S.err) {
    main.innerHTML = `<div class="lr-wrap"><div class="err">${esc(S.err)}</div>
      <div class="hint">${tr('如果提示函数不存在，说明 sql/124 还没在数据库里跑。', 'If it says a function does not exist, sql/124 has not been run on the database yet.')}</div></div>`
    return
  }
  keepScroll(() => {
    main.innerHTML = S.view === 'list' ? listHTML() : editHTML()
    if (S.view === 'edit') paintTx()   // inside, so the page height is final before the scroll position is put back
  })
  if (S.view === 'edit') { paintSide(); paintPrev() } else { $('side').classList.add('hidden'); $('prev').classList.add('hidden') }
}

function shownRows() {
  const q = S.q.trim().toLowerCase()
  return S.rows.filter(r => !!r.archived_at === (S.tab === 'archived') && (!S.mp || r.marketplace === S.mp) &&
    (!q || [r.title, r.marketplace, r.created_by_name, ...(r.taxonomies ?? [])].join(' ').toLowerCase().includes(q)))
}

function listHTML() {
  const arch = S.tab === 'archived'
  const nActive = S.rows.filter(r => !r.archived_at).length, nArch = S.rows.length - nActive
  const mps = [...new Set(S.rows.filter(r => !!r.archived_at === arch).map(r => r.marketplace).filter(Boolean))].sort()
  const rows = shownRows()
  const n = rows.filter(r => S.sel.has(r.id)).length
  return `<div class="lr-wrap" style="max-width:1100px">
    <p class="lr-sub">${tr('Account manager 在这里写清楚一个 marketplace 的 listing 要求；做 prompt 的人直接按这张表来。',
      'Account managers spell out what a marketplace listing must look like here; whoever builds the prompt works from this sheet.')}</p>
    <div class="lr-tabs"><button class="${arch ? '' : 'on'}" data-act="tab" data-tab="active">${tr('进行中', 'Active')} (${nActive})</button>
      <button class="${arch ? 'on' : ''}" data-act="tab" data-tab="archived">${tr('已归档', 'Archived')} (${nArch})</button></div>
    ${arch ? `<div class="lr-hint" style="margin:-4px 0 10px">${tr(`归档的表保留 ${ARCHIVE_DAYS} 天，之后自动删除。期间可以恢复。`, `Archived sheets are deleted automatically after ${ARCHIVE_DAYS} days. Until then they can be restored.`)}</div>` : ''}
    <div class="lr-bar">
      <input type="text" id="lq" placeholder="${tr('搜索标题、平台、类目、填表人…', 'Search title, marketplace, taxonomy, author…')}" value="${esc(S.q)}">
      <select id="lmp"><option value="">${tr('全部平台', 'All marketplaces')}</option>${mps.map(m => `<option${m === S.mp ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <span class="spacer"></span>
      <button class="btn ghost" data-act="export-sel"${n ? '' : ' disabled'}>${tr('导出所选', 'Export selected')}${n ? ` (${n})` : ''}</button>
      <button class="btn ghost" data-act="export-shown"${rows.length ? '' : ' disabled'}>${tr('导出当前列表', 'Export shown')}</button>
      ${arch ? '' : `<button class="btn" data-act="new">${tr('+ 新需求单', '+ New sheet')}</button>`}
    </div>
    ${rows.length ? `<table class="lr-list"><thead><tr>
      <th style="width:28px"><input type="checkbox" data-act="sel-all"${rows.every(r => S.sel.has(r.id)) ? ' checked' : ''}></th>
      <th>${tr('标题', 'Title')}</th><th>${tr('平台', 'Marketplace')}</th><th>${tr('类目', 'Taxonomy')}</th>
      <th>${tr('Section', 'Sections')}</th><th>${tr('状态', 'Status')}</th><th>${tr('填表人', 'By')}</th><th>${arch ? tr('删除倒计时', 'Deleted in') : tr('更新', 'Updated')}</th><th></th></tr></thead><tbody>
      ${rows.map(r => {
        return `<tr>
        <td><input type="checkbox" data-act="sel" data-id="${r.id}"${S.sel.has(r.id) ? ' checked' : ''}></td>
        <td class="t">${esc(r.title || tr('（未命名）', '(untitled)'))}${r.forked_from ? ` <span class="muted" title="${tr('从另一张 fork 来', 'forked from another sheet')}">⑂</span>` : ''}</td>
        <td>${esc(r.marketplace)}</td>
        <td title="${esc((r.taxonomies ?? []).join('; '))}">${(r.taxonomies ?? []).length}</td>
        <td>${(r.sections ?? []).length}</td>
        <td><span class="pill ${r.status === 'submitted' ? 'done' : 'draft'}">${r.status === 'submitted' ? tr('已提交', 'Submitted') : tr('草稿', 'Draft')}</span></td>
        <td>${esc(r.created_by_name)}</td>
        <td class="muted">${arch ? tr(`${daysLeft(r)} 天`, `${daysLeft(r)} days`) : esc((r.updated_at ?? '').slice(0, 10))}</td>
        <td class="act"><button class="ibtn" data-act="open" data-id="${r.id}">${arch ? tr('查看', 'View') : tr('编辑', 'Edit')}</button>
          <button class="ibtn" data-act="fork" data-id="${r.id}">Fork</button>
          ${arch ? `<button class="ibtn" data-act="restore" data-id="${r.id}">${tr('恢复', 'Restore')}</button>`
            : `<button class="ibtn danger" data-act="archive" data-id="${r.id}">${tr('归档', 'Archive')}</button>`}</td></tr>`
      }).join('')}</tbody></table>`
      : `<div class="lr-empty">${S.rows.length ? tr('没有符合的需求单', 'No sheets match') : tr('还没有需求单，点右上角「新需求单」开始。', 'No sheets yet. Start with "New sheet".')}</div>`}
  </div>`
}

function selectOpts(list, cur, blank) {
  const all = cur && !list.includes(cur) ? [...list, cur] : list
  return `<option value="">${esc(blank)}</option>` + all.map(v => `<option${v === cur ? ' selected' : ''}>${esc(v)}</option>`).join('')
}

function editHTML() {
  const sh = S.sheet, ed = canEdit(), D = ed ? '' : ' disabled'
  const mps = MARKETPLACES
  const probs = S.showProblems ? problemItems(sh) : []
  return `<div class="lr-wrap">
    <div class="lr-head">
      <button class="btn ghost" data-act="back">← ${tr('列表', 'Sheets')}</button>
      <h2 class="lr-title" id="lrtitle">${sh.title.trim() ? esc(sh.title) : tr('（还没起名，在 Step 1 填）', 'Untitled sheet (name it in Step 1)')}</h2>
      ${S.id ? `<span class="pill ${sh.status === 'submitted' ? 'done' : 'draft'}">${sh.status === 'submitted' ? tr('已提交', 'Submitted') : tr('草稿', 'Draft')}</span>` : ''}
    </div>
    <div class="lr-head">
      ${ed ? `<button class="btn" data-act="save"${S.saving ? ' disabled' : ''}>${tr('保存草稿', 'Save draft')}</button>
        <button class="btn ghost" data-act="submit"${S.saving ? ' disabled' : ''}>${tr('提交', 'Submit')}</button>` : ''}
      ${S.id ? `<button class="btn ghost" data-act="fork-cur">Fork</button>` : ''}
      ${S.id && ed ? `<button class="btn ghost" data-act="archive-cur">${tr('归档', 'Archive')}</button>` : ''}
      <button class="btn ghost" data-act="export-cur">${tr('导出 CSV', 'Export CSV')}</button>
      <span class="muted" style="font-size:12px">${S.dirty ? tr('有未保存的改动', 'Unsaved changes') : ''}</span>
    </div>
    ${S.meta?.archived_at ? `<div class="lr-ro">${tr(`这张表已归档，${daysLeft(S.meta)} 天后自动删除。恢复后才能修改。`, `This sheet is archived and will be deleted in ${daysLeft(S.meta)} days. Restore it to edit.`)}
      <button class="ibtn" style="margin-left:8px" data-act="restore-cur">${tr('恢复', 'Restore')}</button></div>` : ''}
    ${probs.length ? `<div class="lr-problems"><b>${tr('提交前还差这些：', 'Before this can be submitted:')}</b><ul>${probs.map(p => `<li><a href="#" data-act="step" data-n="${p.step}">${tr('第', 'Step ')}${p.step}${tr(' 步', '')}</a> · ${esc(p.text)}</li>`).join('')}</ul></div>` : ''}

    ${stepperHTML()}

    <p class="lr-sub">${REQ} ${tr('= 提交前必填。每一块都可以点标题收起 / 展开。', '= required to submit. Click any heading to collapse or expand it.')}</p>

    ${S.step === 1 ? `
    ${foldCard('c1', tr('名称、平台与类目', 'Name, marketplace and taxonomy'), '', `
      <label class="f">${tr('需求单名称', 'Sheet name')} ${REQ}</label>
      <input type="text" class="w" data-f="title" style="margin-bottom:14px" placeholder="${tr('这张需求单叫什么，例如 Wayfair Seating 2026', 'Name this sheet, e.g. Wayfair Seating 2026')}" value="${esc(sh.title)}"${D}>
      <div class="lr-grid">
        <div><label class="f">${tr('Marketplace（单选）', 'Marketplace (pick one)')} ${REQ}</label>
          <select class="w" data-f="marketplace"${D}>${selectOpts(mps, sh.marketplace, tr('选一个平台…', 'Pick a marketplace…'))}</select>
          <label class="f" style="margin-top:12px">${tr('已选 Taxonomy', 'Selected taxonomy')} ${REQ}</label>
          <div class="chips" id="txchips" style="margin-top:0"></div></div>
        <div><label class="f">${tr('Taxonomy（可多选）', 'Taxonomy (pick several)')}</label>
          <div class="tx"><div class="tx-top"><input type="text" class="w" id="txq" placeholder="${tr('搜索类目…', 'Search…')}" value="${esc(S.txq)}"></div>
          <div class="tx-list" id="txlist"></div></div></div>
      </div>`)}

    ${foldCard('c2', 'Brand voice', '', `
      <textarea class="w" data-f="brand_voice" rows="3" placeholder="${tr('用什么口吻？例如：温暖、克制，不夸张；不用感叹号；不说 “perfect”。', 'What should it sound like? e.g. warm and restrained, no exclamation marks, never says “perfect”.')}"${D}>${esc(sh.brand_voice)}</textarea>`)}

    ${foldCard('c3', tr('单位与符号偏好', 'Unit and symbol preference'), '', `
      <div class="lr-grid">
        ${[['dim', tr('尺寸单位', 'Dimension unit')], ['weight', tr('重量单位', 'Weight unit')], ['sep', tr('尺寸分隔符（如 20 x 30）', 'Dimension separator (20 x 30)')], ['num', tr('数字写法', 'Number style')]]
          .map(([k, label]) => `<div><label class="f">${label}</label><select class="w" data-f="unit.${k}"${D}>${selectOpts(UNIT_CHOICES[k], sh.unit_pref[k], tr('不限', 'No preference'))}</select></div>`).join('')}
      </div>
      <label class="f" style="margin-top:12px">${tr('其他说明', 'Anything else')}</label>
      <textarea class="w" data-f="unit.note" rows="2" placeholder="${tr('例如：度数写 “°”，百分比不留空格…', 'e.g. write degrees as “°”, no space before %…')}"${D}>${esc(sh.unit_pref.note)}</textarea>`)}
    ${stepNav()}` : ''}

    ${S.step === 3 ? `
    ${foldCard('c4', 'Final format', tr('最后交付的文字是什么格式', 'How the finished text is delivered'), `
      <div class="lr-grid">
        <div><label class="f">${tr('格式', 'Format')} ${REQ}</label>
          <select class="w" data-f="final.type"${D}>${selectOpts(FINAL_FORMATS, sh.final_format.type, tr('选一个…', 'Pick one…'))}</select></div>
        <div><label class="f">${tr('说明', 'Notes')}</label>
          <input type="text" class="w" data-f="final.note" placeholder="${tr('例如：允许 <b>、<br>；每条 bullet 一行', 'e.g. <b> and <br> allowed; one bullet per line')}" value="${esc(sh.final_format.note)}"${D}></div>
      </div>
      <label class="f" style="margin-top:12px">${tr('EXAMPLE · 例子', 'EXAMPLE')}</label>
      <textarea class="w" data-f="final.example" rows="4" placeholder="${tr('贴一段最终交付出来的样子，例如带 HTML 标签的完整 description', 'Paste what the finished text looks like, e.g. a full description with its HTML tags')}"${D}>${esc(sh.final_format.example)}</textarea>`)}
    ${stepNav()}` : ''}

    ${S.step === 2 ? `
    <div class="lr-card" style="padding-bottom:12px"><div class="lr-head" style="margin:0"><h2 style="margin:0;flex:1">${tr('Format rules', 'Format rules')}<small>${tr('每个 section 写一份规则，可以增减', 'one block per section; add or remove as needed')}</small></h2>
      <button class="ibtn" data-act="fold-all">${tr('全部收起 / 展开', 'Collapse / expand all')}</button></div></div>
    ${sh.sections.map((s, i) => sectionHTML(s, i, ed)).join('')}
    ${ed ? `<button class="btn ghost" data-act="add-sec">${tr('+ 添加 section', '+ Add section')}</button>` : ''}
    ${stepNav()}` : ''}
  </div>`
}

// back / next at the bottom of each step; the step bar at the top lets people jump anywhere
function stepNav() {
  const prev = STEPS.find(x => x.n === S.step - 1), next = STEPS.find(x => x.n === S.step + 1)
  return `<div class="lr-stepnav">${prev ? `<button class="btn ghost" data-act="step" data-n="${prev.n}">← ${esc(tr(prev.zh, prev.en))}</button>` : '<span></span>'}
    ${next ? `<button class="btn" data-act="step" data-n="${next.n}">${esc(tr(next.zh, next.en))} →</button>` : ''}</div>`
}

// The three steps as a stepper: a check once a step has everything it needs, a red number after a failed submit.
function stepperHTML() {
  const all = problemItems(S.sheet), left = n => all.filter(p => p.step === n).length
  const shown = n => S.showProblems ? left(n) : 0
  return `<div class="lr-stepper">${STEPS.map((st, i) => {
    const done = left(st.n) === 0
    return `${i ? `<span class="line${left(STEPS[i - 1].n) === 0 ? ' done' : ''}"></span>` : ''}<button type="button" class="st${S.step === st.n ? ' on' : ''}${done ? ' done' : ''}" data-act="step" data-n="${st.n}"${S.step === st.n ? ' aria-current="step"' : ''}>
      <span class="dot">${done ? '✓' : st.n}</span><span class="lab"><small>${tr('第 ' + st.n + ' 步', 'Step ' + st.n)}</small><b>${esc(tr(st.zh, st.en))}</b></span>
      ${shown(st.n) ? `<span class="bad" title="${tr('这一步还有必填没填', 'Required fields are missing in this step')}">${shown(st.n)}</span>` : ''}</button>`
  }).join('')}</div>`
}
function refreshStepper() {
  const el = document.querySelector('.lr-stepper')
  if (!el || S.view !== 'edit') return
  const tmp = document.createElement('div')
  tmp.innerHTML = stepperHTML()
  el.replaceWith(tmp.firstElementChild)
}

function foldCard(key, head, small, body) {
  return `<div class="lr-card fold${S.fold.has(key) ? ' collapsed' : ''}" data-fold="${key}">
    <h2 data-act="fold" data-key="${key}"><span class="chev">▾</span>${head}${small ? `<small>${small}</small>` : ''}</h2><div class="fold-body">${body}</div></div>`
}

function chipHTML(it, sid, kind, ed) {
  return `<span class="lr-chip${it.kind === 'custom' ? ' custom' : ''}"><span class="mono">${it.kind === 'custom' ? '“' + esc(it.name) + '”' : '{' + esc(it.name) + '}'}</span>${ed ? `<button data-act="rm-item" data-sid="${sid}" data-list="${kind}" data-name="${esc(it.name)}" data-kind="${it.kind}" title="${tr('移除', 'Remove')}">×</button>` : ''}</span>`
}

function tokenChip(tk, sid, i, ed) {
  const body = tk.t === 'attr' ? `<span class="mono">{${esc(tk.v)}}</span>`
    : tk.t === 'ai' ? `<span>[AI generated${tk.v ? ': ' + esc(tk.v) : ''}]</span>`
    : `<span class="mono">${esc(tk.v).replace(/ /g, '&nbsp;').replace(/\n/g, '<span class="nl">↵</span>')}</span>`
  return `<span class="lr-chip tk ${tk.t === 'ai' ? 'ai' : ''}" draggable="${ed}" data-tok="${sid}:${i}">${body}${ed ? `<button data-act="rm-tok" data-sid="${sid}" data-i="${i}" title="${tr('移除', 'Remove')}">×</button>` : ''}</span>`
}

function sectionHTML(s, i, ed) {
  const D = ed ? '' : ' disabled'
  const act = k => S.zone?.sid === s.id && S.zone.kind === k ? ' active' : ''
  return `<div class="sec${S.fold.has(s.id) ? ' collapsed' : ''}" data-sec="${s.id}">
    <div class="sec-head">
      <button class="ibtn chev" data-act="fold" data-key="${s.id}" title="${tr('收起 / 展开', 'Collapse / expand')}">▾</button>${REQ}
      <input type="text" data-sid="${s.id}" data-sf="name" placeholder="${tr('Section 名称', 'Section name')}" value="${esc(s.name)}"${D}>
      ${ed ? `<button class="ibtn" data-act="sec-up" data-sid="${s.id}"${i === 0 ? ' disabled' : ''} title="${tr('上移', 'Move up')}">↑</button>
        <button class="ibtn" data-act="sec-down" data-sid="${s.id}"${i === S.sheet.sections.length - 1 ? ' disabled' : ''} title="${tr('下移', 'Move down')}">↓</button>
        <button class="ibtn danger" data-act="sec-del" data-sid="${s.id}">${tr('删除', 'Remove')}</button>` : ''}
    </div>
    <div class="sec-body">
      <div><label class="f">${tr('FORMAT · 格式', 'FORMAT')} ${REQ}</label>
        <div class="fmt-box">
        <div class="fmt-row zone${act('format')}${s.format.length ? '' : ' empty-row'}" data-zone="format" data-sid="${s.id}" data-ph="${tr('还没有内容。可以插入 {attribute}、固定文字、或 [AI generated]。', 'Nothing yet. Insert an {attribute}, fixed text, or [AI generated].')}">
          ${s.format.map((tk, k) => tokenChip(tk, s.id, k, ed)).join('')}</div>
        <div class="fmt-prev">${s.format.length ? `${tr('读出来是', 'Reads as')}: <b>${esc(formatText(s.format))}</b>` : ''}</div>
        ${ed ? `<div class="fmt-add3">
          <div class="col"><div class="ch">{attribute}</div>
            <select data-act-change="ins-attr" data-sid="${s.id}"><option value="">${tr('选一个字段插入…', 'Pick a field to insert…')}</option>${fieldOptions()}</select>
            <div class="cd">${tr('也可以从右侧拖进来', 'Or drag one in from the side panel')}</div></div>
          <div class="col"><div class="ch">${tr('固定文字 / 符号', 'Fixed text / characters')}</div>
            <textarea data-fixed="${s.id}" rows="3" placeholder="${tr('例如：• （Enter 换行，写多行 bullet）', 'e.g. “• ” (Enter starts a new line, handy for bullets)')}"></textarea>
            <div class="grp" style="margin-top:6px"><button class="ibtn" data-act="add-text" data-sid="${s.id}">${tr('加入', 'Add')}</button><button class="ibtn" data-act="add-br" data-sid="${s.id}">${tr('↵ 只加一个换行', '↵ Just a line break')}</button></div>
            <div class="cd">${tr('Ctrl+Enter 也可加入。里面写 {seat_width} 会变成 attribute', 'Ctrl+Enter also adds. {seat_width} inside it becomes an attribute')}</div></div>
          <div class="col"><div class="ch">[AI generated]</div>
            <div class="grp"><input type="text" data-ainote="${s.id}" placeholder="${tr('备注（可不填）', 'Note (optional)')}"><button class="ibtn" data-act="add-ai" data-sid="${s.id}">${tr('加入', 'Add')}</button></div>
            <div class="cd">${tr('这一段由 AI 自由发挥', 'This part is left to the AI')}</div></div>
        </div>` : ''}
        </div>
        ${ed ? `<div class="lr-hint">${tr('format 里的块可以拖动换顺序。', 'Blocks in the format can be dragged to reorder.')}</div>` : ''}
      </div>

      <div><label class="f">${tr('EXAMPLE · 例子（可多个）', 'EXAMPLES (one or more)')} ${REQ}</label>
        ${s.examples.map((ex, k) => `<div class="ex-item"><textarea data-sid="${s.id}" data-sf="ex" data-k="${k}" placeholder="${tr('写一个符合上面格式的完整例子', 'A complete example that follows the format above')}"${D}>${esc(ex)}</textarea>
          ${ed && s.examples.length > 1 ? `<button class="ibtn danger" data-act="ex-del" data-sid="${s.id}" data-k="${k}">×</button>` : ''}</div>`).join('')}
        ${ed ? `<button class="ibtn" data-act="ex-add" data-sid="${s.id}">${tr('+ 再加一个例子', '+ Add another example')}</button>` : ''}
      </div>

      <div class="two">
        <div><label class="f">${tr('INFO FOR AI · 要用到的信息', 'INFO FOR AI')}</label>
          <div class="zone${act('info')}" data-zone="info" data-sid="${s.id}">
            ${s.info.length ? `<div class="chips">${s.info.map(it => chipHTML(it, s.id, 'info', ed)).join('')}</div>` : `<span class="ph">${tr('点这里，从右侧把 fact / attribute 拖进来', 'Click here, then drag facts and attributes in from the side panel')}</span>`}
          </div></div>
        <div><label class="f">${tr('AVOID INFO / WORDS · 不要出现的信息 / 词', 'AVOID INFO / WORDS')}</label>
          <div class="zone${act('avoid')}" data-zone="avoid" data-sid="${s.id}">
            ${s.avoid.length ? `<div class="chips">${s.avoid.map(it => chipHTML(it, s.id, 'avoid', ed)).join('')}</div>` : `<span class="ph">${tr('点这里拖字段进来，或在下面写要避开的词', 'Click here and drag fields in, or type words to avoid below')}</span>`}
          </div>
          ${ed ? `<div class="zone-add"><input type="text" data-avoid="${s.id}" placeholder="${tr('自己写词或短语，回车加入', 'Type a word or phrase, then Enter')}"><button class="ibtn" data-act="add-avoid" data-sid="${s.id}">${tr('加入', 'Add')}</button></div>` : ''}
        </div>
      </div>

      <div><label class="f">${tr('WORDS / CHARACTERS · 长度', 'WORDS / CHARACTERS')}</label>
        <div class="len">
          <select data-sid="${s.id}" data-sf="len.unit"${D}>${LENGTH_UNITS.map(u => `<option value="${u}"${u === s.length.unit ? ' selected' : ''}>${u === 'words' ? tr('单词数', 'Words') : tr('字符数', 'Characters')}</option>`).join('')}</select>
          <span>${tr('最少', 'min')}</span><input type="number" min="0" data-sid="${s.id}" data-sf="len.min" value="${esc(s.length.min)}"${D}>
          <span>${tr('最多', 'max')}</span><input type="number" min="0" data-sid="${s.id}" data-sf="len.max" value="${esc(s.length.max)}"${D}>
        </div></div>

      <div class="sec-extra">
        <div><label class="f">${tr('BULLETS AMOUNT · 要几条 bullet（选填）', 'BULLETS AMOUNT (optional)')}</label>
          <input type="number" min="1" step="1" class="w" data-sid="${s.id}" data-sf="bullets" placeholder="${tr('例如 5', 'e.g. 5')}" value="${esc(s.bullets)}"${D}></div>
        <div class="span2"><label class="f">${tr('NOTE · 备注（选填）', 'NOTE (optional)')}</label>
          <textarea class="w" rows="2" data-sid="${s.id}" data-sf="note" placeholder="${tr('这一部分还有什么要交代的，例如：第一条 bullet 一定要写材质', 'Anything else about this section, e.g. the first bullet must be about the material')}"${D}>${esc(s.note)}</textarea></div>
      </div>
    </div>
  </div>`
}

// Re-draw one section in place. Re-drawing the whole page for a chip added in a section made the page jump.
function secRender(sid) {
  const el = main.querySelector(`[data-sec="${sid}"]`)
  const i = S.sheet.sections.findIndex(x => x.id === sid)
  if (!el || i < 0) return render()
  const tmp = document.createElement('div')
  tmp.innerHTML = sectionHTML(S.sheet.sections[i], i, canEdit())
  el.replaceWith(tmp.firstElementChild)
  paintPrev()
}

// ---------------------------------------------------------------- live preview (left)
function paintPrev() {
  const el = $('prev')
  if (S.view !== 'edit' || S.step !== 2) return el.classList.add('hidden')
  el.classList.remove('hidden')
  const ex = S.example
  const vals = { ...(ex?.facts ?? {}), ...(ex?.attributes ?? {}) }
  el.innerHTML = `<div class="ph-head"><h3>${tr('预览', 'Preview')}</h3><p>${ex ? tr(`用型号 ${esc(ex.model_number)} 的真实值套进每个 format。`, `Each format filled with real values from model ${esc(ex.model_number)}.`) : tr('读取例子…', 'Loading example…')}</p></div>` +
    S.sheet.sections.map(s => {
      const r = renderFormat(s.format, vals)
      const n = measure(r.text, s.length.unit), min = s.length.min === '' ? null : Number(s.length.min), max = s.length.max === '' ? null : Number(s.length.max)
      const over = max != null && n > max, under = min != null && !r.hasAi && n < min
      const unit = s.length.unit === 'words' ? tr('词', 'words') : tr('字符', 'characters')
      const range = min != null || max != null ? ` · ${tr('要求', 'target')} ${min ?? '0'}–${max ?? '∞'}` : ''
      return `<div class="pv${S.zone?.sid === s.id ? ' cur' : ''}"><div class="pn">${esc(s.name || tr('（未命名）', '(untitled)'))}</div>
        ${s.format.length ? `<div class="pt">${r.parts.map(p => p.k === 'ai' ? `<span class="aip">[AI${p.v ? ': ' + esc(p.v) : ''}]</span>` : p.k === 'val' ? `<b>${esc(p.v)}</b>` : p.k === 'miss' ? `<span class="miss" title="${tr('这个例子型号没有这个值', 'This example model has no value for it')}">${esc(p.v)}</span>` : esc(p.v)).join('')}</div>
        <div class="pc${over || under ? ' bad' : ''}">${n} ${unit}${r.hasAi ? tr('（不含 AI 的部分）', ' (without the AI part)') : ''}${range}</div>` : `<div class="pc">${tr('还没写 format', 'No format yet')}</div>`}</div>`
    }).join('')
}

// ---------------------------------------------------------------- taxonomy picker
function paintTx() {
  const list = $('txlist'); if (!list) return
  const q = S.txq.trim().toLowerCase(), ed = canEdit()
  const rows = S.opts.taxonomies.filter(t => !q || t.scope.toLowerCase().includes(q))
  list.innerHTML = rows.length ? rows.map(t => {
    const cat = t.level !== 'Item Type'
    const label = cat ? t.scope : (t.item_type || t.scope)
    return `<label class="${cat ? 'cat' : 'item'}"><input type="checkbox" data-tx="${esc(t.scope)}"${S.sheet.taxonomies.includes(t.scope) ? ' checked' : ''}${ed ? '' : ' disabled'}>${esc(label)}</label>`
  }).join('') : `<div class="lr-hint" style="padding:8px 12px">${S.opts.taxonomies.length ? tr('没有匹配', 'No match') : tr('类目列表是空的（prompt_ref_taxonomy 还没数据）', 'The taxonomy list is empty (prompt_ref_taxonomy has no rows yet)')}</div>`
  $('txchips').innerHTML = S.sheet.taxonomies.map(t =>
    `<span class="lr-chip">${esc(t)}${ed ? `<button data-act="tx-rm" data-name="${esc(t)}">×</button>` : ''}</span>`).join('')
}

// ---------------------------------------------------------------- field side panel
function paintSide() {
  const side = $('side')
  if (S.view !== 'edit' || S.step !== 2 || !S.zone || !canEdit()) { side.classList.add('hidden'); return }
  side.classList.remove('hidden')
  const hadFocus = document.activeElement?.id === 'fq'   // the panel is rebuilt below, which drops focus from the search box
  const sc = sec(S.zone.sid)
  const kindLabel = { format: 'FORMAT', info: 'INFO FOR AI', avoid: 'AVOID' }[S.zone.kind]
  const ex = S.example
  const vals = { ...(ex?.facts ?? {}), ...(ex?.attributes ?? {}) }
  const q = S.fq.trim().toLowerCase()
  const show = v => v == null || v === '' ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)
  const counts = {}
  S.fields.forEach(f => { counts[f.g] = (counts[f.g] ?? 0) + 1 })
  const list = S.fields.filter(f => (!S.fg || f.g === S.fg) && (!q || f.n.toLowerCase().includes(q)))
  let last = null
  const rows = list.map(f => {
    const v = show(vals[f.n])
    const head = !S.fg && f.g !== last ? `<div class="gh">${esc(groupLabel(f.g))}</div>` : ''
    last = f.g
    return `${head}<div class="fi" draggable="true" data-field="${esc(f.n)}"><span class="nr"><span class="n">${esc(f.n)}</span><span class="tag">${f.kind === 'attr' ? 'attribute' : 'fact'}</span></span><span class="v${v == null ? ' none' : ''}">${v == null ? tr('（这个例子里没有值）', '(no value on this example)') : esc(v)}</span></div>`
  }).join('')
  side.innerHTML = `
    <div class="sh"><div style="display:flex;justify-content:space-between;gap:8px"><h3>${tr('Fact 和 Attribute', 'Facts and attributes')}</h3><button class="ibtn" data-act="zone-close">×</button></div>
      <p>${tr(`正在往「${esc(sc?.name || '未命名')}」的 ${kindLabel} 里放。拖过去，或点一下加入。`, `Adding to ${kindLabel} of "${esc(sc?.name || 'Untitled')}". Drag a field over, or click it.`)}</p></div>
    <div class="ex-box"><input type="text" id="exmodel" placeholder="${tr('换一个型号看例子', 'Try another model number')}"><button class="ibtn" data-act="ex-load">${tr('载入', 'Load')}</button>
      <div class="cur">${ex ? tr(`例子型号：${esc(ex.model_number)}`, `Example model: ${esc(ex.model_number)}`) : tr('读取例子…', 'Loading example…')}</div></div>
    <div class="ex-box" style="border-bottom:0;padding-bottom:4px"><input type="text" id="fq" placeholder="${tr('搜索字段…', 'Search fields…')}" value="${esc(S.fq)}"></div>
    <div class="gchips"><button data-grp="" class="${S.fg === '' ? 'on' : ''}">${tr('全部', 'All')} (${S.fields.length})</button>${FIELD_GROUPS.filter(g => counts[g.key]).map(g =>
      `<button data-grp="${g.key}" class="${S.fg === g.key ? 'on' : ''}">${esc(tr(g.zh, g.en))} (${counts[g.key]})</button>`).join('')}</div>
    <div class="flist" id="flist">${rows || `<div class="lr-hint" style="padding:10px">${tr('没有匹配', 'No match')}</div>`}</div>`
  if (hadFocus) { const f = $('fq'); f.focus(); f.setSelectionRange(f.value.length, f.value.length) }
}

// ---------------------------------------------------------------- edits
function fieldKind(name) { return S.fields.find(f => f.n === name)?.kind ?? 'fact' }

function addToZone(sid, kind, name) {
  const s = sec(sid); if (!s) return
  if (kind === 'format') { s.format.push({ t: 'attr', v: name }); mark(); return secRender(sid) }
  const list = kind === 'info' ? s.info : s.avoid
  const k = fieldKind(name)
  if (list.some(x => x.name === name)) return toast(tr('已经有了', 'Already there'))
  list.push({ kind: k, name })
  mark(); secRender(sid)
}

function setZone(sid, kind) {
  S.zone = { sid, kind }
  document.querySelectorAll('.zone').forEach(z => z.classList.toggle('active', z.dataset.sid === sid && z.dataset.zone === kind))
  paintSide(); paintPrev()
}

function setPath(path, val) {
  const sh = S.sheet
  if (path === 'title' || path === 'marketplace' || path === 'brand_voice') sh[path] = val
  if (path === 'title') $('lrtitle').textContent = val.trim() || tr('（还没起名，在 Step 1 填）', 'Untitled sheet (name it in Step 1)')
  else if (path.startsWith('unit.')) sh.unit_pref[path.slice(5)] = val
  else if (path.startsWith('final.')) sh.final_format[path.slice(6)] = val
  mark()
}

function setSectionField(sid, f, k, val) {
  const s = sec(sid); if (!s) return
  if (f === 'name') s.name = val
  else if (f === 'ex') s.examples[Number(k)] = val
  else if (f === 'len.unit') s.length.unit = val
  else if (f === 'len.min') s.length.min = val
  else if (f === 'len.max') s.length.max = val
  else if (f === 'bullets') s.bullets = val
  else if (f === 'note') s.note = val
  mark()
}

function moveSection(sid, d) {
  const a = S.sheet.sections, i = a.findIndex(s => s.id === sid), j = i + d
  if (j < 0 || j >= a.length) return
  ;[a[i], a[j]] = [a[j], a[i]]
  mark(); render()
}

function moveToken(fromSid, from, toSid, to) {
  if (fromSid !== toSid) return
  const a = sec(fromSid).format
  const [tk] = a.splice(from, 1)
  a.splice(to == null ? a.length : to, 0, tk)
  mark(); secRender(fromSid)
}

function exportRows(rows) {
  if (!rows.length) return
  downloadCsv(csvFileName(rows), csvRows(rows))
}

// ---------------------------------------------------------------- events
const main = $('main'), side = $('side')

main.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]')
  if (!t) {
    const z = e.target.closest('[data-zone]')
    if (z && canEdit()) setZone(z.dataset.sid, z.dataset.zone)
    return
  }
  const { act, sid, id, i, k, name } = t.dataset
  if (act === 'sel-all') {
    shownRows().forEach(r => t.checked ? S.sel.add(r.id) : S.sel.delete(r.id))
    return render()
  }
  if (act === 'sel') { t.checked ? S.sel.add(id) : S.sel.delete(id); return render() }
  if (act === 'new') return openSheet(null)
  if (act === 'open') return openSheet(S.rows.find(r => r.id === id))
  if (act === 'fork') { openSheet(S.rows.find(r => r.id === id), { fork: true }); return toast(tr('已复制成新草稿，保存后才会生效', 'Copied to a new draft; it exists once you save')) }
  if (act === 'step') {
    e.preventDefault()
    S.step = Number(t.dataset.n); S.zone = null
    render(); return main.scrollTo({ top: 0 })
  }
  if (act === 'tab') { S.tab = t.dataset.tab; S.mp = ''; return render() }
  if (act === 'archive') { if (await setArchived(id, true)) render(); return }
  if (act === 'restore') { if (await setArchived(id, false)) render(); return }
  if (act === 'archive-cur') return archiveCur()
  if (act === 'restore-cur') return restoreCur()
  if (act === 'export-sel') return exportRows(S.rows.filter(r => S.sel.has(r.id)))
  if (act === 'export-shown') return exportRows(shownRows())
  if (act === 'back') return back()
  if (act === 'save') return save('draft')
  if (act === 'submit') return save('submitted')
  if (act === 'fork-cur') {
    if (S.dirty && !confirm(tr('当前有没保存的改动，Fork 的是已保存的版本。继续？', 'You have unsaved changes; Fork copies the saved version. Continue?'))) return
    return openSheet(S.meta, { fork: true })
  }
  if (act === 'export-cur') return exportRows([{ ...S.sheet, id: S.id ?? '', created_by_name: S.meta?.created_by_name ?? S.userName, updated_at: S.meta?.updated_at ?? '' }])
  if (act === 'add-sec') { const s = blankSection(); S.sheet.sections.push(s); mark(); render(); return setZone(s.id, 'info') }
  if (act === 'sec-del') {
    const s = sec(sid)
    if (!confirm(tr(`删除 section「${s.name || '未命名'}」？`, `Remove section "${s.name || 'Untitled'}"?`))) return
    S.sheet.sections = S.sheet.sections.filter(x => x.id !== sid)
    if (S.zone?.sid === sid) S.zone = null
    mark(); return render()
  }
  if (act === 'sec-up') return moveSection(sid, -1)
  if (act === 'sec-down') return moveSection(sid, 1)
  if (act === 'fold') {
    const key = t.dataset.key
    S.fold.has(key) ? S.fold.delete(key) : S.fold.add(key)
    return t.closest('[data-fold], [data-sec]').classList.toggle('collapsed', S.fold.has(key))
  }
  if (act === 'fold-all') {
    const keys = S.sheet.sections.map(x => x.id)
    const collapse = keys.some(x => !S.fold.has(x))
    keys.forEach(x => collapse ? S.fold.add(x) : S.fold.delete(x))
    return document.querySelectorAll('[data-fold], [data-sec]').forEach(el => el.classList.toggle('collapsed', S.fold.has(el.dataset.fold ?? el.dataset.sec)))
  }
  if (act === 'ex-add') { sec(sid).examples.push(''); mark(); return secRender(sid) }
  if (act === 'ex-del') { sec(sid).examples.splice(Number(k), 1); mark(); return secRender(sid) }
  if (act === 'rm-tok') { sec(sid).format.splice(Number(i), 1); mark(); return secRender(sid) }
  if (act === 'rm-item') {
    const list = t.dataset.list === 'info' ? 'info' : 'avoid'
    sec(sid)[list] = sec(sid)[list].filter(x => !(x.name === name && x.kind === t.dataset.kind))
    mark(); return secRender(sid)
  }
  if (act === 'tx-rm') { S.sheet.taxonomies = S.sheet.taxonomies.filter(x => x !== name); mark(); return render() }
  if (act === 'add-text') {
    const inp = main.querySelector(`[data-fixed="${sid}"]`), v = inp.value
    if (!v) return
    sec(sid).format.push(...parseFormat(v)); mark(); secRender(sid)
    return main.querySelector(`[data-fixed="${sid}"]`)?.focus()
  }
  if (act === 'add-br') { sec(sid).format.push({ t: 'text', v: '\n' }); mark(); return secRender(sid) }
  if (act === 'add-ai') {
    const inp = main.querySelector(`[data-ainote="${sid}"]`)
    sec(sid).format.push({ t: 'ai', v: inp.value.trim() }); mark(); secRender(sid)
    return main.querySelector(`[data-ainote="${sid}"]`)?.focus()
  }
  if (act === 'add-avoid') {
    const inp = main.querySelector(`[data-avoid="${sid}"]`), v = inp.value.trim()
    if (!v) return
    const s = sec(sid)
    if (!s.avoid.some(x => x.kind === 'custom' && x.name.toLowerCase() === v.toLowerCase())) s.avoid.push({ kind: 'custom', name: v })
    mark(); secRender(sid); setZone(sid, 'avoid')
    return main.querySelector(`[data-avoid="${sid}"]`)?.focus()
  }
})

main.addEventListener('input', e => {
  const t = e.target
  if (t.id === 'lq') { S.q = t.value; const p = t.selectionStart; render(); const n = $('lq'); n.focus(); n.setSelectionRange(p, p); return }
  if (t.id === 'txq') { S.txq = t.value; return paintTx() }
  if (t.dataset.f) return setPath(t.dataset.f, t.value)
  if (t.dataset.sf) { setSectionField(t.dataset.sid, t.dataset.sf, t.dataset.k, t.value); return paintPrev() }
})

main.addEventListener('change', e => {
  const t = e.target
  if (t.id === 'lmp') { S.mp = t.value; return render() }
  if (t.dataset.tx) {
    const set = new Set(S.sheet.taxonomies)
    t.checked ? set.add(t.dataset.tx) : set.delete(t.dataset.tx)
    S.sheet.taxonomies = [...set]; mark(); return paintTx()
  }
  if (t.dataset.actChange === 'ins-attr' && t.value) { sec(t.dataset.sid).format.push({ t: 'attr', v: t.value }); mark(); return secRender(t.dataset.sid) }
  if (t.dataset.f) return setPath(t.dataset.f, t.value)
  if (t.dataset.sf) { setSectionField(t.dataset.sid, t.dataset.sf, t.dataset.k, t.value); return paintPrev() }
})

main.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.dataset.fixed) {
    e.preventDefault(); return main.querySelector(`[data-act="add-text"][data-sid="${e.target.dataset.fixed}"]`).click()
  }
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return
  const d = e.target.dataset
  if (d.ainote) { e.preventDefault(); main.querySelector(`[data-act="add-ai"][data-sid="${d.ainote}"]`).click() }
  else if (d.avoid) { e.preventDefault(); main.querySelector(`[data-act="add-avoid"][data-sid="${d.avoid}"]`).click() }
})

// side panel
side.addEventListener('click', e => {
  const grp = e.target.closest('[data-grp]')
  if (grp) { S.fg = grp.dataset.grp; return paintSide() }
  const a = e.target.closest('[data-act]')
  if (a?.dataset.act === 'zone-close') { S.zone = null; document.querySelectorAll('.zone.active').forEach(z => z.classList.remove('active')); return paintSide() }
  if (a?.dataset.act === 'ex-load') return loadExample($('exmodel').value.trim())
  const f = e.target.closest('[data-field]')
  if (f && S.zone) addToZone(S.zone.sid, S.zone.kind, f.dataset.field)
})
side.addEventListener('input', e => { if (e.target.id === 'fq') { S.fq = e.target.value; paintSide() } })
side.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'exmodel') loadExample(e.target.value.trim()) })

// drag: fields from the side panel onto a zone; format blocks onto each other
document.addEventListener('dragstart', e => {
  const f = e.target.closest?.('[data-field]')
  if (f) { e.dataTransfer.setData('application/x-lr-field', f.dataset.field); e.dataTransfer.effectAllowed = 'copy'; return }
  const tk = e.target.closest?.('[data-tok]')
  if (tk) { e.dataTransfer.setData('application/x-lr-tok', tk.dataset.tok); e.dataTransfer.effectAllowed = 'move' }
})
main.addEventListener('dragover', e => {
  const types = e.dataTransfer.types
  const zone = e.target.closest('[data-zone]')
  if (zone && (types.includes('application/x-lr-field') || (types.includes('application/x-lr-tok') && zone.dataset.zone === 'format'))) {
    e.preventDefault(); zone.classList.add('drop')
    document.querySelectorAll('.lr-chip.tk.over').forEach(c => c.classList.remove('over'))
    e.target.closest('.lr-chip.tk')?.classList.add('over')
  }
})
main.addEventListener('dragleave', e => {
  const zone = e.target.closest('[data-zone]')
  if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove('drop')
})
main.addEventListener('drop', e => {
  const zone = e.target.closest('[data-zone]')
  document.querySelectorAll('.zone.drop').forEach(z => z.classList.remove('drop'))
  if (!zone) return
  const field = e.dataTransfer.getData('application/x-lr-field')
  const tok = e.dataTransfer.getData('application/x-lr-tok')
  if (field) { e.preventDefault(); setZone(zone.dataset.sid, zone.dataset.zone); return addToZone(zone.dataset.sid, zone.dataset.zone, field) }
  if (tok && zone.dataset.zone === 'format') {
    e.preventDefault()
    const [fromSid, from] = tok.split(':'), over = e.target.closest('[data-tok]')
    const to = over ? Number(over.dataset.tok.split(':')[1]) : null
    moveToken(fromSid, Number(from), zone.dataset.sid, to)
  }
})
