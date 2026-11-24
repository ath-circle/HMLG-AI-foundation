# Project rules (Homelegance PIM, Supabase foundation)

These rules exist because the same component drifted from page to page (header buttons of different sizes, a language switch that was a pill on
one page and a button on another, a missing script). Follow them for every change, from any session.

## Pages (web/)

1. **One header.** Every page's header is built by the shared component, `web/site-header.js` + `web/site-header.css`:
   - `<div data-site-header ...>` is the whole standard top bar (back link, title, Guide, video / language / theme, sign-in);
   - `<div data-site-controls ...>` is only the control row, for a page whose header holds more (tabs, action buttons).
   The options are data attributes (documented at the top of `site-header.js`). **Never write by hand** `#prefs`, `#auth`, `#tourbtn`, `#guidelink`,
   `#signout`, the Tour / Guide buttons or their icons. **Never restyle those controls in a page's own CSS.** If one looks wrong, fix
   `site-header.css` / `site-header.js` so every page changes together.
2. **New page = copy `web/_dev/page-template.html`**, not the nearest existing page. Shared building blocks that already exist: `export-template/shared.js`
   (sign-in, language, theme, strings), `export-template/tool.css`, `export-template/tour.js` (guided tour), `bg.css`.
3. **Shared change = check every page.** After touching `site-header.*`, `shared.js`, `switch.js`, `tool.css` or `bg.css`, check all pages that use them
   (see "Checking a header"), not just the one you were working on.
4. Icon-only buttons (Tour = compass, Guide = open book) carry their label as text for the tooltip / screen readers; the text is not drawn.
5. Do not leave test copies behind: delete `web/**/_t_*.html` (`python scripts/header_test_copies.py --clean`) before deploying or committing.

## Checking a header

1. `python scripts/check_headers.py` — static: every page's header comes from the component, nothing is written by hand, no old files. Must print `OK`.
2. Look at it: `python scripts/header_test_copies.py` writes sign-in-free copies (`web/<dir>/_t_<page>.html`); serve `web/` (launch.json `web-static`),
   open each copy at 1280px wide (and once at about 500px, and once in light mode), run `scripts/header_measure.js` in the page.
   Expected: `spread=0` (all controls on one centre line), heights 28 (26 under 720px), `pills=0` (language / theme are one-button toggles),
   `sunOffset=0,0` (theme icon centred). Then `python scripts/header_test_copies.py --clean`.
3. Pages that need sign-in cannot be opened in the preview browser as they are; that is what the copies are for. Do not conclude "it is fine" from a copy
   of one page when the change touches shared files.

## Deploy / safety (existing practice)

- Web: `npx wrangler pages deploy web --project-name hmlg-ai-listing --branch main` with the Cloudflare variables from `.env`. Edge functions:
  `python scripts/deploy_function.py <name> <shared files>`. SQL: Management API, files in `sql/` in numeric order (two files may share a number,
  they must not depend on each other; use the next free number for new ones).
- Commit and push only when asked. Never leave secrets (`.env`) in a commit.
- Code containing backslashes or regexes: write it with the Write / Edit tools, not a shell heredoc (the shell eats backslashes).
