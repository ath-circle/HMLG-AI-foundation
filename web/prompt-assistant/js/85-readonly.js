/* ============================================================
   Read-only mode: editors can look at everything, change nothing.
   The server refuses every write from them (403 NOT_ADMIN), this is the part that keeps the page from offering it:
   every control that is not on the lists below is switched off, and the edit boxes become read-only.
   ============================================================ */
// what a read-only visitor may still do: move around, open and close things, read
const VIEW_ACT = new Set([
  'pick', 'rail-f', 'rail-toggle', 'scrim', 'theme', 'stage', 'sec-toggle', 'cell-toggle', 'json-toggle', 'cell-goto',
  'cell-expand', 'side-tab', 'pv-stage', 'check-locate', 'modal-bg', 'modal-close', 'tour', 'lib-open', 'lib-tab',
  'lib-sel', 'lib-goto', 'fields-open', 'fm-stage', 'diff-vs', 'promote-goto', 'reload-all',
]);
const VIEW_IN = new Set(['rail-q']);
const VIEW_CH = new Set(['pv-bounds', 'lib-pv']);

// should this event be dropped? (kind: 'act' | 'in' | 'ch')
function roBlocks(kind, key) {
  if (!S.readOnly) return false;
  return !(kind === 'act' ? VIEW_ACT : kind === 'in' ? VIEW_IN : VIEW_CH).has(key);
}

function roMessage() {
  const role = S.me && S.me.role ? S.me.role : 'editor';
  return tr('只读：你的账号（' + role + '）可以查看全部内容，但不能修改。需要修改请找 admin。',
    'Read-only: your account (' + role + ') can look at everything but cannot change anything. Ask an admin if something needs changing.');
}

// switch off whatever would change something; runs after every redraw
function roLock() {
  if (!S.readOnly) return;
  document.body.classList.add('ro');
  let bar = document.getElementById('robar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'robar';
    const top = document.querySelector('.topbar');
    top.parentNode.insertBefore(bar, top.nextSibling);
  }
  const msg = roMessage();
  if (bar.textContent !== msg) bar.textContent = msg;
  const tip = tr('只读：不能修改', 'Read-only: cannot change');
  document.querySelectorAll('[data-act]').forEach(el => {
    if (VIEW_ACT.has(el.dataset.act) || el.disabled) return;
    el.disabled = true; el.title = tip;
  });
  document.querySelectorAll('[data-in],[data-ch]').forEach(el => {
    const ok = el.dataset.in ? VIEW_IN.has(el.dataset.in) : VIEW_CH.has(el.dataset.ch);
    if (ok) return;
    if (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(checkbox|radio)$/.test(el.type))) el.readOnly = true;
    else el.disabled = true;
  });
  document.querySelectorAll('[contenteditable="true"]').forEach(el => el.setAttribute('contenteditable', 'false'));
  document.querySelectorAll('[draggable="true"]').forEach(el => el.setAttribute('draggable', 'false'));
}
let _roRaf = 0;
function roWatch() {
  if (typeof MutationObserver === 'undefined' || typeof document.querySelectorAll !== 'function') return;   // the test harness has no real DOM
  new MutationObserver(() => {
    if (_roRaf) return;
    _roRaf = requestAnimationFrame(() => { _roRaf = 0; roLock(); });
  }).observe(document.body, { childList: true, subtree: true });
  roLock();
}
