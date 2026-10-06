// Prompt Assistant · boot
//   1. sign-in gate (same Supabase client and session as the other tool pages) and a UI-level admin check
//   2. load the page's scripts, in order (they share one global scope: see js/00-util.js)
//   3. connect them to the Edge Function `prompt-assistant`, then load everything
//
// This is an admin-only tool. The home page only lists it for admins, this page shows everyone else a plain
// "admin only" notice, and the Edge Function checks the role again on every call (that one is the real lock:
// static files are public, so nothing here is a secret and nothing here could be trusted to keep anyone out).
//
// ?dev=1 on localhost talks to scripts/prompt-assistant/dev_server.mjs instead (a fake Airtable and Supabase
// built from airtable-backup/, no sign-in) so the page can be tried without touching anything real.
// ?dev=1&as=tok-editor signs in as one of the fake non-admin accounts, to see what they get (see fakes.mjs).
const FILES = [
  '00-util', '01-i18n', '05-data', '10-model', '25-schema', '20-limits', '26-refactor', '27-blocks', '28-fields',
  '29-store', '30-checks', '40-render', '50-modals', '60-actions', '70-flows', '80-tour', '85-readonly',
];
const params = new URLSearchParams(location.search);
const DEV = params.has('dev') && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);

// before the scripts are there (or when they fail to load) tr() does not exist yet
const BL = (zh, en) => {
  let l = '';
  try { l = localStorage.getItem('lang') || ''; } catch { /* private mode */ }
  if (!l) l = /^zh/i.test(navigator.language || 'zh') ? 'zh' : 'en';
  return l === 'en' ? en : zh;
};

const loadScript = src => new Promise((ok, bad) => {
  const el = document.createElement('script');
  el.src = src;
  el.onload = ok;
  el.onerror = () => bad(new Error(BL('没能加载 ', 'Could not load ') + src));
  document.head.appendChild(el);
});

// May this signed-in person open the page? 'allowed' (active editor or admin) | 'denied' | 'unknown' (could not read it:
// leave it to the server, which answers 403 NOT_ALLOWED). Reviewers may not; editors look; only admins may change anything
// (the server decides: 403 NOT_ADMIN on every write). A signed-in user may read their own app_users row.
async function roleOf(sb, session) {
  try {
    const { data, error } = await sb.from('app_users').select('role,active').eq('user_id', session.user.id).maybeSingle();
    if (error) return 'unknown';
    return data && data.active && (data.role === 'admin' || data.role === 'editor') ? 'allowed' : 'denied';
  } catch { return 'unknown'; }
}

async function main() {
  let sb = null, role = 'allowed', who = '';
  if (!DEV) {
    ({ sb } = await import('/export-template/shared.js'));
    const toLogin = () => location.replace('/?next=' + encodeURIComponent(location.pathname + location.search));
    const { data } = await sb.auth.getSession();
    if (!data.session) { toLogin(); return; }
    sb.auth.onAuthStateChange((_event, session) => { if (!session) toLogin(); });
    who = data.session.user.email || '';
    role = await roleOf(sb, data.session);
  }

  for (const f of FILES) await loadScript('js/' + f + '.js');

  // the one place the page reaches the server
  API.transport = DEV
    ? async body => {
      const resp = await fetch('/functions/v1/prompt-assistant', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (params.get('as') || 'tok-admin') }, body: JSON.stringify(body),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new ApiError(resp.status, json);
      return json;
    }
    : async body => {
      const { data, error } = await sb.functions.invoke('prompt-assistant', { body });
      if (error) {
        // supabase-js only gives the status and body of a non-2xx answer through error.context
        const status = error.context && error.context.status;
        let json = {};
        try { json = await error.context.json(); } catch { /* not JSON */ }
        if (status) throw new ApiError(status, json);
        throw new Error(tr('连不上服务器：', 'Cannot reach the server: ') + error.message);
      }
      return data;
    };

  let theme = '';
  try { theme = localStorage.getItem('theme') || ''; } catch { /* private mode */ }
  S.theme = theme || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  S.who = who;
  setupLang();   // 01-i18n.js: the fixed words of the page + the 中 / EN switch
  syncChrome();

  const out = document.getElementById('signout');
  if (sb) { out.hidden = false; out.onclick = () => sb.auth.signOut(); }
  const whoEl = document.getElementById('who');
  if (whoEl && who) whoEl.textContent = who;
  // the guide is a separate page; on the dev server it needs ?dev=1 too, or it would send you to sign in
  if (DEV) document.getElementById('guidelink').href += '?dev=1';

  if (role === 'denied') {
    S.status = 'denied';
    renderAll();
    return;
  }
  APP.onReady = () => setupTour();   // 80-tour.js: offer the tour once there is something on screen to point at
  await loadAll();
}

main().catch(err => {
  document.body.classList.add('i18n-ready');   // whatever failed, do not leave the topbar hidden
  document.getElementById('main').innerHTML = '<div class="empty err"><div><b>' + BL('页面没能启动', 'The page could not start') + '</b><div class="mut">' +
    String(err && err.message || err).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</div></div></div>';
});
