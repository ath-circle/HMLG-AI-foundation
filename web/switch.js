/* Slide switches for the two-way toggles (language, light/dark).
   Every two-button group matching GROUPS is turned into a switch you can drag or click.
   The original buttons stay in the page (hidden): the switch just clicks the right one, so each page's own handler still runs. */
(function () {
  var GROUPS = '#langSeg, #themeSeg, .lang-toggle, .theme-toggle, .toggle, .themeseg';

  var css = document.createElement('style');
  css.textContent = [
    '.sw2-src > button:not(.sw2){display:none !important}',
    '.sw2-src{border:0 !important;background:none !important;padding:0 !important;box-shadow:none !important;display:inline-flex !important}',
    '.sw2{--p:0;position:relative;flex:none;display:inline-grid;grid-template-columns:1fr 1fr;align-items:center;min-width:68px;height:28px;padding:2px !important;margin:0;box-sizing:border-box;',
    'border:1px solid color-mix(in srgb,currentColor 35%,transparent) !important;border-radius:20px !important;background:transparent !important;color:inherit;',
    'font:700 12px "Source Sans 3","Noto Sans SC",system-ui,sans-serif !important;cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}',
    '.sw2[aria-checked="true"]{--p:1}',
    '.sw2 span{position:relative;z-index:1;text-align:center;line-height:22px;padding:0 9px;white-space:nowrap;opacity:.75;transition:color .18s,opacity .18s}',
    '.sw2 .sw2-k{position:absolute;top:2px;left:2px;width:calc(50% - 2px);height:22px;border-radius:20px;background:var(--accent,#d9772b);box-shadow:0 1px 3px rgba(0,0,0,.25);',
    'transform:translateX(calc(var(--p) * 100%));transition:transform .18s ease}',
    '.sw2.dragging{cursor:grabbing}.sw2.dragging .sw2-k{transition:none}',
    '.sw2:not([aria-checked="true"]) .sw2-l,.sw2[aria-checked="true"] .sw2-r{color:var(--accent-ink,#fff);opacity:1}',
    '.sw2:hover{border-color:var(--accent,#d9772b)}',
    '.sw2:focus-visible{outline:2px solid var(--accent,#d9772b);outline-offset:2px}',
    '@media (max-width:720px){.sw2{height:26px;min-width:58px}.sw2 span{line-height:20px;font-size:11.5px;padding:0 7px}.sw2 .sw2-k{height:20px}}'
  ].join('');
  document.head.appendChild(css);

  function isOn(b) { return b.classList.contains('on') || b.getAttribute('aria-pressed') === 'true'; }

  function isDarkBtn(b) {
    return b.dataset.theme === 'dark' || b.dataset.t === 'dark' || b.dataset.themeBtn === 'dark' || b.id === 'themeDark';
  }

  // Easter egg: click the light/dark switch many times in a row (a pause of 60 s starts over) and the dark photo changes.
  // Click n (pairs of two clicks = one step) shows a special dark photo from step 6 to 11; light is always the normal one; after 11 it starts over.
  var SPECIAL = { 6: 7, 7: 8, 8: 9, 9: 10, 10: 11, 11: 12 }, clicks = 0, idle = 0, preloaded = false;   // SPECIAL: step -> photo number
  function surprise(toDark) {
    if (!preloaded) { preloaded = true; for (var k in SPECIAL) new Image().src = '/images/bg-dark-' + SPECIAL[k] + '.webp'; }
    clearTimeout(idle);
    idle = setTimeout(function () { clicks = 0; }, 60000);
    clicks++;
    var step = Math.ceil(clicks / 2);
    if (step > 11) { clicks = 1; step = 1; }
    var root = document.documentElement;
    if (toDark && SPECIAL[step]) root.style.setProperty('--bg-img', 'url(/images/bg-dark-' + SPECIAL[step] + '.webp)');
    else root.style.removeProperty('--bg-img');
  }

  function build(group) {
    var btns = Array.prototype.filter.call(group.children, function (c) { return c.tagName === 'BUTTON'; });
    if (btns.length !== 2 || group.classList.contains('sw2-src')) return;
    group.classList.add('sw2-src');

    var sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'sw2';
    sw.setAttribute('role', 'switch');
    sw.innerHTML = '<span class="sw2-l"></span><span class="sw2-r"></span><i class="sw2-k"></i>';
    group.appendChild(sw);

    var L = sw.firstChild, R = sw.children[1];
    function sync() {
      L.textContent = btns[0].textContent;
      R.textContent = btns[1].textContent;
      sw.setAttribute('aria-checked', isOn(btns[1]) && !isOn(btns[0]) ? 'true' : 'false');
      sw.setAttribute('aria-label', btns[0].textContent + ' / ' + btns[1].textContent);
    }
    function choose(i) {
      if (isOn(btns[i]) && !isOn(btns[1 - i])) return;
      btns[i].click();
      if (isDarkBtn(btns[1]) !== isDarkBtn(btns[0])) surprise(isDarkBtn(btns[i]));
    }
    sync();
    var mo = new MutationObserver(sync);   // watch only the original buttons (the switch's own text lives outside them)
    btns.forEach(function (b) { mo.observe(b, { attributes: true, attributeFilter: ['class', 'aria-pressed'], childList: true, characterData: true, subtree: true }); });

    // a click flips it; a drag carries the knob to whichever side it is nearer to
    var drag = null, skipClick = false;
    function frac(e, d) { return Math.max(0, Math.min(1, d.from + (e.clientX - d.x0) / d.w)); }
    sw.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      skipClick = false;
      drag = { x0: e.clientX, from: sw.getAttribute('aria-checked') === 'true' ? 1 : 0, w: Math.max(1, sw.getBoundingClientRect().width / 2), moved: false };
      try { sw.setPointerCapture(e.pointerId); } catch (_) { /* not capturable */ }
    });
    sw.addEventListener('pointermove', function (e) {
      if (!drag) return;
      if (Math.abs(e.clientX - drag.x0) > 3) drag.moved = true;
      if (!drag.moved) return;
      sw.classList.add('dragging');
      sw.style.setProperty('--p', String(frac(e, drag)));
    });
    function release(e) {
      if (!drag) return;
      var d = drag; drag = null;
      sw.classList.remove('dragging');
      sw.style.removeProperty('--p');
      if (d.moved && e.type === 'pointerup') { skipClick = true; choose(frac(e, d) > 0.5 ? 1 : 0); }
    }
    sw.addEventListener('pointerup', release);
    sw.addEventListener('pointercancel', release);
    sw.addEventListener('click', function () {
      if (skipClick) { skipClick = false; return; }
      choose(sw.getAttribute('aria-checked') === 'true' ? 0 : 1);
    });
    sw.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft') { e.preventDefault(); choose(0); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); choose(1); }
    });
  }

  function scan() { document.querySelectorAll(GROUPS).forEach(build); }
  scan();
  // initPrefs() fills #prefs after load, so keep looking for new groups
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
