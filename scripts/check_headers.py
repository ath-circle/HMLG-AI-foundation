"""Static check: every page's header comes from the shared component (web/site-header.js + site-header.css).

    python scripts/check_headers.py

Fails (exit 1) when a page
  - has a header (a top bar, #prefs, #tourbtn, #guidelink, a Guide link) but not through <div data-site-header> / <div data-site-controls>,
  - writes by hand what the component builds (#prefs, #tourbtn, #guidelink, #signout, #auth, .ic-tour, .ic-guide),
  - uses the component without loading /site-header.css and /site-header.js,
  - still loads the old hdr-icons files.
The measured part (every control on one centre line, 28px) is done in the browser: see CLAUDE.md "Checking a header".
Add a page to LEGACY only with a reason."""
import glob, os, re, sys

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web')

# pages that keep their own layout on purpose
LEGACY = {
    'export-template.html': 'old Airtable "Save reviewed" page with its own tab bar; only its Guide tab uses the icon CSS',
    'admin.html': 'accounts page, no shared header',
}
BY_HAND = [r'id="prefs"', r'id="tourbtn"', r'id="guidelink"', r'id="signout"', r'id="auth"', r'class="[^"]*\bic-(tour|guide)\b']
HAS_HEADER = [r'class="topbar', r'<header class="top', r'home-link', r'id="prefs"', r'id="tourbtn"']

problems, checked = [], []
for path in sorted(glob.glob(os.path.join(WEB, '**', '*.html'), recursive=True)):
    rel = os.path.relpath(path, WEB).replace('\\', '/')
    base = os.path.basename(rel)
    if base == 'guide.html' or rel.startswith('_dev/') or base.startswith('_t_'):
        continue
    html = open(path, encoding='utf-8').read()
    if rel in LEGACY:
        continue
    uses = 'data-site-header' in html or 'data-site-controls' in html
    has_header = any(re.search(p, html) for p in HAS_HEADER)
    if not uses and not has_header:
        continue
    checked.append(rel)
    if has_header and not uses:
        problems.append(f'{rel}: has a header that is not built by the shared component (use <div data-site-header> or <div data-site-controls>)')
        continue
    for p in BY_HAND:
        if re.search(p, html):
            problems.append(f'{rel}: writes {p} by hand; the component builds it (site-header.js)')
    for need in ('/site-header.css', '/site-header.js'):
        if need not in html:
            problems.append(f'{rel}: does not load {need}')
    if 'hdr-icons' in html:
        problems.append(f'{rel}: still loads the old hdr-icons files')
    # the placeholder must come before the script that builds it
    m = re.search(r'<div data-site-(?:header|controls)', html)
    j = html.find('/site-header.js')
    if m and j != -1 and j < m.start():
        problems.append(f'{rel}: /site-header.js is loaded before the header placeholder')

for old in ('hdr-icons.css', 'hdr-icons.js'):
    if os.path.exists(os.path.join(WEB, old)):
        problems.append(f'web/{old}: the old file is still there (delete it)')

print(f'{len(checked)} pages use the shared header: ' + ', '.join(checked))
if problems:
    print('\n'.join('PROBLEM ' + p for p in problems))
    sys.exit(1)
print('OK')
