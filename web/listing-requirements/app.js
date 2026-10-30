// Listing Requirements page. A marketplace account manager fills in what a listing must look like; the
// sheet is stored in listing_requirements (sql/124) and can be forked or exported as CSV.
// Pure data logic lives in ./model.js (tested under Node); this file is the DOM and the network.
//
// Rendering: structural changes re-render #main; typing never does (it only writes S.sheet), so focus
// survives. The field panel (#side) is painted on its own.
import { sb, $, esc, lang, initPrefs, initAuth, toast, downloadCsv } from '/export-template/shared.js'
import {
  UNIT_CHOICES, FINAL_FORMATS, LENGTH_UNITS, blankSheet, blankSection, normalizeSheet, forkSheet,
  parseFormat, formatText, problems, csvRows, csvFileName,
} from './model.js'

const tr = (zh, en) => lang() === 'zh' ? zh : en

const S = {
  view: 'list',        // list | edit
  session: null, uid: null, isAdmin: false, userName: '',
  rows: [], opts: null, example: null, loading: false, err: null,
  q: '', mp: '', sel: new Set(),
  id: null, meta: null, sheet: null, dirty: false, saving: false, showProblems: false,
  zone: null,          // { sid, kind: 'format' | 'info' | 'avoid' }
  sideTab: 'attr', fq: '', txq: '',
}

const canEdit = () => !S.id || S.meta?.created_by === S.uid || S.isAdmin
const sec = sid => S.sheet.sections.find(s => s.id === sid)
const mark = () => { S.dirty = true }
const keepScroll = fn => { const m = $('main'); const y = m.scrollTop; fn(); m.scrollTop = y }

initPrefs(() => { $('ttl').textContent = tr('Listing 需求单', 'Listing Requirements'); render() })
initAuth(async session => {
  const was = S.session?.user?.id
  S.session = session
  S.uid = session?.user?.id ?? null
  if (session && was !== S.uid) setTimeout(loadAll, 0)   // not inside onAuthStateChange: supabase-js holds a lock there
  if (!session) render()
})
$('ttl').textContent = tr('Listing 需求单', 'Listing Requirements')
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
  S.rows = rows.data ?? []
  S.isAdmin = !!(me.data?.active && me.data.role === 'admin')
  S.userName = me.data?.display_name || S.session.user.email
  render()
}

async function loadExample(model) {
  const { data, error } = await sb.rpc('listing_req_example', { p_model: model || null })
  if (error) { toast(error.message); return }
  if (!data.found) { toast(tr('找不到这个型号', 'Model not found')); return }
  S.example = data
  paintSide()
}

async function refreshRows() {
  const { data, error } = await sb.from('listing_requirements').select('*').order('updated_at', { ascending: false })
  if (!error) S.rows = data ?? []
}

async function save(status) {
  const sh = S.sheet
  if (status === 'submitted') {
    const p = problems(sh)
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

async function remove(id) {
  const row = S.rows.find(r => r.id === id)
  if (!confirm(tr(`删除「${row?.title || '未命名'}」？不能撤销。`, `Delete "${row?.title || 'Untitled'}"? This cannot be undone.`))) return
  const { error } = await sb.from('listing_requirements').delete().eq('id', id)
  if (error) return toast(error.message)
  S.sel.delete(id)
  await refreshRows()
  render()
}

// ---------------------------------------------------------------- navigation
function openSheet(row, { fork = false } = {}) {
  if (fork) { S.id = null; S.meta = null; S.sheet = forkSheet(row); S.dirty = true }
  else if (row) { S.id = row.id; S.meta = row; S.sheet = normalizeSheet(row); S.dirty = false }
  else { S.id = null; S.meta = null; S.sheet = blankSheet(); S.dirty = false }
  S.view = 'edit'; S.zone = null; S.showProblems = false; S.txq = ''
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
  keepScroll(() => { main.innerHTML = S.view === 'list' ? listHTML() : editHTML() })
  if (S.view === 'edit') { paintTx(); paintSide() } else $('side').classList.add('hidden')
}

function listHTML() {
  const q = S.q.trim().toLowerCase()
  const mps = [...new Set(S.rows.map(r => r.marketplace).filter(Boolean))].sort()
  const rows = S.rows.filter(r =>
    (!S.mp || r.marketplace === S.mp) &&
    (!q || [r.title, r.marketplace, r.created_by_name, ...(r.taxonomies ?? [])].join(' ').toLowerCase().includes(q)))
  const n = rows.filter(r => S.sel.has(r.id)).length
  return `<div class="lr-wrap" style="max-width:1100px">
    <p class="lr-sub">${tr('Account manager 在这里写清楚一个 marketplace 的 listing 要求；做 prompt 的人直接按这张表来。',
      'Account managers spell out what a marketplace listing must look like here; whoever builds the prompt works from this sheet.')}</p>
    <div class="lr-bar">
      <input type="text" id="lq" placeholder="${tr('搜索标题、平台、类目、填表人…', 'Search title, marketplace, taxonomy, author…')}" value="${esc(S.q)}">
      <select id="lmp"><option value="">${tr('全部平台', 'All marketplaces')}</option>${mps.map(m => `<option${m === S.mp ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select>
      <span class="spacer"></span>
      <button class="btn ghost" data-act="export-sel"${n ? '' : ' disabled'}>${tr('导出所选', 'Export selected')}${n ? ` (${n})` : ''}</button>
      <button class="btn ghost" data-act="export-shown"${rows.length ? '' : ' disabled'}>${tr('导出当前列表', 'Export shown')}</button>
      <button class="btn" data-act="new">${tr('+ 新需求单', '+ New sheet')}</button>
    </div>
    ${rows.length ? `<table class="lr-list"><thead><tr>
      <th style="width:28px"><input type="checkbox" data-act="sel-all"${rows.every(r => S.sel.has(r.id)) ? ' checked' : ''}></th>
      <th>${tr('标题', 'Title')}</th><th>${tr('平台', 'Marketplace')}</th><th>${tr('类目', 'Taxonomy')}</th>
      <th>${tr('Section', 'Sections')}</th><th>${tr('状态', 'Status')}</th><th>${tr('填表人', 'By')}</th><th>${tr('更新', 'Updated')}</th><th></th></tr></thead><tbody>
      ${rows.map(r => {
        const mine = r.created_by === S.uid || S.isAdmin
        return `<tr>
        <td><input type="checkbox" data-act="sel" data-id="${r.id}"${S.sel.has(r.id) ? ' checked' : ''}></td>
        <td class="t">${esc(r.title || tr('（未命名）', '(untitled)'))}${r.forked_from ? ` <span class="muted" title="${tr('从另一张 fork 来', 'forked from another sheet')}">⑂</span>` : ''}</td>
        <td>${esc(r.marketplace)}</td>
        <td title="${esc((r.taxonomies ?? []).join('; '))}">${(r.taxonomies ?? []).length}</td>
        <td>${(r.sections ?? []).length}</td>
        <td><span class="pill ${r.status === 'submitted' ? 'done' : 'draft'}">${r.status === 'submitted' ? tr('已提交', 'Submitted') : tr('草稿', 'Draft')}</span></td>
        <td>${esc(r.created_by_name)}</td>
        <td class="muted">${esc((r.updated_at ?? '').slice(0, 10))}</td>
        <td class="act"><button class="ibtn" data-act="open" data-id="${r.id}">${mine ? tr('编辑', 'Edit') : tr('查看', 'View')}</button>
          <button class="ibtn" data-act="fork" data-id="${r.id}">Fork</button>
          ${mine ? `<button class="ibtn danger" data-act="del" data-id="${r.id}">${tr('删除', 'Delete')}</button>` : ''}</td></tr>`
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
  const mps = S.opts.marketplaces
  const probs = S.showProblems ? problems(sh) : []
  return `<div class="lr-wrap">
    <div class="lr-head">
      <button class="btn ghost" data-act="back">← ${tr('列表', 'Sheets')}</button>
      <input type="text" class="title" data-f="title" placeholder="${tr('这张需求单叫什么，例如 Wayfair Seating 2026', 'Name this sheet, e.g. Wayfair Seating 2026')}" value="${esc(sh.title)}"${D}>
      ${S.id ? `<span class="pill ${sh.status === 'submitted' ? 'done' : 'draft'}">${sh.status === 'submitted' ? tr('已提交', 'Submitted') : tr('草稿', 'Draft')}</span>` : ''}
    </div>
    <div class="lr-head">
      ${ed ? `<button class="btn" data-act="save"${S.saving ? ' disabled' : ''}>${tr('保存草稿', 'Save draft')}</button>
        <button class="btn ghost" data-act="submit"${S.saving ? ' disabled' : ''}>${tr('提交', 'Submit')}</button>` : ''}
      ${S.id ? `<button class="btn ghost" data-act="fork-cur">Fork</button>` : ''}
      <button class="btn ghost" data-act="export-cur">${tr('导出 CSV', 'Export CSV')}</button>
      <span class="muted" style="font-size:12px">${S.dirty ? tr('有未保存的改动', 'Unsaved changes') : ''}</span>
    </div>
    ${!ed ? `<div class="lr-ro">${tr('这是别人填的，你只能查看。想改请点 Fork，会复制一份给你。', 'Someone else wrote this one, so it is read-only for you. Use Fork to get your own copy to edit.')}</div>` : ''}
    ${probs.length ? `<div class="lr-problems"><b>${tr('提交前还差这些：', 'Before this can be submitted:')}</b><ul>${probs.map(p => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}

    <div class="lr-card"><h2>${tr('1 · 平台与类目', '1 · Marketplace and taxonomy')}</h2>
      <div class="lr-grid">
        <div><label class="f">${tr('Marketplace（单选）', 'Marketplace (pick one)')}</label>
          <select class="w" data-f="marketplace"${D}>${selectOpts(mps, sh.marketplace, tr('选一个平台…', 'Pick a marketplace…'))}</select></div>
        <div><label class="f">${tr('Taxonomy（可多选）', 'Taxonomy (pick several)')}</label>
          <div class="tx"><div class="tx-top"><input type="text" class="w" id="txq" placeholder="${tr('搜索类目…', 'Search…')}" value="${esc(S.txq)}"></div>
          <div class="tx-list" id="txlist"></div></div></div>
      </div>
      <div class="chips" id="txchips"></div>
    </div>

    <div class="lr-card"><h2>${tr('2 · Brand voice', '2 · Brand voice')}</h2>
      <textarea class="w" data-f="brand_voice" rows="4" placeholder="${tr('用什么口吻？例如：温暖、克制，不夸张；不用感叹号；不说 “perfect”。', 'What should it sound like? e.g. warm and restrained, no exclamation marks, never says “perfect”.')}"${D}>${esc(sh.brand_voice)}</textarea></div>

    <div class="lr-card"><h2>${tr('3 · 单位与符号偏好', '3 · Unit and symbol preference')}</h2>
      <div class="lr-grid">
        ${[['dim', tr('尺寸单位', 'Dimension unit')], ['weight', tr('重量单位', 'Weight unit')], ['sep', tr('尺寸分隔符（如 20 x 30）', 'Dimension separator (20 x 30)')], ['num', tr('数字写法', 'Number style')]]
          .map(([k, label]) => `<div><label class="f">${label}</label><select class="w" data-f="unit.${k}"${D}>${selectOpts(UNIT_CHOICES[k], sh.unit_pref[k], tr('不限', 'No preference'))}</select></div>`).join('')}
      </div>
      <label class="f" style="margin-top:12px">${tr('其他说明', 'Anything else')}</label>
      <textarea class="w" data-f="unit.note" rows="2" placeholder="${tr('例如：度数写 “°”，百分比不留空格…', 'e.g. write degrees as “°”, no space before %…')}"${D}>${esc(sh.unit_pref.note)}</textarea></div>

    <div class="lr-card"><h2>${tr('4 · Final format', '4 · Final format')}<small>${tr('最后交付的文字是什么格式', 'How the finished text is delivered')}</small></h2>
      <div class="lr-grid">
        <div><label class="f">${tr('格式', 'Format')}</label>
          <select class="w" data-f="final.type"${D}>${selectOpts(FINAL_FORMATS, sh.final_format.type, tr('选一个…', 'Pick one…'))}</select></div>
        <div><label class="f">${tr('说明', 'Notes')}</label>
          <input type="text" class="w" data-f="final.note" placeholder="${tr('例如：允许 <b>、<br>；每条 bullet 一行', 'e.g. <b> and <br> allowed; one bullet per line')}" value="${esc(sh.final_format.note)}"${D}></div>
      </div></div>

    <div class="lr-card" style="padding-bottom:6px"><h2>${tr('5 · Format rules', '5 · Format rules')}<small>${tr('每个 section 写一份规则，可以增减', 'one block per section; add or remove as needed')}</small></h2></div>
    ${sh.sections.map((s, i) => sectionHTML(s, i, ed)).join('')}
    ${ed ? `<button class="btn ghost" data-act="add-sec">${tr('+ 添加 section', '+ Add section')}</button>` : ''}
  </div>`
}

function chipHTML(it, sid, kind, ed) {
  return `<span class="lr-chip ${it.kind}"><span class="mono">${it.kind === 'custom' ? '“' + esc(it.name) + '”' : '{' + esc(it.name) + '}'}</span>${ed ? `<button data-act="rm-item" data-sid="${sid}" data-list="${kind}" data-name="${esc(it.name)}" data-kind="${it.kind}" title="${tr('移除', 'Remove')}">×</button>` : ''}</span>`
}

function tokenChip(tk, sid, i, ed) {
  const body = tk.t === 'attr' ? `<span class="mono">{${esc(tk.v)}}</span>`
    : tk.t === 'ai' ? `<span>[AI generated${tk.v ? ': ' + esc(tk.v) : ''}]</span>`
    : `<span class="mono">${esc(tk.v).replace(/ /g, '&nbsp;')}</span>`
  return `<span class="lr-chip tk ${tk.t === 'ai' ? 'ai' : tk.t === 'attr' ? 'attr' : ''}" draggable="${ed}" data-tok="${sid}:${i}">${body}${ed ? `<button data-act="rm-tok" data-sid="${sid}" data-i="${i}" title="${tr('移除', 'Remove')}">×</button>` : ''}</span>`
}

function sectionHTML(s, i, ed) {
  const D = ed ? '' : ' disabled'
  const act = k => S.zone?.sid === s.id && S.zone.kind === k ? ' active' : ''
  return `<div class="sec" data-sec="${s.id}">
    <div class="sec-head">
      <input type="text" data-sid="${s.id}" data-sf="name" placeholder="${tr('Section 名称', 'Section name')}" value="${esc(s.name)}"${D}>
      ${ed ? `<button class="ibtn" data-act="sec-up" data-sid="${s.id}"${i === 0 ? ' disabled' : ''} title="${tr('上移', 'Move up')}">↑</button>
        <button class="ibtn" data-act="sec-down" data-sid="${s.id}"${i === S.sheet.sections.length - 1 ? ' disabled' : ''} title="${tr('下移', 'Move down')}">↓</button>
        <button class="ibtn danger" data-act="sec-del" data-sid="${s.id}">${tr('删除', 'Remove')}</button>` : ''}
    </div>
    <div class="sec-body">
      <div><label class="f">${tr('FORMAT · 格式', 'FORMAT')}</label>
        <div class="fmt-row zone${act('format')}${s.format.length ? '' : ' empty-row'}" data-zone="format" data-sid="${s.id}" data-ph="${tr('还没有内容。可以插入 {attribute}、固定文字、或 [AI generated]。', 'Nothing yet. Insert an {attribute}, fixed text, or [AI generated].')}">
          ${s.format.map((tk, k) => tokenChip(tk, s.id, k, ed)).join('')}</div>
        <div class="fmt-prev">${s.format.length ? `${tr('读出来是', 'Reads as')}: <b>${esc(formatText(s.format))}</b>` : ''}</div>
        ${ed ? `<div class="fmt-add">
          <div class="grp"><select data-act-change="ins-attr" data-sid="${s.id}"><option value="">{attribute}…</option>
            <optgroup label="Attributes for AI">${S.opts.attributes.map(a => `<option>${esc(a)}</option>`).join('')}</optgroup>
            <optgroup label="Facts for AI">${S.opts.facts.map(a => `<option>${esc(a)}</option>`).join('')}</optgroup></select></div>
          <div class="grp"><input type="text" data-fixed="${s.id}" placeholder="${tr('固定文字 / 符号', 'Fixed text / characters')}"><button class="ibtn" data-act="add-text" data-sid="${s.id}">${tr('加入', 'Add')}</button></div>
          <div class="grp"><input type="text" data-ainote="${s.id}" placeholder="${tr('备注（可不填）', 'Note (optional)')}"><button class="ibtn" data-act="add-ai" data-sid="${s.id}">[AI generated]</button></div>
        </div><div class="lr-hint">${tr('固定文字里直接写 {seat_width} 也会变成 attribute。字段也可以从右侧拖进来；块可以拖动换顺序。', 'Typing {seat_width} inside fixed text also becomes an attribute. Fields can be dragged in from the side panel, and blocks can be dragged to reorder.')}</div>` : ''}
      </div>

      <div><label class="f">${tr('EXAMPLE · 例子（可多个）', 'EXAMPLES (one or more)')}</label>
        ${s.examples.map((ex, k) => `<div class="ex-item"><textarea data-sid="${s.id}" data-sf="ex" data-k="${k}" placeholder="${tr('写一个符合上面格式的完整例子', 'A complete example that follows the format above')}"${D}>${esc(ex)}</textarea>
          ${ed && s.examples.length > 1 ? `<button class="ibtn danger" data-act="ex-del" data-sid="${s.id}" data-k="${k}">×</button>` : ''}</div>`).join('')}
        ${ed ? `<button class="ibtn" data-act="ex-add" data-sid="${s.id}">${tr('+ 再加一个例子', '+ Add another example')}</button>` : ''}
      </div>

      <div><label class="f">${tr('INFO FOR AI · 要用到的信息', 'INFO FOR AI')}</label>
        <div class="zone${act('info')}" data-zone="info" data-sid="${s.id}">
          ${s.info.length ? `<div class="chips">${s.info.map(it => chipHTML(it, s.id, 'info', ed)).join('')}</div>` : `<span class="ph">${tr('点这里，从右侧把 fact / attribute 拖进来', 'Click here, then drag facts and attributes in from the side panel')}</span>`}
        </div></div>

      <div><label class="f">${tr('AVOID · 不要出现的信息 / 词', 'AVOID INFO / WORDS')}</label>
        <div class="zone${act('avoid')}" data-zone="avoid" data-sid="${s.id}">
          ${s.avoid.length ? `<div class="chips">${s.avoid.map(it => chipHTML(it, s.id, 'avoid', ed)).join('')}</div>` : `<span class="ph">${tr('点这里，拖字段进来，或在下面自己写要避开的词', 'Click here and drag fields in, or type words to avoid below')}</span>`}
        </div>
        ${ed ? `<div class="zone-add"><input type="text" data-avoid="${s.id}" placeholder="${tr('自己写一个要避开的词或短语，回车加入', 'Type a word or phrase to avoid, then Enter')}"><button class="ibtn" data-act="add-avoid" data-sid="${s.id}">${tr('加入', 'Add')}</button></div>` : ''}
      </div>

      <div><label class="f">${tr('WORDS / CHARACTERS · 长度', 'WORDS / CHARACTERS')}</label>
        <div class="len">
          <select data-sid="${s.id}" data-sf="len.unit"${D}>${LENGTH_UNITS.map(u => `<option value="${u}"${u === s.length.unit ? ' selected' : ''}>${u === 'words' ? tr('单词数', 'Words') : tr('字符数', 'Characters')}</option>`).join('')}</select>
          <span>${tr('最少', 'min')}</span><input type="number" min="0" data-sid="${s.id}" data-sf="len.min" value="${esc(s.length.min)}"${D}>
          <span>${tr('最多', 'max')}</span><input type="number" min="0" data-sid="${s.id}" data-sf="len.max" value="${esc(s.length.max)}"${D}>
        </div></div>
    </div>
  </div>`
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
  if (S.view !== 'edit' || !S.zone || !canEdit()) { side.classList.add('hidden'); return }
  side.classList.remove('hidden')
  const sc = sec(S.zone.sid)
  const kindLabel = { format: 'FORMAT', info: 'INFO FOR AI', avoid: 'AVOID' }[S.zone.kind]
  const ex = S.example
  const names = (S.sideTab === 'attr' ? S.opts.attributes : S.opts.facts)
  const q = S.fq.trim().toLowerCase()
  const vals = (S.sideTab === 'attr' ? ex?.attributes : ex?.facts) ?? {}
  const show = v => v == null || v === '' ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)
  side.innerHTML = `
    <div class="sh"><div style="display:flex;justify-content:space-between;gap:8px"><h3>${tr('给 AI 的字段', 'Fields for AI')}</h3><button class="ibtn" data-act="zone-close">×</button></div>
      <p>${tr(`正在往「${esc(sc?.name || '未命名')}」的 ${kindLabel} 里放。拖过去，或点一下加入。`, `Adding to ${kindLabel} of "${esc(sc?.name || 'Untitled')}". Drag a field over, or click it.`)}</p></div>
    <div class="ex-box"><input type="text" id="exmodel" placeholder="${tr('换一个型号看例子', 'Try another model number')}"><button class="ibtn" data-act="ex-load">${tr('载入', 'Load')}</button>
      <div class="cur">${ex ? tr(`例子型号：${esc(ex.model_number)}`, `Example model: ${esc(ex.model_number)}`) : tr('读取例子…', 'Loading example…')}</div></div>
    <div class="tabs"><button data-tab="attr" class="${S.sideTab === 'attr' ? 'on' : ''}">Attributes (${S.opts.attributes.length})</button>
      <button data-tab="fact" class="${S.sideTab === 'fact' ? 'on' : ''}">Facts (${S.opts.facts.length})</button></div>
    <div class="ex-box" style="border-bottom:0"><input type="text" id="fq" placeholder="${tr('搜索字段…', 'Search fields…')}" value="${esc(S.fq)}"></div>
    <div class="flist" id="flist">${names.filter(n => !q || n.toLowerCase().includes(q)).map(n => {
      const v = show(vals[n])
      return `<div class="fi" draggable="true" data-field="${esc(n)}"><span class="n">${esc(n)}</span><span class="v${v == null ? ' none' : ''}">${v == null ? tr('（这个例子里没有值）', '(no value on this example)') : esc(v)}</span></div>`
    }).join('')}</div>`
  const keep = document.activeElement?.id
  if (keep === 'fq') { const f = $('fq'); f.focus(); f.setSelectionRange(f.value.length, f.value.length) }
}

// ---------------------------------------------------------------- edits
function fieldKind(name) { return S.opts.attributes.includes(name) ? 'attr' : 'fact' }

function addToZone(sid, kind, name) {
  const s = sec(sid); if (!s) return
  if (kind === 'format') { s.format.push({ t: 'attr', v: name }); mark(); return render() }
  const list = kind === 'info' ? s.info : s.avoid
  const k = fieldKind(name)
  if (list.some(x => x.name === name)) return toast(tr('已经有了', 'Already there'))
  list.push({ kind: k, name })
  mark(); render()
}

function setZone(sid, kind) {
  S.zone = { sid, kind }
  document.querySelectorAll('.zone').forEach(z => z.classList.toggle('active', z.dataset.sid === sid && z.dataset.zone === kind))
  paintSide()
}

function setPath(path, val) {
  const sh = S.sheet
  if (path === 'title' || path === 'marketplace' || path === 'brand_voice') sh[path] = val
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
  mark(); render()
}

function exportRows(rows) {
  if (!rows.length) return
  downloadCsv(csvFileName(rows), csvRows(rows))
}

// ---------------------------------------------------------------- events
const main = $('main'), side = $('side')

main.addEventListener('click', e => {
  const t = e.target.closest('[data-act]')
  if (!t) {
    const z = e.target.closest('[data-zone]')
    if (z && canEdit()) setZone(z.dataset.sid, z.dataset.zone)
    return
  }
  const { act, sid, id, i, k, name } = t.dataset
  if (act === 'sel-all') {
    const q = S.q.trim().toLowerCase()
    const shown = S.rows.filter(r => (!S.mp || r.marketplace === S.mp) && (!q || [r.title, r.marketplace, r.created_by_name, ...(r.taxonomies ?? [])].join(' ').toLowerCase().includes(q)))
    shown.forEach(r => t.checked ? S.sel.add(r.id) : S.sel.delete(r.id))
    return render()
  }
  if (act === 'sel') { t.checked ? S.sel.add(id) : S.sel.delete(id); return render() }
  if (act === 'new') return openSheet(null)
  if (act === 'open') return openSheet(S.rows.find(r => r.id === id))
  if (act === 'fork') { openSheet(S.rows.find(r => r.id === id), { fork: true }); return toast(tr('已复制成新草稿，保存后才会生效', 'Copied to a new draft; it exists once you save')) }
  if (act === 'del') return remove(id)
  if (act === 'export-sel') return exportRows(S.rows.filter(r => S.sel.has(r.id)))
  if (act === 'export-shown') {
    const q = S.q.trim().toLowerCase()
    return exportRows(S.rows.filter(r => (!S.mp || r.marketplace === S.mp) && (!q || [r.title, r.marketplace, r.created_by_name, ...(r.taxonomies ?? [])].join(' ').toLowerCase().includes(q))))
  }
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
  if (act === 'ex-add') { sec(sid).examples.push(''); mark(); return render() }
  if (act === 'ex-del') { sec(sid).examples.splice(Number(k), 1); mark(); return render() }
  if (act === 'rm-tok') { sec(sid).format.splice(Number(i), 1); mark(); return render() }
  if (act === 'rm-item') {
    const list = t.dataset.list === 'info' ? 'info' : 'avoid'
    sec(sid)[list] = sec(sid)[list].filter(x => !(x.name === name && x.kind === t.dataset.kind))
    mark(); return render()
  }
  if (act === 'tx-rm') { S.sheet.taxonomies = S.sheet.taxonomies.filter(x => x !== name); mark(); return render() }
  if (act === 'add-text') {
    const inp = main.querySelector(`[data-fixed="${sid}"]`), v = inp.value
    if (!v) return
    sec(sid).format.push(...parseFormat(v)); mark(); return render()
  }
  if (act === 'add-ai') {
    const inp = main.querySelector(`[data-ainote="${sid}"]`)
    sec(sid).format.push({ t: 'ai', v: inp.value.trim() }); mark(); return render()
  }
  if (act === 'add-avoid') {
    const inp = main.querySelector(`[data-avoid="${sid}"]`), v = inp.value.trim()
    if (!v) return
    const s = sec(sid)
    if (!s.avoid.some(x => x.kind === 'custom' && x.name.toLowerCase() === v.toLowerCase())) s.avoid.push({ kind: 'custom', name: v })
    mark(); render(); return setZone(sid, 'avoid')
  }
})

main.addEventListener('input', e => {
  const t = e.target
  if (t.id === 'lq') { S.q = t.value; const p = t.selectionStart; render(); const n = $('lq'); n.focus(); n.setSelectionRange(p, p); return }
  if (t.id === 'txq') { S.txq = t.value; return paintTx() }
  if (t.dataset.f) return setPath(t.dataset.f, t.value)
  if (t.dataset.sf) return setSectionField(t.dataset.sid, t.dataset.sf, t.dataset.k, t.value)
})

main.addEventListener('change', e => {
  const t = e.target
  if (t.id === 'lmp') { S.mp = t.value; return render() }
  if (t.dataset.tx) {
    const set = new Set(S.sheet.taxonomies)
    t.checked ? set.add(t.dataset.tx) : set.delete(t.dataset.tx)
    S.sheet.taxonomies = [...set]; mark(); return paintTx()
  }
  if (t.dataset.actChange === 'ins-attr' && t.value) { sec(t.dataset.sid).format.push({ t: 'attr', v: t.value }); mark(); return render() }
  if (t.dataset.f) return setPath(t.dataset.f, t.value)
  if (t.dataset.sf) return setSectionField(t.dataset.sid, t.dataset.sf, t.dataset.k, t.value)
})

main.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return
  const d = e.target.dataset
  if (d.fixed) { e.preventDefault(); main.querySelector(`[data-act="add-text"][data-sid="${d.fixed}"]`).click() }
  else if (d.ainote) { e.preventDefault(); main.querySelector(`[data-act="add-ai"][data-sid="${d.ainote}"]`).click() }
  else if (d.avoid) { e.preventDefault(); main.querySelector(`[data-act="add-avoid"][data-sid="${d.avoid}"]`).click() }
})

// side panel
side.addEventListener('click', e => {
  const tab = e.target.closest('[data-tab]')
  if (tab) { S.sideTab = tab.dataset.tab; return paintSide() }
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
