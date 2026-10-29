'use strict';
/* ============================================================
   Language: 中文 / English.

   Every word the page shows is written twice, in place:  tr('中文', 'English').  tr() answers in the language that
   is on right now, so a string built at render time is always in the right one, and switching language is just
   "set LANG, draw everything again" (setLang). Words that end up INSIDE a prompt (cell text, the sentences the
   tool adds, Airtable field names, enum values) are the prompt's own and are never translated.

   The choice is kept under localStorage 'lang', the same key the other tool pages use, so it follows the person
   from page to page. With nothing stored, a browser that is not set to Chinese gets English (as the other pages do).

   The switch in the top right is a small slide switch: click it, press Space / Enter, use the arrow keys, or
   drag the knob to the other side.
   ============================================================ */

let LANG = 'zh';
try {
  LANG = localStorage.getItem('lang') || (typeof navigator !== 'undefined' && navigator.language && !/^zh/i.test(navigator.language) ? 'en' : 'zh');
} catch { /* private mode */ }
if (LANG !== 'en') LANG = 'zh';

// Where the prompt rows live: 'airtable' (the default) or 'supabase' (sql/122, boot.source). The texts below were written for
// Airtable; with the rows in Supabase every "Airtable" reads "Supabase", except in a text about Generation Items (still
// Airtable) and the few sentences that name both, which are reworded first.
let ROW_SOURCE = 'airtable';
const SOURCE_REWRITES = [
  ['Airtable 的行和 Supabase 里的源', '这一行和它在 Supabase 里的源'], ['The Airtable row and the source in Supabase', 'The row and its source in Supabase'],
  ['删掉 Airtable 的那一行和 Supabase 里的源', '删掉这一行和它在 Supabase 里的源'], ['before the Airtable row and the Supabase source are removed', 'before the row and its source in Supabase are removed'],
  ['直接删掉 Airtable 的行', '直接删掉这一行'], ['Deleting the Airtable row directly', 'Deleting the row directly'],
  ['Airtable 和 Supabase', 'Supabase'], ['Airtable and Supabase', 'Supabase'],
  ['已从 Airtable 导入', '已导入'], ['from Airtable; saving to Supabase', '; saving the source to Supabase'],
];
const srcText = s => {
  if (ROW_SOURCE !== 'supabase' || typeof s !== 'string' || !s.includes('Airtable') || /Generation Items/.test(s)) return s;
  for (const [a, b] of SOURCE_REWRITES) s = s.split(a).join(b);
  return s.replace(/Airtable/g, 'Supabase');
};
const tr = (zh, en) => srcText(LANG === 'en' ? en : zh);
// a count with its unit: "3 个字段" / "3 fields"
const nOf = (n, zh, enOne, enMany) => (LANG === 'en' ? n + ' ' + (n === 1 ? enOne : (enMany || enOne + 's')) : n + ' ' + zh);

// the fixed words in index.html, [selector, attribute | null (= text), 中文, English]
const CHROME = [
  ['.brand', 'title', '回到首页', 'Back to the home page'],
  ['#tourbtn', null, '导览', 'Tour'],
  ['#tourbtn', 'title', '按步骤带你认识这个页面', 'A step-by-step tour of this page'],
  ['#guidelink', null, '使用说明', 'Guide'],
  ['#guidelink', 'title', '完整的使用说明', 'The full guide'],
  ['.themeseg', 'aria-label', '主题', 'Theme'],
  ['.themeseg [data-t="light"]', null, '浅色', 'Light'],
  ['.themeseg [data-t="dark"]', null, '深色', 'Dark'],
  ['#signout', null, '退出', 'Sign out'],
  ['#rail', 'aria-label', '模板列表', 'Prompt list'],
  ['#side', 'aria-label', '预览、检查和对比', 'Preview, checks and diff'],
  ['#langsw', 'title', '拖动或点击，切换中文 / English', 'Drag or click to switch 中文 / English'],
];
function paintChrome() {
  document.documentElement.lang = LANG;
  for (const [sel, attr, zh, en] of CHROME) {
    const el = $(sel);
    if (!el) continue;
    if (attr) el.setAttribute(attr, tr(zh, en)); else el.textContent = tr(zh, en);
  }
  const sw = $('#langsw');
  if (sw) sw.setAttribute('aria-checked', LANG === 'en' ? 'true' : 'false');
}

function setLang(l) {
  if (l !== 'zh' && l !== 'en') return;
  const changed = l !== LANG;
  LANG = l;
  try { localStorage.setItem('lang', l); } catch { /* private mode */ }
  paintChrome();
  if (!changed) return;
  if (typeof tourSyncLang === 'function') tourSyncLang();   // 80-tour.js: the tour engine keeps its own copy of the language
  if (typeof renderAll === 'function' && typeof S !== 'undefined') renderAll();
}

// the slide switch: a click flips it, a drag carries the knob to whichever side it is nearer to
function setupLang() {
  paintChrome();
  document.body.classList.add('i18n-ready');   // until now the fixed words of index.html are still in the HTML's own language, so style.css keeps them out of sight
  const sw = $('#langsw');
  if (!sw) return;
  let drag = null, skipClick = false;
  const frac = (e, d) => Math.max(0, Math.min(1, d.from + (e.clientX - d.x0) / d.w));
  sw.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    skipClick = false;   // a drag whose click never came must not swallow the next real click
    drag = { x0: e.clientX, from: LANG === 'en' ? 1 : 0, w: Math.max(1, sw.getBoundingClientRect().width / 2), moved: false };
    try { sw.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  });
  sw.addEventListener('pointermove', e => {
    if (!drag) return;
    if (Math.abs(e.clientX - drag.x0) > 3) drag.moved = true;
    if (!drag.moved) return;
    sw.classList.add('dragging');
    sw.style.setProperty('--p', String(frac(e, drag)));
  });
  const release = e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    sw.classList.remove('dragging');
    sw.style.removeProperty('--p');
    if (d.moved && e.type === 'pointerup') { skipClick = true; setLang(frac(e, d) > 0.5 ? 'en' : 'zh'); }
  };
  sw.addEventListener('pointerup', release);
  sw.addEventListener('pointercancel', release);
  sw.addEventListener('click', () => {
    if (skipClick) { skipClick = false; return; }
    setLang(LANG === 'en' ? 'zh' : 'en');
  });
  sw.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); setLang('zh'); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setLang('en'); }
  });
}

// a lookup table of words: t[key] answers in the language that is on right now
function trTable(zh, en) {
  const o = {};
  for (const k of Object.keys(zh)) Object.defineProperty(o, k, { get: () => (LANG === 'en' && k in en ? en[k] : zh[k]), enumerable: true });
  return o;
}
