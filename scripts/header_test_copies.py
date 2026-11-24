"""Sign-in-free copies of every page that uses the shared header, to look at and measure the header without logging in.

    python scripts/header_test_copies.py          writes web/<page dir>/_t_<page>.html next to each page
    python scripts/header_test_copies.py --clean  deletes them (do this before every deploy / commit)

Each copy has the page's own HTML and CSS, but no module scripts (the sign-in check and the page logic live there) and a small stub that draws
the shared language / theme buttons and a signed-in bar. Serve web/ (launch.json "web-static", port 8532), open a copy, then run
scripts/header_measure.js in the page (browser console / javascript_tool): it prints how far apart the centre lines of the header controls are
(must be 0) and their heights (28, or 26 on narrow screens)."""
import glob, os, re, sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web')

if '--clean' in sys.argv:
    for f in glob.glob(os.path.join(ROOT, '**', '_t_*.html'), recursive=True):
        os.remove(f)
        print('removed', os.path.relpath(f, ROOT))
    sys.exit()

STUB = """<script type="module">
import { initPrefs } from '/export-template/shared.js';
if (document.getElementById('prefs')) initPrefs(() => {});
const a = document.getElementById('auth');
if (a) a.innerHTML = '<span>someone@homelegance.com</span><button class="btn ghost" id="signout">Sign out</button>';
const w = document.getElementById('who');
if (w) { w.textContent = 'Someone'; w.hidden = false; }
const so = document.getElementById('signout'); if (so) so.hidden = false;
const t = document.getElementById('tourbtn'); if (t) { t.classList.remove('hidden'); t.hidden = false; }
</script>"""

for path in sorted(glob.glob(os.path.join(ROOT, '**', '*.html'), recursive=True)):
    rel = os.path.relpath(path, ROOT).replace('\\', '/')
    name = os.path.basename(rel)
    if name.startswith('_t_') or name == 'guide.html' or rel.startswith('_dev/'):
        continue
    html = open(path, encoding='utf-8').read()
    if 'data-site-header' not in html and 'data-site-controls' not in html:
        continue
    no_modules = re.sub(r'<script type="module"([^>]*)>.*?</script>', '', html, flags=re.S)
    out_dir = os.path.dirname(path)
    out_name = '_t_' + (name if name != 'index.html' else (os.path.basename(out_dir) if out_dir != ROOT else 'home') + '.html')
    with open(os.path.join(out_dir, out_name), 'w', encoding='utf-8') as f:
        f.write(no_modules.replace('</body>', STUB + '\n</body>'))
    print('wrote', os.path.relpath(os.path.join(out_dir, out_name), ROOT).replace('\\', '/'))
