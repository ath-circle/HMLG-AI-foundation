// 页面导览（user flow tour）：首次进入时弹一个小浮窗问要不要看导览；
// 点「开始」后整页盖一层半透明灰罩，只留一个清晰的白框聚光灯；
// 点聚光灯 → 旁边弹出说明窗（Step 1/N、上一步、下一步…），一步步带用户走完整个流程。
//
// 用法：
//   import { initTour } from '../export-template/tour.js'
//   initTour({ id: 'dropbox', steps: [{ target: '#marketplace', title: {zh, en}, body: {zh, en} }] })
//
// 样式用页面自己的 CSS 变量（--panel / --ink / --line / --accent / --accent-ink / --muted），
// 所以深浅色主题会跟着走。target 找不到或当前被隐藏（比如没登录时的表单）的步骤会自动跳过。
import { lang } from './shared.js'

const UI = {
  zh: {
    offerTitle: '第一次用？看一遍使用流程吧',
    offerBody: '导览会一步步带你认识每个区域是做什么的，大约 1 分钟。',
    start: '开始导览', later: '以后再说', neverAsk: '不再提示',
    fab: '导览', fabTitle: '观看介绍视频，或重新查看使用流程导览',
    introTitle: 'HMLG AI Tools 介绍', introStart: '开始导览',
    clickHere: '点这里看看', step: 'Step {n} / {total}',
    next: '下一步', back: '上一步', done: '完成', skip: '跳过导览', close: '关闭',
    nothing: '当前页面没有可以介绍的区域。', demo: '示例数据', demoTitle: '这里显示的是演示用的假数据，不会真的提交或写入任何东西',
  },
  en: {
    offerTitle: 'First time here? Take a quick tour',
    offerBody: 'A guided walk-through of what each part of the page does — about a minute.',
    start: 'Start tour', later: 'Maybe later', neverAsk: "Don't ask again",
    fab: 'Tour', fabTitle: 'Watch the intro video, or replay the guided tour',
    introTitle: 'HMLG AI Tools intro', introStart: 'Start tour',
    clickHere: 'Click here', step: 'Step {n} / {total}',
    next: 'Next', back: 'Back', done: 'Done', skip: 'Skip tour', close: 'Close',
    nothing: 'Nothing to show on this page right now.', demo: 'Sample data', demoTitle: 'This is made-up demo data — nothing is really submitted or written',
  },
}
const ui = (k, vars) => {
  let s = (UI[lang()] ?? UI.zh)[k] ?? UI.zh[k] ?? k
  if (vars) for (const v in vars) s = s.replaceAll('{' + v + '}', vars[v])
  return s
}
const tr = o => (typeof o === 'string' ? o : (o?.[lang()] ?? o?.zh ?? ''))

const CSS = `
.tour-offer{position:fixed;right:20px;bottom:20px;z-index:10050;width:min(340px,calc(100vw - 32px));
  background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:14px;
  box-shadow:0 12px 40px rgba(0,0,0,.28);padding:16px 18px;font-size:14px;line-height:1.5;font-family:inherit;animation:tour-rise .35s ease-out}
.tour-offer video{display:block;width:100%;border-radius:9px;background:#000;margin:0 0 10px}
.tour-offer h4{margin:0 0 4px;font-size:15px}
.tour-offer p{margin:0 0 12px;color:var(--muted);font-size:13px}
.tour-offer .tour-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tour-offer .tour-never{margin-left:auto;background:none;border:0;color:var(--muted);font-size:12px;cursor:pointer;padding:4px;text-decoration:underline}
.tour-btn{font:inherit;font-size:13.5px;font-weight:600;padding:8px 16px;border-radius:9px;cursor:pointer;
  border:1px solid var(--line);background:var(--panel);color:var(--ink)}
.tour-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
.tour-btn:disabled{opacity:.4;cursor:default}
.tour-fab{position:fixed;right:20px;bottom:20px;z-index:10040;display:flex;align-items:center;gap:8px;
  height:42px;padding:0 16px 0 8px;border-radius:999px;border:1px solid var(--line);
  background:var(--panel);color:var(--ink);font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;
  box-shadow:0 6px 20px rgba(0,0,0,.2)}
.tour-fab i{font-style:normal;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;
  background:var(--accent);color:var(--accent-ink);font-weight:700;font-size:14px}
.tour-fab:hover{border-color:var(--accent)}

.tour-intro{position:fixed;inset:0;z-index:10070;display:grid;place-items:center;background:rgba(20,14,8,.72);padding:16px}
.tour-intro .tour-card{width:min(760px,100%);max-height:100%;overflow:auto;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:14px;padding:14px 16px 16px;box-shadow:0 16px 48px rgba(0,0,0,.4)}
.tour-intro h3{margin:0 0 10px;font-size:16px}
.tour-intro video{display:block;width:100%;max-height:68vh;border-radius:10px;background:#000}
.tour-intro .tour-row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
.tour-block{position:fixed;inset:0;z-index:10060;background:transparent}
.tour-spot{position:fixed;z-index:10061;box-sizing:border-box;cursor:pointer;
  border:3px solid #fff;box-shadow:0 0 0 100vmax rgba(38,38,32,.55),0 0 22px 2px rgba(255,255,255,.55);
  transition:left .3s ease,top .3s ease,width .3s ease,height .3s ease,border-radius .3s ease}
.tour-spot.wait::after{content:"";position:absolute;inset:-9px;border-radius:inherit;border:2px solid #fff;
  animation:tour-pulse 1.4s ease-out infinite;pointer-events:none}
.tour-spot.open{cursor:default}
.tour-hint{position:fixed;z-index:10062;padding:5px 12px;border-radius:999px;background:#fff;color:#2b1d12;
  font-size:12.5px;font-weight:600;line-height:1.2;font-family:inherit;box-shadow:0 4px 14px rgba(0,0,0,.3);pointer-events:none;white-space:nowrap;
  transition:left .3s ease,top .3s ease}
.tour-pop{position:fixed;z-index:10063;width:min(360px,calc(100vw - 24px));background:var(--panel);color:var(--ink);
  border:1px solid var(--line);border-radius:14px;box-shadow:0 16px 48px rgba(0,0,0,.35);padding:16px 18px 14px;
  font-size:14px;line-height:1.55;font-family:inherit;transition:left .3s ease,top .3s ease}
.tour-pop .tour-kick{font-size:11.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--accent-text,var(--accent));margin:0 0 4px}
.tour-pop h3{margin:0 0 6px;font-size:16px;line-height:1.3}
.tour-pop .tour-body{color:var(--ink);font-size:13.5px}
.tour-pop .tour-body b,.tour-pop .tour-body strong{font-weight:700}
.tour-pop .tour-body p{margin:0 0 6px}
.tour-pop .tour-body ul{margin:4px 0 6px;padding-left:18px}
.tour-pop .tour-foot{display:flex;align-items:center;gap:8px;margin-top:14px}
.tour-pop .tour-foot .tour-skip{margin-right:auto;background:none;border:0;color:var(--muted);font:inherit;font-size:12.5px;cursor:pointer;padding:4px 0;text-decoration:underline}
.tour-pop .tour-x{position:absolute;top:8px;right:10px;background:none;border:0;color:var(--muted);font-size:20px;line-height:1;cursor:pointer;padding:2px 6px}
.tour-dots{height:3px;border-radius:2px;background:var(--line);margin-top:10px;overflow:hidden}
.tour-dots i{display:block;height:100%;background:var(--accent);transition:width .3s ease}
.tour-demo{margin-left:8px;padding:1px 8px;border-radius:999px;font-size:10.5px;letter-spacing:.04em;text-transform:none;background:var(--accent);color:var(--accent-ink);vertical-align:1px}
@keyframes tour-pulse{0%{transform:scale(.96);opacity:.9}100%{transform:scale(1.12);opacity:0}}
@keyframes tour-rise{from{transform:translateY(12px);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion:reduce){.tour-spot,.tour-pop,.tour-hint{transition:none}.tour-spot.wait::after,.tour-offer{animation:none}}
@media (max-width:560px){.tour-pop{left:12px!important;right:12px;top:auto!important;bottom:12px;width:auto}}
`

const INTRO_VIDEO = 'https://images.homelegance.work/production/hmlg-ai-tools.mp4'
const seenKey = id => 'tour_seen_' + id
const getSeen = id => { try { return localStorage.getItem(seenKey(id)) === '1' } catch { return false } }
const setSeen = id => { try { localStorage.setItem(seenKey(id), '1') } catch { /* 隐私模式 */ } }

function visible(el) {
  if (!el || !el.isConnected) return false
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0 && el.getClientRects().length > 0
}
const resolveEl = s => (typeof s.target === 'function' ? s.target() : document.querySelector(s.target))

// 一段导览里，section 值相同（同一个对象引用）的连续几步算一节——步数提示从整段的
// 「Step N / 总数」换成「这节的名字 · Step n / 这节步数」，长导览分成几段看不会显得是
// 一整串数不清的步骤。没给 section 字段的开头几步（比如整体介绍）自动按"连续同为
// undefined"分成属于自己的一节，只是不带名字标签，照样有自己的 n / 这节步数，不会被
// 整段总数拖累；完全不用 section 字段的页面则每一步都落在同一个"整段"里，退回原来
// 「Step N / 总数」的样子——两种都是这同一段逻辑，不是各自特判。
function sectionRun(list, i) {
  const sec = list[i]?.section
  let start = i, end = i
  while (start > 0 && list[start - 1].section === sec) start--
  while (end < list.length - 1 && list[end + 1].section === sec) end++
  return { section: sec, start, end, idx: i - start + 1, total: end - start + 1 }
}

// step 可选字段：
//   enter()  —— 定位目标之前先跑一下（切标签页、塞示例数据，让「点了按钮之后」的界面能被指出来）
//   demo     —— true 时说明窗上会标一个「示例数据」徽章
//   section  —— 同一节的每一步传同一个 {zh,en} 对象（引用相同），见上面 sectionRun()
// 选项 onStart / onEnd：导览开始 / 结束时各调用一次（用来备份、还原页面状态）
export function initTour({ id, steps, autoOffer = true, offerDelay = 900, onStart, onEnd }) {
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.appendChild(style)

  let offerEl = null
  let fab = null
  let session = null // 进行中的导览

  function mountFab() {
    if (fab) return
    fab = document.createElement('button')
    fab.type = 'button'; fab.className = 'tour-fab'
    fab.onclick = () => intro()
    document.body.appendChild(fab)
    paintFab()
  }
  function paintFab() {
    if (!fab) return
    fab.title = ui('fabTitle')
    fab.innerHTML = `<i>?</i><span>${ui('fab')}</span>`
  }

  // the "?" button: the intro video first, with a button that goes on to the step-by-step tour
  function intro() {
    if (session || document.querySelector('.tour-intro')) return
    const box = document.createElement('div')
    box.className = 'tour-intro'
    box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true')
    box.innerHTML = `<div class="tour-card">
      <h3>${ui('introTitle')}</h3>
      <video controls autoplay playsinline preload="metadata" src="${INTRO_VIDEO}"></video>
      <div class="tour-row">
        <button type="button" class="tour-btn" data-a="close">${ui('close')}</button>
        <button type="button" class="tour-btn primary" data-a="go">${ui('introStart')}</button>
      </div></div>`
    const shut = () => { document.removeEventListener('keydown', onEsc, true); box.querySelector('video').pause(); box.remove() }
    const onEsc = e => { if (e.key === 'Escape') { e.stopPropagation(); shut() } }
    document.addEventListener('keydown', onEsc, true)
    box.addEventListener('click', e => { if (e.target === box) shut() })
    box.querySelector('[data-a=close]').onclick = shut
    box.querySelector('[data-a=go]').onclick = () => { shut(); start() }
    document.body.appendChild(box)
    box.querySelector('video').play?.().catch(() => { /* autoplay blocked: the controls are there */ })
  }

  function closeOffer(markSeen) {
    offerEl?.remove(); offerEl = null
    if (markSeen) setSeen(id)
    mountFab()
  }

  function showOffer() {
    if (offerEl || session) return
    offerEl = document.createElement('div')
    offerEl.className = 'tour-offer'
    offerEl.setAttribute('role', 'dialog')
    offerEl.innerHTML = `
      <video controls playsinline preload="metadata" src="${INTRO_VIDEO}"></video>
      <h4>${ui('offerTitle')}</h4>
      <p>${ui('offerBody')}</p>
      <div class="tour-row">
        <button type="button" class="tour-btn primary" data-a="start">${ui('start')}</button>
        <button type="button" class="tour-btn" data-a="later">${ui('later')}</button>
        <button type="button" class="tour-never" data-a="never">${ui('neverAsk')}</button>
      </div>`
    offerEl.querySelector('[data-a=start]').onclick = () => { closeOffer(true); start() }
    offerEl.querySelector('[data-a=later]').onclick = () => closeOffer(true)
    offerEl.querySelector('[data-a=never]').onclick = () => closeOffer(true)
    document.body.appendChild(offerEl)
    fab?.remove(); fab = null
  }

  // ---------------------------------------------------------
  function start() {
    if (session) return
    offerEl?.remove(); offerEl = null
    fab?.remove(); fab = null
    setSeen(id)

    const list = steps.filter(s => s.enter || visible(resolveEl(s)))
    if (!list.length) { mountFab(); alert(ui('nothing')); return }
    try { onStart?.() } catch (e) { console.warn('tour onStart', e) }

    const block = document.createElement('div'); block.className = 'tour-block'
    const spot = document.createElement('div'); spot.className = 'tour-spot wait'
    const hint = document.createElement('div'); hint.className = 'tour-hint'
    const pop = document.createElement('div'); pop.className = 'tour-pop'
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-modal', 'true')
    pop.hidden = true
    document.body.append(block, spot, hint, pop)

    session = { i: 0, opened: true, list, nodes: [block, spot, hint, pop] }
    spot.onclick = () => { if (!session.opened) { session.opened = true; render() } }

    const onKey = e => {
      if (e.key === 'Escape') end()
      else if (e.key === 'ArrowRight' && session.opened) go(1)
      else if (e.key === 'ArrowLeft' && session.opened) go(-1)
      else if (e.key === 'Enter' && session.opened) { e.preventDefault(); go(1) }
      else if ((e.key === 'Enter' || e.key === ' ') && !session.opened && document.activeElement === spot) { e.preventDefault(); spot.click() }
    }
    const onMove = () => place()
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    session.off = () => {
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
    spot.tabIndex = 0
    render(true)
  }

  function end() {
    if (!session) return
    session.off(); session.nodes.forEach(n => n.remove()); session = null
    try { onEnd?.() } catch (e) { console.warn('tour onEnd', e) }
    mountFab()
  }

  function go(d) {
    const j = session.i + d
    if (j < 0) return
    if (j >= session.list.length) { end(); return }
    session.i = j
    render(true)
  }

  function render(scroll) {
    const s = session.list[session.i]
    try { s.enter?.() } catch (e) { console.warn('tour enter', e) }
    const el = resolveEl(s)
    if (!visible(el)) { // 目标不可见（比如当前状态下没这块）：跳过这一步
      session.list.splice(session.i, 1)
      if (!session.list.length) return end()
      session.i = Math.min(session.i, session.list.length - 1)
      return render(scroll)
    }
    if (scroll) {
      // 手机上说明窗固定在底部，目标要放在上半屏才不会被盖住
      const phone = window.innerWidth <= 560
      el.scrollIntoView({ block: phone ? 'start' : 'center', inline: 'nearest', behavior: 'instant' })
      if (phone) window.scrollBy(0, -90)
    }
    const [, spot, hint, pop] = session.nodes
    const total = session.list.length
    spot.classList.toggle('wait', !session.opened)
    spot.classList.toggle('open', session.opened)
    hint.textContent = ui('clickHere')
    hint.style.display = session.opened ? 'none' : ''
    pop.hidden = !session.opened
    if (session.opened) {
      const last = session.i === total - 1
      const sec = sectionRun(session.list, session.i)
      const stepLabel = sec.section
        ? `${tr(sec.section)} · ${ui('step', { n: sec.idx, total: sec.total })}`
        : ui('step', { n: sec.idx, total: sec.total })
      const dotsPct = (sec.idx / sec.total) * 100
      pop.innerHTML = `
        <button type="button" class="tour-x" aria-label="${ui('close')}">&times;</button>
        <div class="tour-kick">${stepLabel}${s.demo ? `<span class="tour-demo" title="${ui('demoTitle')}">${ui('demo')}</span>` : ''}</div>
        <h3>${tr(s.title)}</h3>
        <div class="tour-body">${tr(s.body)}</div>
        <div class="tour-dots"><i style="width:${Math.round(dotsPct)}%"></i></div>
        <div class="tour-foot">
          ${last ? '' : `<button type="button" class="tour-skip">${ui('skip')}</button>`}
          <button type="button" class="tour-btn" data-a="back" ${session.i === 0 ? 'disabled' : ''}>${ui('back')}</button>
          <button type="button" class="tour-btn primary" data-a="next">${last ? ui('done') : ui('next')}</button>
        </div>`
      pop.querySelector('.tour-x').onclick = end
      pop.querySelector('.tour-skip')?.addEventListener('click', end)
      pop.querySelector('[data-a=back]').onclick = () => go(-1)
      const nb = pop.querySelector('[data-a=next]')
      nb.onclick = () => go(1)
      nb.focus({ preventScroll: true })
    }
    place()
  }

  // 聚光灯贴着目标；说明窗放在聚光灯旁边（右 > 左 > 下 > 上），并夹在视口内。
  function place() {
    if (!session) return
    const s = session.list[session.i]
    const el = resolveEl(s)
    if (!visible(el)) return
    const [, spot, hint, pop] = session.nodes
    const r = el.getBoundingClientRect()
    const pad = 8
    const w = r.width + pad * 2, h = r.height + pad * 2
    const x = r.left - pad, y = r.top - pad
    Object.assign(spot.style, {
      left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px',
      borderRadius: h <= 64 || Math.abs(w - h) < 8 ? '999px' : '16px',
    })
    const vw = window.innerWidth, vh = window.innerHeight

    if (!session.opened) {
      const hw = hint.offsetWidth || 90, hh = hint.offsetHeight || 26
      const below = y + h + 14 + hh < vh
      hint.style.left = Math.max(8, Math.min(vw - hw - 8, x + w / 2 - hw / 2)) + 'px'
      hint.style.top = (below ? y + h + 14 : Math.max(8, y - hh - 14)) + 'px'
      return
    }

    if (window.innerWidth <= 560) return // 手机上说明窗固定在底部，见 CSS
    const pw = pop.offsetWidth, ph = pop.offsetHeight, gap = 18
    const spots = [
      { l: x + w + gap, t: y + h / 2 - ph / 2, ok: x + w + gap + pw <= vw - 8 },
      { l: x - gap - pw, t: y + h / 2 - ph / 2, ok: x - gap - pw >= 8 },
      { l: x + w / 2 - pw / 2, t: y + h + gap, ok: y + h + gap + ph <= vh - 8 },
      { l: x + w / 2 - pw / 2, t: y - gap - ph, ok: y - gap - ph >= 8 },
    ]
    const pick = spots.find(p => p.ok) ?? { l: vw - pw - 12, t: vh - ph - 12 }
    pop.style.left = Math.max(8, Math.min(vw - pw - 8, pick.l)) + 'px'
    pop.style.top = Math.max(8, Math.min(vh - ph - 8, pick.t)) + 'px'
  }

  // ---------------------------------------------------------
  if (getSeen(id) || !autoOffer) mountFab()
  else setTimeout(showOffer, offerDelay)

  return {
    start, end,
    // 语言切换后调用，刷新浮窗/按钮文案
    refresh() {
      paintFab()
      if (offerEl) { // 第一次进入时弹出的「要不要看导览」小卡片也换语言
        offerEl.querySelector('h4').textContent = ui('offerTitle')
        offerEl.querySelector('p').textContent = ui('offerBody')
        offerEl.querySelector('[data-a=start]').textContent = ui('start')
        offerEl.querySelector('[data-a=later]').textContent = ui('later')
        offerEl.querySelector('[data-a=never]').textContent = ui('neverAsk')
      }
      if (session) render(false)
    },
  }
}
