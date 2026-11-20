/* One-button toggles for the two-way switches (language, light/dark).
   Every two-button group matching GROUPS becomes a single small button: it shows the current state (中 / EN, or a sun / moon)
   and flips to the other one when clicked. The original buttons stay in the page (hidden): the toggle just clicks the right one,
   so each page's own handler still runs. */
(function () {
  var GROUPS = '#langSeg, #themeSeg, .lang-toggle, .theme-toggle, .toggle, .themeseg';

  var css = document.createElement('style');
  css.textContent = [
    '.sw2-src > button:not(.sw2){display:none !important}',
    '.sw2-src{border:0 !important;background:none !important;padding:0 !important;box-shadow:none !important;display:inline-flex !important}',
    // one small button that shows the current state and flips on click
    '.sw2{flex:none;display:inline-grid;place-items:center;min-width:34px;height:28px;padding:0 9px !important;margin:0;box-sizing:border-box;',
    'border:1px solid color-mix(in srgb,currentColor 35%,transparent) !important;border-radius:20px !important;background:transparent !important;color:inherit;',
    'font:700 12px "Source Sans 3","Noto Sans SC",system-ui,sans-serif !important;cursor:pointer;user-select:none;-webkit-user-select:none;line-height:1}',
    '.sw2.theme{min-width:28px;width:28px;padding:0 !important;border-radius:50% !important}',
    '.sw2 svg{display:block;width:15px;height:15px}',
    '.sw2:hover{border-color:var(--accent,#d9772b);color:var(--accent-text,var(--accent,#d9772b))}',
    '.sw2:focus-visible{outline:2px solid var(--accent,#d9772b);outline-offset:2px}',
    '@media (max-width:720px){.sw2{height:26px}.sw2.theme{width:26px;min-width:26px}}'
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

  var SUN = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

  function build(group) {
    var btns = Array.prototype.filter.call(group.children, function (c) { return c.tagName === 'BUTTON'; });
    if (btns.length !== 2 || group.classList.contains('sw2-src')) return;
    group.classList.add('sw2-src');
    var isTheme = isDarkBtn(btns[0]) || isDarkBtn(btns[1]);

    var sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'sw2' + (isTheme ? ' theme' : '');
    group.appendChild(sw);

    function cur() { return isOn(btns[1]) && !isOn(btns[0]) ? 1 : 0; }
    function sync() {
      var c = cur(), other = 1 - c;
      if (isTheme) sw.innerHTML = isDarkBtn(btns[c]) ? MOON : SUN;
      else sw.textContent = btns[c].textContent;
      var label = btns[0].textContent + ' / ' + btns[1].textContent;
      sw.setAttribute('aria-label', label + ' → ' + btns[other].textContent);
      sw.title = btns[other].textContent;
    }
    function choose(i) {
      if (isOn(btns[i]) && !isOn(btns[1 - i])) return;
      btns[i].click();
      if (isDarkBtn(btns[1]) !== isDarkBtn(btns[0])) surprise(isDarkBtn(btns[i]));
    }
    sync();
    var mo = new MutationObserver(sync);   // watch only the original buttons (the switch's own content lives outside them)
    btns.forEach(function (b) { mo.observe(b, { attributes: true, attributeFilter: ['class', 'aria-pressed'], childList: true, characterData: true, subtree: true }); });
    sw.addEventListener('click', function () { choose(1 - cur()); });
  }

  function scan() { document.querySelectorAll(GROUPS).forEach(build); }
  scan();
  // initPrefs() fills #prefs after load, so keep looking for new groups
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
