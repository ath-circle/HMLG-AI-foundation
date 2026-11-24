// Run in the browser on a page (or a scripts/header_test_copies.py copy). Prints how the header controls line up.
//   spread  = distance between the highest and the lowest centre line of the controls. Must be 0.
//   heights = the round buttons, the language / theme toggles and the sign-out button: 28 each (26 under 720px wide).
(() => {
  const q = '.ic-tour,.ic-guide,.vid-btn,.sw2,#signout,.hdr-ctl #who,.hdr-ctl .auth > span,.hdr-ctl .auth input,.hdr-ctl .auth button';
  const els = [...document.querySelectorAll(q)].filter((e) => e.offsetParent !== null);
  const rows = els.map((e) => { const r = e.getBoundingClientRect(); return { id: e.id || e.className.toString().split(' ')[0] || e.tagName, cy: r.top + r.height / 2, h: Math.round(r.height) }; });
  const cys = rows.map((r) => r.cy);
  const bar = document.querySelector('.site-hdr');
  const sun = document.querySelector('.sw2.theme svg');
  let sunOff = null;
  if (sun) { const b = sun.parentElement.getBoundingClientRect(), s = sun.getBoundingClientRect(); sunOff = [Math.round(((s.left + s.width / 2) - (b.left + b.width / 2)) * 10) / 10, Math.round(((s.top + s.height / 2) - (b.top + b.height / 2)) * 10) / 10]; }
  return `${location.pathname.split('/').pop()} vw=${innerWidth} controls=${rows.length} spread=${Math.round((Math.max(...cys) - Math.min(...cys)) * 10) / 10}` +
    ` bar=${bar ? Math.round(bar.getBoundingClientRect().height) : 'none'} pills=${[...document.querySelectorAll('#prefs .seg')].filter((e) => !e.classList.contains('sw2-src')).length}` +
    ` sunOffset=${sunOff ? sunOff.join(',') : 'n/a'} heights=${rows.map((r) => r.id + ':' + r.h).join(' ')}`;
})()
