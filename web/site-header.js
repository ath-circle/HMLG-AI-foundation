// The one place the page header's controls are built (Tour, Guide, intro video / language / theme, sign-in / sign-out).
// Every page puts a placeholder where its header goes; this script, loaded right after it, replaces the placeholder with the real markup,
// so the buttons, their order, ids, classes and sizes are the same on every page (the look is /site-header.css).
// The ids the pages' own scripts look for are kept: #tourbtn, #guidelink, #prefs (shared.js initPrefs fills it), #auth (shared.js fills it),
// #who, #signout.
//
// Two placeholders:
//   <div data-site-header ...>extra</div>    the whole standard top bar: home link, title, [extra], spacer, controls
//   <div data-site-controls ...>extra</div>  only the controls, for pages whose header has more in it (tabs, action buttons)
// Options (data attributes):
//   data-home-text="&larr; Home"  data-home-i18n="home"       the back link (bar only; i18n key defaults to "home")
//   data-title="Templates" data-title-i18n="tpl.title" data-title-id="ttl"   the h1 (bar only)
//   data-guide="/x/guide" data-guide-i18n="key" data-guide-text="Guide"      the Guide button
//   data-tour="class" | "attr"  [data-tour-attrs='data-act="tour"']          the Tour button, hidden until the page shows it
//   data-prefs                  the box shared.js fills with the video / language / theme buttons (#prefs)
//   data-auth="shared"          #auth, filled by shared.js (sign-in form or the signed-in bar)
//   data-auth="who"             #who + #signout, driven by the page ([data-who-class], [data-signout-hidden], [data-signout-text])
//   [extra] (children of the placeholder) goes after the title in a bar, after Guide in a controls cluster.
// A test page that shows every variant: /_dev/headers.html
(function () {
  var ICON_TITLES = { zh: { tour: '导览', guide: '使用说明' }, en: { tour: 'Tour', guide: 'Guide' } };

  function esc(s) { return String(s == null ? '' : s).replace(/&(?![a-z]+;|#\d+;)/gi, '&amp;').replace(/"/g, '&quot;'); }
  function attr(name, v) { return v ? ' ' + name + '="' + esc(v) + '"' : ''; }

  function controlsHtml(o, extra) {
    var out = [];
    if (o.tour) {
      out.push('<button type="button" class="btn ghost sm ic-tour' + (o.tour === 'attr' ? '' : ' hidden') + '" id="tourbtn"' +
        (o.tour === 'attr' ? ' hidden' : '') + (o.tourAttrs ? ' ' + o.tourAttrs : '') + '>' + ICON_TITLES.zh.tour + '</button>');
    }
    if (o.guide) {
      out.push('<a class="btn ghost sm ic-guide" id="guidelink" href="' + esc(o.guide) + '"' + attr('data-i18n', o.guideI18n) + '>' +
        (o.guideText || ICON_TITLES.zh.guide) + '</a>');
    }
    if (extra) out.push(extra);
    if (o.prefs !== undefined) out.push('<div class="prefs" id="prefs"></div>');
    if (o.auth === 'shared') out.push('<div class="auth" id="auth"></div>');
    if (o.auth === 'who') {
      out.push('<span class="' + esc(o.whoClass || 'who') + '" id="who"></span>' +
        '<button type="button" class="btn ghost sm" id="signout"' + (o.signoutHidden !== undefined ? ' hidden' : '') + '>' + (o.signoutText || '退出') + '</button>');
    }
    return out.join('');
  }

  function barHtml(o, extra) {
    var home = '<a class="home-link" href="/"' + attr('data-i18n', o.homeI18n || 'home') + '>' + (o.homeText || '&larr; Home') + '</a>';
    var title = o.title ? '<h1' + attr('id', o.titleId) + attr('data-i18n', o.titleI18n) + '>' + esc(o.title) + '</h1>' : '';
    return '<div class="topbar site-hdr">' + home + title + (extra || '') + '<div class="spacer"></div>' +
      '<span class="hdr-ctl">' + controlsHtml(o) + '</span></div>';
  }

  function options(el) {
    var d = el.dataset;
    return {
      homeText: d.homeText, homeI18n: d.homeI18n, title: d.title, titleId: d.titleId, titleI18n: d.titleI18n,
      guide: d.guide, guideI18n: d.guideI18n, guideText: d.guideText,
      tour: d.tour === undefined ? '' : (d.tour === 'attr' ? 'attr' : 'class'), tourAttrs: d.tourAttrs,
      prefs: d.prefs, auth: d.auth, whoClass: d.whoClass, signoutHidden: d.signoutHidden, signoutText: d.signoutText,
    };
  }

  function mount() {
    document.querySelectorAll('[data-site-header]').forEach(function (el) {
      el.outerHTML = barHtml(options(el), el.innerHTML.trim());
    });
    document.querySelectorAll('[data-site-controls]').forEach(function (el) {
      var o = options(el), extra = el.innerHTML.trim();
      el.outerHTML = '<span class="hdr-ctl">' + controlsHtml(o, extra) + '</span>';
    });
    syncTitles();
  }

  // the buttons show only an icon: the tooltip (and aria-label) is the label text the page (or its language switch) puts in them
  function syncTitles() {
    document.querySelectorAll('.ic-tour, .ic-guide').forEach(function (el) {
      if (el.dataset.icSynced) return;
      el.dataset.icSynced = '1';
      var sync = function () {
        var label = (el.textContent || '').trim();
        if (!label) return;
        if (!el.getAttribute('title') || el.dataset.icAuto) { el.setAttribute('title', label); el.dataset.icAuto = '1'; }
        if (!el.getAttribute('aria-label') || el.dataset.icAuto) el.setAttribute('aria-label', label);
      };
      sync();
      new MutationObserver(sync).observe(el, { childList: true, characterData: true, subtree: true });
    });
  }

  // The language / theme buttons (#prefs, drawn by shared.js) become the one-button toggles through /switch.js. A page that forgot to load it
  // showed two-part pills instead (it happened twice), so the header makes sure it is there.
  function ensureToggles() {
    if (!document.getElementById('prefs') || document.querySelector('script[src*="/switch.js"]')) return;
    var s = document.createElement('script');
    s.src = '/switch.js';
    document.body.appendChild(s);
  }

  window.SiteHeader = { controlsHtml: controlsHtml, barHtml: barHtml, mount: mount, options: options };
  mount();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { syncTitles(); ensureToggles(); });
  } else { ensureToggles(); }
})();
