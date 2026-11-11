// 模板 / 字段对照两个工具页共用：Supabase 客户端、语言、主题、登录条、复制导出。
// 只用 anon key（本来就是公开的）；写操作靠登录后的 authenticated 身份 + RLS 放行。
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0'
import { authStorage, setRemember } from './auth-storage.js'

export const SUPABASE_URL = 'https://hblbiephzplhcjiyhugd.supabase.co'
// 2026-09-15 项目切到 Supabase 新版 API key 体系，旧 anon key 已停用，改用新的 publishable key
export const SUPABASE_ANON_KEY = 'sb_publishable_jwoSe50x5Ad1s0KWJWbVuQ_vreiZDis'

// 登录会话默认只存 sessionStorage（不记住）；登录时勾「记住我」才存 localStorage。见 auth-storage.js
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storage: authStorage } })

export const $ = id => document.getElementById(id)
export const esc = s => String(s ?? '').replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// -------------------------------------------------------------
// 语言
// -------------------------------------------------------------
const DICT = {
  zh: {
    home: '← 首页', 'nav.export': '导出', 'nav.templates': '平台模板',
    'nav.mapping': '字段对照', 'nav.guide': '说明',
    'theme.light': '浅色', 'theme.dark': '深色',
    'auth.email': '邮箱', 'auth.password': '密码', 'auth.signin': '登录', 'auth.signout': '退出', 'auth.remember': '记住我',
    need_login: '要先登录才能修改',
    lock_msg: '请先登录（右上角）才能使用这个页面。',
    loading: '读取中…', search: '搜字段名…', all: '全部',
    copy_list: '复制这份清单', csv: '下载 CSV',
    copied: '已复制 {n} 行，可直接贴进 Excel',
    copy_blocked: '浏览器不让网页直接写剪贴板。内容已经全选好了，按 Ctrl+C 复制。',
    close: '关掉',
    'req.MANDATORY': '必填', 'req.CONDITIONAL': '看情况必填',
    'req.RECOMMENDED': '建议填', 'req.OPTIONAL': '可不填',
    vals_summary: '只能填这 {n} 个值之一',
    'th.col': '列', 'th.req': '必填', 'th.vals': '平台允许的值 / 说明',

    'tpl.title': '平台模板', 'tpl.grp': '{mp} · {n} 个类目',
    'tpl.cells': '这个模板一共几格要填', 'tpl.mand': '平台强制必填',
    'tpl.vals': '只能从固定选项里挑', 'tpl.key': '字段怎么认',
    'key.CODE_ROW': '模板自带字段码', 'key.DISPLAY_NAME': '用列标题当字段名',
    'key.GUID_ROW': '模板自带 GUID', 'key.COLUMN_POSITION': '按列的位置',
    'tpl.th.name': '字段名', 'tpl.th.code': '字段码', 'tpl.multi': '可以填多个值',
    'tpl.nomatch': '没有匹配的字段', 'tpl.csv.notes': '说明',

    'map.title': '字段对照', 'map.pick': '选一套对照表', 'map.notpl': '没模板',
    'map.readonly': '现在是只读。登录后才能改对照规则和写备注。',
    'map.no_tv': '这套对照表还没绑定平台模板，没法逐个字段核对。',
    'map.s.ruled': '字段已经说清楚怎么填', 'map.s.mand': '其中平台必填的',
    'map.s.gap': '还差这些必填的没定', 'map.s.notes': '条待处理备注',
    'map.gaps': '只看还没定的必填字段', 'map.rows': '{n} 条',
    'map.th.field': '平台字段', 'map.th.rule': '这一格填什么', 'map.th.note': '备注 / 建议',
    'src.CANONICAL': '抄产品资料', 'src.STATIC': '固定值', 'src.GENERATED': 'AI 写的文案',
    'src.ASSET': '产品图片', 'src.RELATION': '套装组件',
    'tr.PASSTHROUGH': '原样填', 'tr.CONSTANT': '固定值', 'tr.LOOKUP': '查词表翻译',
    'tr.REGEX_EXTRACT': '从文本里抠出数字', 'tr.TEXT_TEMPLATE': '按模板拼接',
    'tr.SPLIT_TO_SLOTS': '拆成多格', 'tr.UNIT_CONVERT': '换算单位', 'tr.ARITHMETIC': '算术计算',
    'tr.CONCAT_LIST': '合并成一串', 'tr.CONDITIONAL': '按条件取值',
    'rule.static': '固定填「{v}」', 'rule.gen': 'AI 文案的 {p}', 'rule.asset': '产品图片',
    'rule.canon': '{src}：{refs}', 'rule.canon_t': '{src}：{refs}（{t}）',
    'ed.pick_canon': '— 抄哪个产品字段 —', 'ed.pick_static': '— 从平台允许的值里挑 —',
    'ed.static_ph': '每次都填这个值', save: '保存', cancel: '取消',
    'map.set': '已定', 'map.inherited': ' · 从平台通用规则继承', 'map.unset': '还没定 · 点这里填',
    'note.ph': '写个建议或疑问…', 'note.save': '记下', 'note.edit': '改', 'note.del': '删',
    'note.add': '+ 备注', saved: '已保存', 'note.saved': '备注已记下',
    'map.csv.unset': '还没定', 'map.nomatch': '没有符合条件的字段',
  },
  en: {
    home: '← Home', 'nav.export': 'Export', 'nav.templates': 'Templates',
    'nav.mapping': 'Field Mapping', 'nav.guide': 'Guide',
    'theme.light': 'Light', 'theme.dark': 'Dark',
    'auth.email': 'Email', 'auth.password': 'Password', 'auth.signin': 'Sign in', 'auth.signout': 'Sign out', 'auth.remember': 'Remember me',
    need_login: 'Sign in first to make changes',
    lock_msg: 'Sign in (top right) to use this page.',
    loading: 'Loading…', search: 'Search fields…', all: 'All',
    copy_list: 'Copy this list', csv: 'Download CSV',
    copied: 'Copied {n} rows — paste straight into Excel',
    copy_blocked: 'Your browser blocked clipboard access. Everything is selected — press Ctrl+C to copy.',
    close: 'Close',
    'req.MANDATORY': 'Required', 'req.CONDITIONAL': 'Sometimes required',
    'req.RECOMMENDED': 'Recommended', 'req.OPTIONAL': 'Optional',
    vals_summary: 'One of {n} allowed values',
    'th.col': 'Col', 'th.req': 'Required', 'th.vals': 'Allowed values / notes',

    'tpl.title': 'Marketplace Templates', 'tpl.grp': '{mp} · {n} categories',
    'tpl.cells': 'Fields in this template', 'tpl.mand': 'Required by the marketplace',
    'tpl.vals': 'Pick-from-list fields', 'tpl.key': 'How fields are identified',
    'key.CODE_ROW': 'Built-in field codes', 'key.DISPLAY_NAME': 'Column headers as names',
    'key.GUID_ROW': 'Built-in GUIDs', 'key.COLUMN_POSITION': 'By column position',
    'tpl.th.name': 'Field', 'tpl.th.code': 'Field code', 'tpl.multi': 'Accepts multiple values',
    'tpl.nomatch': 'No matching fields', 'tpl.csv.notes': 'Notes',

    'map.title': 'Field Mapping', 'map.pick': 'Pick a mapping set', 'map.notpl': 'No template',
    'map.readonly': 'Read-only. Sign in to edit mappings and add notes.',
    'map.no_tv': "This mapping set isn't linked to a marketplace template yet, so fields can't be reviewed one by one.",
    'map.s.ruled': 'Fields with a fill rule', 'map.s.mand': 'Of those, required',
    'map.s.gap': 'Required fields still open', 'map.s.notes': 'Open notes',
    'map.gaps': 'Only open required fields', 'map.rows': '{n} rows',
    'map.th.field': 'Marketplace field', 'map.th.rule': 'What goes in this cell', 'map.th.note': 'Notes / suggestions',
    'src.CANONICAL': 'Copy from product data', 'src.STATIC': 'Fixed value', 'src.GENERATED': 'AI-written copy',
    'src.ASSET': 'Product images', 'src.RELATION': 'Set components',
    'tr.PASSTHROUGH': 'As is', 'tr.CONSTANT': 'Fixed value', 'tr.LOOKUP': 'Translate via lookup table',
    'tr.REGEX_EXTRACT': 'Pull numbers out of text', 'tr.TEXT_TEMPLATE': 'Combine with a template',
    'tr.SPLIT_TO_SLOTS': 'Split across cells', 'tr.UNIT_CONVERT': 'Convert units', 'tr.ARITHMETIC': 'Arithmetic',
    'tr.CONCAT_LIST': 'Join into one', 'tr.CONDITIONAL': 'Pick by condition',
    'rule.static': 'Always "{v}"', 'rule.gen': 'AI copy: {p}', 'rule.asset': 'Product images',
    'rule.canon': '{src}: {refs}', 'rule.canon_t': '{src}: {refs} ({t})',
    'ed.pick_canon': '— Which product field —', 'ed.pick_static': '— Pick an allowed value —',
    'ed.static_ph': 'Always use this value', save: 'Save', cancel: 'Cancel',
    'map.set': 'Set', 'map.inherited': ' · inherited from marketplace defaults', 'map.unset': 'Not set · click to fill',
    'note.ph': 'Add a suggestion or question…', 'note.save': 'Save note', 'note.edit': 'Edit', 'note.del': 'Delete',
    'note.add': '+ Note', saved: 'Saved', 'note.saved': 'Note saved',
    'map.csv.unset': 'Not set', 'map.nomatch': 'No fields match',
  },
}

let LANG = 'zh'
try { LANG = localStorage.getItem('lang') || (navigator.language?.startsWith('zh') ? 'zh' : 'en') } catch { /* 隐私模式 */ }
if (!DICT[LANG]) LANG = 'zh'

// 页面登记自己专用的文案，避免所有页面的字符串都堆在这里
export function addStrings(more) {
  for (const l of Object.keys(more)) Object.assign(DICT[l] ??= {}, more[l])
}

export const lang = () => LANG
// 页面自己带了语言开关（比如 Prompt Assistant）时，让这里的 lang() 跟着变（导览引擎读的就是它）
export function setLang(l) {
  if (!DICT[l] || l === LANG) return
  LANG = l
  try { localStorage.setItem('lang', LANG) } catch { /* 隐私模式 */ }
}
export function t(key, vars) {
  let s = DICT[LANG][key] ?? DICT.zh[key] ?? key
  if (vars) for (const k in vars) s = s.replaceAll('{' + k + '}', vars[k])
  return s
}

// 静态 HTML 里带 data-i18n 的元素
function applyStatic() {
  document.documentElement.lang = LANG === 'zh' ? 'zh' : 'en'
  document.querySelectorAll('[data-i18n]').forEach(el => { el.textContent = t(el.dataset.i18n) })
  const tk = document.body.dataset.titleKey
  if (tk) document.title = t(tk) + ' · Export Template'
}

// -------------------------------------------------------------
// 顶栏里的「语言 + 主题」开关。放在顶栏正常排版里（不是 fixed 浮层），
// 所以不会再和登录框叠在一起。
// -------------------------------------------------------------
export const INTRO_VIDEO = 'https://images.homelegance.work/production/hmlg-ai-tools.mp4'

// 介绍视频弹窗。onStart 有值时多一个「开始导览」按钮（导览的"？"按钮用）。
export function openIntroVideo({ onStart } = {}) {
  if (document.querySelector('.vid-intro')) return
  if (!document.getElementById('vid-intro-css')) {
    const st = document.createElement('style')
    st.id = 'vid-intro-css'
    st.textContent = `
.vid-intro{position:fixed;inset:0;z-index:10070;display:grid;place-items:center;background:rgba(20,14,8,.72);padding:16px}
.vid-intro .vid-card{width:min(760px,100%);max-height:100%;overflow:auto;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:14px;padding:14px 16px 16px;box-shadow:0 16px 48px rgba(0,0,0,.4)}
.vid-intro h3{margin:0 0 10px;font-size:16px}
.vid-intro video{display:block;width:100%;max-height:68vh;border-radius:10px;background:#000}
.vid-intro .vid-row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
.vid-intro .vid-row button{font:inherit;font-size:13.5px;font-weight:600;padding:8px 16px;border-radius:9px;cursor:pointer;border:1px solid var(--line);background:var(--panel);color:var(--ink)}
.vid-intro .vid-row button.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}`
    document.head.appendChild(st)
  }
  const zh = LANG === 'zh'
  const box = document.createElement('div')
  box.className = 'vid-intro'
  box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true')
  box.innerHTML = `<div class="vid-card">
    <h3>${zh ? 'Homelegance PIM Platform 介绍' : 'Homelegance PIM Platform intro'}</h3>
    <video controls autoplay playsinline preload="metadata" src="${INTRO_VIDEO}"></video>
    <div class="vid-row">
      <button type="button" data-a="close">${zh ? '关闭' : 'Close'}</button>
      ${onStart ? `<button type="button" class="primary" data-a="go">${zh ? '开始导览' : 'Start tour'}</button>` : ''}
    </div></div>`
  const video = box.querySelector('video')
  const shut = () => { document.removeEventListener('keydown', onEsc, true); video.pause(); box.remove() }
  const onEsc = e => { if (e.key === 'Escape') { e.stopPropagation(); shut() } }
  document.addEventListener('keydown', onEsc, true)
  box.addEventListener('click', e => { if (e.target === box) shut() })
  box.querySelector('[data-a=close]').onclick = shut
  const go = box.querySelector('[data-a=go]')
  if (go) go.onclick = () => { shut(); onStart() }
  document.body.appendChild(box)
  video.play?.().catch(() => { /* 自动播放被拦：控件还在 */ })
}

export function initPrefs(onLangChange) {
  const box = $('prefs')
  box.innerHTML = `
    <button type="button" class="vid-btn" id="introBtn"></button>
    <div class="seg" id="langSeg">
      <button type="button" data-lang="zh">中</button>
      <button type="button" data-lang="en">EN</button>
    </div>
    <div class="seg" id="themeSeg">
      <button type="button" data-theme="light"></button>
      <button type="button" data-theme="dark"></button>
    </div>`

  const paintTheme = mode => {
    document.documentElement.setAttribute('data-theme', mode)
    box.querySelectorAll('[data-theme]').forEach(b => {
      b.classList.toggle('on', b.dataset.theme === mode)
      b.textContent = t('theme.' + b.dataset.theme)
    })
  }
  const introBtn = box.querySelector('#introBtn')
  const paintIntro = () => {
    const label = LANG === 'zh' ? '播放介绍视频' : 'Play intro video'
    introBtn.title = label; introBtn.setAttribute('aria-label', label)
    introBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>'
  }
  introBtn.onclick = () => openIntroVideo()
  if (!document.getElementById('vid-btn-css')) {
    const st = document.createElement('style')
    st.id = 'vid-btn-css'
    st.textContent = '.vid-btn{display:inline-grid;place-items:center;width:28px;height:28px;padding:0;border-radius:50%;border:1px solid color-mix(in srgb,currentColor 35%,transparent);background:transparent;color:var(--muted);cursor:pointer}.vid-btn:hover{border-color:var(--accent);color:var(--accent)}'
    document.head.appendChild(st)
  }
  const paintLang = () => box.querySelectorAll('[data-lang]').forEach(b =>
    b.classList.toggle('on', b.dataset.lang === LANG))

  let theme = ''
  try { theme = localStorage.getItem('theme') || '' } catch { /* 隐私模式 */ }
  if (!theme) theme = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'

  box.querySelectorAll('[data-theme]').forEach(b => b.onclick = () => {
    theme = b.dataset.theme
    try { localStorage.setItem('theme', theme) } catch { /* 隐私模式 */ }
    paintTheme(theme)
  })
  box.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => {
    if (b.dataset.lang === LANG) return
    LANG = b.dataset.lang
    try { localStorage.setItem('lang', LANG) } catch { /* 隐私模式 */ }
    paintLang(); paintTheme(theme); paintIntro(); applyStatic()
    renderAuth()
    onLangChange?.()
  })

  paintTheme(theme); paintLang(); paintIntro(); applyStatic()
}

// -------------------------------------------------------------
// 登录条
// -------------------------------------------------------------
const AUTH = { session: null, email: '', err: null, onChange: null, remember: false }

function renderAuth() {
  const el = $('auth')
  if (!el) return
  if (AUTH.session) {
    el.innerHTML = `<span>${esc(AUTH.session.user.email)}</span>
      <button class="btn ghost" id="signout">${t('auth.signout')}</button>`
    $('signout').onclick = () => sb.auth.signOut()
    return
  }
  el.innerHTML = `${AUTH.err ? `<span style="color:var(--bad)">${esc(AUTH.err)}</span>` : ''}
    <input id="em" placeholder="${t('auth.email')}" value="${esc(AUTH.email)}" autocomplete="username" />
    <input id="pw" placeholder="${t('auth.password')}" type="password" autocomplete="current-password" />
    <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--muted);white-space:nowrap;cursor:pointer;margin:0;font-weight:400"><input type="checkbox" id="remember" style="width:auto;margin:0;padding:0"${AUTH.remember ? ' checked' : ''} />${t('auth.remember')}</label>
    <button class="btn" id="signin">${t('auth.signin')}</button>`
  $('em').oninput = e => { AUTH.email = e.target.value }
  $('remember').onchange = e => { AUTH.remember = e.target.checked }
  const go = async () => {
    AUTH.err = null
    setRemember($('remember').checked) // 必须在登录之前定好：会话写入哪个 storage 取决于它
    const { error } = await sb.auth.signInWithPassword({ email: $('em').value.trim(), password: $('pw').value })
    if (error) { AUTH.err = error.message; renderAuth() }
  }
  $('signin').onclick = go
  $('pw').onkeydown = e => { if (e.key === 'Enter') go() }
}

// 没登录就看不到页面内容（只剩顶栏和登录框）。只是界面上的门——数据本身
// 仍由各个 Edge Function 在服务器端校验。说明页不调用 initAuth，保持公开。
// 要等 getSession() 回来才锁，已登录的人刷新时不会闪一下锁屏。
function applyLock(session) {
  const page = document.querySelector('.page')
  if (!page) return
  if (!document.getElementById('lockStyle')) {
    const st = document.createElement('style'); st.id = 'lockStyle'
    st.textContent = '.page.locked > :not(.topbar):not(.lock-msg){display:none!important}'
    document.head.appendChild(st)
  }
  // 没登录：跳到首页的登录页，登录后回到这一页
  if (!session && location.pathname !== '/') {
    location.replace('/?next=' + encodeURIComponent(location.pathname + location.search))
  }
  page.classList.toggle('locked', !session)
  let msg = page.querySelector('.lock-msg')
  if (!session) {
    if (!msg) {
      msg = document.createElement('div'); msg.className = 'lock-msg'
      msg.style.cssText = 'margin:48px 0;text-align:center;color:var(--muted)'
      page.querySelector('.topbar').after(msg)
    }
    msg.textContent = t('lock_msg')
  } else msg?.remove()
}

export function initAuth(onChange) {
  AUTH.onChange = onChange
  sb.auth.getSession().then(({ data }) => { AUTH.session = data.session; renderAuth(); applyLock(AUTH.session); onChange?.(AUTH.session) })
  sb.auth.onAuthStateChange((_e, s) => { AUTH.session = s; renderAuth(); applyLock(s); onChange?.(s) })
  renderAuth()
}

// 没登录时点了要写的按钮：提示一句，并把光标送到邮箱框
export function promptLogin() {
  toast(t('need_login'))
  const em = $('em')
  if (em) { em.focus(); em.classList.add('flash'); setTimeout(() => em.classList.remove('flash'), 1200) }
}

// -------------------------------------------------------------
export function toast(msg) {
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = msg
  document.body.appendChild(el)
  setTimeout(() => el.remove(), 2200)
}

// 先试系统剪贴板；被浏览器拒了（企业策略 / 非安全来源 / 沙箱）就弹一个
// 已全选的文本框，用户自己 Ctrl+C —— 保证任何环境下数据都拿得走。
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { /* 往下走兜底 */ }

  const ta = document.createElement('textarea')
  ta.value = text
  ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
  document.body.appendChild(ta)
  ta.select()
  let ok = false
  try { ok = document.execCommand('copy') } catch { ok = false }
  ta.remove()
  if (ok) return true

  showCopyFallback(text)
  return 'manual'
}

function showCopyFallback(text) {
  const back = document.createElement('div')
  back.className = 'modal-back'
  back.innerHTML = `
    <div class="modal">
      <div class="muted" style="font-size:13px">${t('copy_blocked')}</div>
      <textarea readonly></textarea>
      <div style="text-align:right"><button class="btn" data-close="1">${t('close')}</button></div>
    </div>`
  document.body.appendChild(back)
  const ta = back.querySelector('textarea')
  ta.value = text
  ta.focus(); ta.select()
  const close = () => back.remove()
  back.querySelector('[data-close]').onclick = close
  back.onclick = e => { if (e.target === back) close() }
}

export function downloadCsv(filename, rows) {
  const csv = rows.map(r => r.map(c => {
    const s = String(c ?? '')
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }).join(',')).join('\r\n')
  // 开头的 BOM 让 Excel 按 UTF-8 打开，中文才不会乱码
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
