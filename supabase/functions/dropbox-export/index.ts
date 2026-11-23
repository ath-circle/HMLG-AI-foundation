// =============================================================
// dropbox-export · Photo-link export tool
//
// For a batch of items (Supplier SKUs, or internal model_numbers), finds
// each item's media under the matching Dropbox marketplace root and writes
// the links into Supabase's dropbox_media_links table (sql/75, sql/98) — one
// row per (marketplace_code, Supplier SKU), media as JSONB keyed by each
// marketplace's own upload-template field names. The web page's results
// table reads them back through this function's "list" action. A re-run
// overwrites that row's media wholesale (see saveMediaLinks()), never merges.
// (Airtable's "Dropbox Image URL" base was the store until sql/98.) Input is
// groups of values (blank-line-separated in the frontend's textarea) rather
// than a flat list — every marketplace except Overstock just flattens the
// groups and treats each value as its own row, same as before; Overstock
// treats each group as one "family" (e.g. the Beige and Grey colorways of
// the same product) — see processOverstockFamily(). The family split is
// automatic (autoOverstockFamilies(): same style number + same set marker,
// only the color code differs); a blank line in the paste only forces a
// further split.
// Three different write shapes:
//   - Boscov ("sequentialImages"): images sorted by their trailing
//     _N and dropped into that marketplace's own numbered fields in order
//     (Boscov's Image 1-20).
//   - Overstock (handled separately, not via MarketplaceConfig.kind — see
//     processOverstockFamily()): the real template's Product Image 1-20 /
//     Variation Image 1-20 / Product PDF 1 columns follow a business rule
//     the user marked correct in two real template files (Ovstk_NewItemSetup_
//     SETS_202609 - Living Room Sets / Loveseats); see OVERSTOCK_RULES for the
//     other reference (four live-listing screenshots) and how they differ.
//     One row per SKU, not one merged row per family:
//       - gallery of a SKU = Main, Front, Side, Back, Open, Detail, Swatch
//         (no line drawing, no room scene). A master's ("#2"/"#3") gallery
//         also takes each component piece's (-1/-2/-3) Main..Open shots,
//         between its own main shot and its own detail/swatch.
//       - one item: Product Image = its gallery; Variation Image = just its
//         main shot (a master: the same whole gallery).
//       - color variants: only the anchor (first) row gets Product Image and
//         the Product PDF — masters: the anchor's gallery with the other
//         colors' main shots right after its own; single pieces: each
//         color's main shot. Every member gets its own gallery as Variation
//         Image.
//       - Photos of a SKU are only files named after it, once each; the
//         copies of other pieces inside a master folder are not its own.
//     Writes to the separate "Overstock (Product+Variation Pic)" table —
//     the older Overstock table (fields literally named after the shot
//     code, e.g. "41"/"BG 2"/"Swatch") is no longer written by this
//     function; the user is retiring it by hand.
//   - Amazon (handled separately, not via MarketplaceConfig — see
//     processAmazonByUpc()): simplified to search by UPC only, no Supplier
//     SKU/model_number crosswalk at all. Real Amazon Vendor Central "Item
//     setup" exports confirmed Vendor SKU = External Product ID = UPC for
//     these listings, and Amazon_AI's assembly-instruction PDFs are
//     literally named "InstallationManual_<UPC>.pdf" — so the input IS the
//     filename match, no folder-matching/prefix-guessing needed. Writes
//     Supplier SKU = the UPC itself, Internal Model Number = a best-effort
//     reverse lookup (sql/77) purely for traceability, Assembly
//     Instructions = the PDF link if Dropbox has that UPC's file.
//
// Two ways to identify an item, and both Supplier SKU and Internal Model
// Number are always written to the row regardless of which one was
// searched by:
//   - supplierSku:   the platform's own style number. Dropbox folders and
//                     filenames are keyed by this directly (e.g.
//                     "194S1031BR-1") — searched as-is.
//   - modelNumber:   our internal product_info_master.model_number.
//
// The Supplier SKU <-> model_number crosswalk for Overstock is NOT
// product_identifiers — surveyed real Dropbox folder names (600+ for
// OVSTK, 238 for WMDV) against live product_info_master rows and confirmed
// both marketplaces glue a per-category prefix directly onto our own
// model_number with no separator (e.g. "194S" + "4208BLK-1" =
// "194S4208BLK-1"). Those prefixes live in marketplace_categories.sku_prefix
// (sql/68), one row per real category where the mapping is confirmed, plus
// a placeholder "Unmapped prefix: X" row per prefix seen in the Dropbox
// scan but not yet traced to a specific category — marketplaceSkuPrefixes()
// below just wants the full set for a marketplace, not which category each
// belongs to, so an unmapped placeholder works exactly as well as a
// properly-categorized row until someone identifies it (an UPDATE, not a
// redeploy). Then:
//   - model_number -> Supplier SKU: try each candidate (bare model_number,
//     then model_number with each prefix prepended) against Dropbox
//     directly — whichever guess actually finds photos IS the Supplier SKU,
//     no further database round-trip needed.
//   - Supplier SKU -> model_number: try stripping each known prefix off
//     the SKU and check which stripped candidate is a real model_number
//     via wf_check_model_numbers (sql/67) — Supabase resolves this
//     direction since Dropbox can't tell us which guess is "real" here.
// Boscov needs neither: its Dropbox folders/files are bare model_numbers
// already (no prefix at all), and it has no marketplace_categories
// .sku_prefix rows. Its root sits directly under Dropbox's own root
// ("/Boscov Image"), not under /Ying like the others. Amazon has no
// crosswalk at all any more — see the file header, processAmazonByUpc().
//
// Wayfair and Home Depot are out of scope for this tool specifically:
// there's no Wayfair or THD folder under /Ying at all, so there is nothing
// for it to search regardless of any crosswalk. Their model_number <->
// Supplier SKU crosswalk (if needed elsewhere) still goes through
// product_identifiers (sql/65/66), which remains the fallback path for any
// marketplace with no sku_prefix rows of its own.
//
// Real Dropbox folders are inconsistent: sometimes every color's images
// sit flat in one SKU folder distinguished by a "<colorcode>_<n>.ext"
// filename prefix, sometimes each color gets its own subfolder. Both are
// handled: Dropbox's search_v2 is scoped to the marketplace root and
// matches either a filename prefix or a folder name; folder matches are
// expanded one level to collect the images inside.
//
// Auth: requires a signed-in Supabase user — verified against
// /auth/v1/user with the caller's own JWT. The Dropbox credentials are this
// function's own secrets and never reach the browser.
//
// Env: DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_REFRESH_TOKEN,
//      SB_URL (or SUPABASE_URL),
//      SB_ANON_KEY (or SUPABASE_ANON_KEY),
//      SB_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_ROLE_KEY)
// =============================================================

import { MARKETPLACE_CODE } from "../_shared/marketplaces.ts";
import { AsyncLocalStorage } from "node:async_hooks";

const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SB_ANON_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SERVICE_ROLE_KEY = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DBX_APP_KEY = Deno.env.get("DROPBOX_APP_KEY")!;
const DBX_APP_SECRET = Deno.env.get("DROPBOX_APP_SECRET")!;
const DBX_REFRESH_TOKEN = Deno.env.get("DROPBOX_REFRESH_TOKEN")!;

// Ordered list of Airtable field names to drop found images into, one
// marketplace's own real template fields at a time — first image fills the
// first field, and so on; unused trailing fields are cleared to null so a
// re-run with fewer images doesn't leave stale links behind. Only used by
// "sequentialImages" marketplaces (Boscov) — Overstock and Amazon
// are both handled entirely separately (see processOverstockFamily() and
// processAmazonByUpc() below).
// No real Boscov posting template on hand to mirror field names from (unlike
// the others, which come from actual downloaded .xlsx/.xlsm templates or,
// for Overstock, its own Dropbox shot-list codes) — user picked plain
// numbered fields for now.
const BOSCOV_IMAGE_FIELDS = Array.from({ length: 20 }, (_, i) => `Image ${i + 1}`);

// linkFormat: these links get copied straight into real marketplace upload
// templates. Overstock/Boscov need "raw=1" (the raw file bytes, no Dropbox
// download-page redirect); Amazon needs "dl=1" instead — see
// directLinkFor().
type MarketplaceConfig = { kind: "sequentialImages"; dropboxRoot: string; imageFields: string[]; linkFormat: "raw" | "dl" };

// Overstock and Amazon aren't in here — both are handled separately by
// their own dedicated functions (family-grouped / UPC-only) rather than the
// generic per-item loop below. OVERSTOCK_ROOT/AMAZON_AI_ROOT are still
// shared constants for those functions.
const OVERSTOCK_ROOT = "/Ying/Overstock";
const AMAZON_AI_ROOT = "/Ying/Amazon/Amazon_AI";

const MARKETPLACE: Record<string, MarketplaceConfig> = {
  // Boscov's Dropbox root sits at the top level (not under /Ying like the
  // others), and pointed at "Pic_New Item Setup_202607" itself rather than
  // its parent would miss any future dated batch folder Boscov adds later —
  // rooted one level up so search_v2 covers every batch automatically.
  Boscov: { kind: "sequentialImages", dropboxRoot: "/Boscov Image", imageFields: BOSCOV_IMAGE_FIELDS, linkFormat: "raw" },
};

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "tif", "tiff", "bmp"]);

// Overstock image "role", per a golden real-template export the user gave
// directly (a training PPT's text alone turned out unreliable — see the
// commit that introduced this constant for what it got wrong the first
// time). Each numeric role maps to a leading shot-list-code digit, e.g.
// "_4", "_41", "_42" are all Back regardless of the second digit. Codes
// 8x/9x and anything non-numeric that isn't Swatch have no defined role.
// Background (_BG, _BG_1, _newBG) is the room-scene shot: the live Overstock
// listings (the four case folders the user keeps in "dropbox - overstock")
// use it as the star/first Product Image, so it IS a role now; see
// buildOverstockMedia() / processOverstockFamily() for where it goes.
type OverstockRole = "Main" | "Front" | "Side" | "Back" | "Open" | "Detail" | "LineDrawing" | "Swatch" | "Background";
const OVERSTOCK_ROLE_BY_LEADING_DIGIT: Record<number, OverstockRole> = {
  1: "Main", 2: "Front", 3: "Side", 4: "Back", 5: "Open", 6: "Detail", 7: "LineDrawing",
};
// One item's "gallery": everything except the Background scene and the Line
// Drawing, which are placed separately (see processOverstockFamily()).
const OVERSTOCK_GALLERY_ORDER: OverstockRole[] = ["Main", "Front", "Side", "Back", "Open", "Detail", "Swatch"];
// What a master set (#2/#3) borrows from each of its component pieces
// (-1/-2/-3): just the product shots, not their detail/swatch/line drawing.
const OVERSTOCK_COMPONENT_ORDER: OverstockRole[] = ["Main", "Front", "Side", "Back", "Open"];

// Which reference decides the Product Image / Variation Image layout:
//   "sample"  = the two real Overstock template files the user marked as
//               correct (Ovstk_NewItemSetup_SETS_202609 Living Room Sets /
//               Loveseats): no room scene, no line drawing; a master's
//               Variation Image is its whole gallery.
//   "folders" = the four live-listing screenshots (room scene + line drawing
//               in Product Image, a master without variants has just 1
//               Variation Image).
// The two disagree on those points; flip this to switch.
const OVERSTOCK_RULES: "sample" | "folders" = "folders";

// Airtable field name a Dropbox filename's shot-list code maps to, given the
// resolved Supplier SKU it matched against. Same suffix-stripping approach
// as the rest of this file (exact/`_`/`-` prefix match against the SKU).
function collapseDup(s: string): string {
  return s.replace(/(.)\1+/g, "$1");
}

// What follows the SKU in a photo's file name ("" for the bare SKU, "61" for
// "<sku>_61"), or null if the name isn't this SKU's. `fuzzy` (used for a
// master's own files) also accepts a name whose SKU part only differs by a
// doubled letter, since real folders have typos like "194SS9728LGY#3_61".
// Not any looser than that: "#2PW" must not match "#3PW".
function skuRest(base: string, sku: string, fuzzy = false): string | null {
  const needle = sku.toLowerCase();
  const hay = base.toLowerCase();
  if (hay === needle) return "";
  if (hay.startsWith(needle + "_") || hay.startsWith(needle + "-")) return base.slice(sku.length + 1);
  // a stray "#" after the piece number: "194S8429-1#_71"
  if (hay.startsWith(needle + "#_")) return base.slice(sku.length + 2);
  if (fuzzy) {
    const target = collapseDup(needle);
    for (let i = hay.indexOf("_"); i >= 0; i = hay.indexOf("_", i + 1)) {
      if (collapseDup(hay.slice(0, i)) === target) return base.slice(i + 1);
    }
  }
  return null;
}

function classifyOverstockRole(fileName: string, supplierSku: string, fuzzy = false): OverstockRole | null {
  const ext = extOf(fileName);
  const base = fileName.slice(0, fileName.length - ext.length - 1);
  const rest = skuRest(base, supplierSku, fuzzy);
  if (rest === null) return null; // matched via parent-folder only, not a coded filename

  if (!rest) return "Main"; // bare SKU with no suffix at all is the primary/45° shot

  const upper = rest.toUpperCase();
  if (/^(NEW)?BG(_\d+)?$/.test(upper)) return "Background";
  if (/^SWCH\d*$/.test(upper) || upper === "SWATCH") return "Swatch";

  if (/^\d+$/.test(upper)) {
    const n = parseInt(upper, 10); // strips leading zeros, e.g. "01" -> 1
    const leadingDigit = n < 10 ? n : Math.floor(n / 10);
    return OVERSTOCK_ROLE_BY_LEADING_DIGIT[leadingDigit] ?? null;
  }

  return null; // anything else unmapped (e.g. codes 8x/9x)
}

type RoleGroups = Partial<Record<OverstockRole, DbxFile[]>>;

// Groups a SKU's matched files by role, in filename-sequence order within
// each role.
function groupOverstockImagesByRole(files: DbxFile[], supplierSku: string, fuzzy = false): RoleGroups {
  const groups: RoleGroups = {};
  for (const file of sortedImages(files)) {
    const role = classifyOverstockRole(file.name, supplierSku, fuzzy);
    if (!role) continue;
    (groups[role] ??= []).push(file);
  }
  return groups;
}

// A master's photos are not always numbered pieces (-1/-2/-3): a dining set
// has components named in the file, "<sku>_TBL_1.jpg", "<sku>_CHR_41.jpg". The
// number after the component name works like the plain shot codes (1 Main,
// 2 Front ... 7 Line Drawing). Tables come first, then the other components
// alphabetically.
const COMPONENT_FIRST = ["TBL"];
type ComponentShots = { comp: string; roles: RoleGroups };
function groupOverstockComponents(files: DbxFile[], supplierSku: string, fuzzy = false): ComponentShots[] {
  const byComp = new Map<string, RoleGroups>();
  for (const file of sortedImages(files)) {
    const ext = extOf(file.name);
    const rest = skuRest(file.name.slice(0, file.name.length - ext.length - 1), supplierSku, fuzzy);
    const m = rest?.toUpperCase().match(/^([A-Z]+)_(\d+)$/);
    if (!m || m[1] === "NEWBG" || m[1] === "BG") continue;
    const n = parseInt(m[2], 10);
    const role = OVERSTOCK_ROLE_BY_LEADING_DIGIT[n < 10 ? n : Math.floor(n / 10)];
    if (!role) continue;
    const groups = byComp.get(m[1]) ?? {};
    (groups[role] ??= []).push(file);
    byComp.set(m[1], groups);
  }
  const rank = (c: string) => { const i = COMPONENT_FIRST.indexOf(c); return i < 0 ? COMPONENT_FIRST.length : i; };
  return [...byComp.keys()]
    .sort((x, y) => rank(x) - rank(y) || x.localeCompare(y))
    .map((comp) => ({ comp, roles: byComp.get(comp)! }));
}

function dirOf(pathLower: string): string {
  return pathLower.slice(0, pathLower.lastIndexOf("/"));
}
function parentFolderName(pathLower: string): string {
  const d = dirOf(pathLower);
  return d.slice(d.lastIndexOf("/") + 1);
}

// A master set ("#2"/"#3", e.g. 194S9628BLK#3, 194S8457BRW#2PW) is made of
// component pieces named -1/-2/-3 plus the same suffix: #3 = pieces 1,2,3;
// #2 = pieces 2,3 (a loveseat + chair set has no piece 1). A multi-digit
// "#23LRC" is read as pieces 2 and 3.
function parseMasterSku(sku: string): { base: string; pieces: number[]; suffix: string } | null {
  const m = sku.match(/^(.+?)#(\d+)(.*)$/);
  if (!m) return null;
  const digits = m[2];
  let pieces: number[];
  if (digits.length > 1) pieces = digits.split("").map(Number);
  else {
    const n = Number(digits);
    pieces = n === 2 ? [2, 3] : Array.from({ length: n }, (_, i) => i + 1);
  }
  return { base: m[1], pieces, suffix: m[3] };
}

// The photos that really belong to `sku`: filename starts with the SKU, one
// copy per file name. The Overstock folders also hold COPIES of a single
// piece's photos inside each master's folder ("...BE#3/194S9646BE-1_1.jpg",
// so the master gallery is all in one place); for a non-master SKU those are
// not its own photos and would show up as duplicates (and sometimes a shot
// the real piece folder doesn't have), so they are skipped unless the caller
// is deliberately reading a master folder.
function ownImageFiles(files: DbxFile[], sku: string, opts: { allowMasterFolders?: boolean } = {}): DbxFile[] {
  const isMaster = sku.includes("#");
  const seen = new Set<string>();
  const out: DbxFile[] = [];
  for (const f of sortedImages(files)) {
    if (skuRest(f.name.slice(0, f.name.length - extOf(f.name).length - 1), sku, isMaster) === null) continue;
    if (!isMaster && !opts.allowMasterFolders && parentFolderName(f.path_lower).includes("#")) continue;
    const k = f.name.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }
  return out;
}

async function listDirFiles(accessToken: string, path: string): Promise<DbxFile[]> {
  const out: DbxFile[] = [];
  let data = await dbxPost(accessToken, "files/list_folder", { path });
  while (true) {
    for (const e of data.entries ?? []) if (e[".tag"] === "file") out.push(e);
    if (!data.has_more) break;
    data = await dbxPost(accessToken, "files/list_folder/continue", { cursor: data.cursor });
  }
  return out;
}

type OverstockMedia = {
  gallery: DbxFile[]; // Main..Swatch in order; for a master, with its pieces' shots in between
  background: DbxFile | null;
  lineDrawings: DbxFile[];
  main: DbxFile | null;
  fromNames: boolean; // master whose pieces were gathered by file name (no master folder holding copies)
};

// Everything one Overstock SKU contributes, from the four real listing
// cases the user keeps as the reference (single / master x with / without
// color variants):
//   gallery   = Main, Front, Side, Back, Open, Detail, Swatch (no Line
//               Drawing, no Background). A master's gallery is its own main
//               shot, then each piece's Main..Open shots in piece order,
//               then its own Front..Open, Detail and Swatch — the pieces
//               come from the copies in the master's folder, or, when the
//               photos sit together in one folder instead (e.g. the "-1"
//               folder of 194S9628), from the same folder by file name.
//   background = the room-scene shot (first one, if several).
//   lineDrawings = its own; a master with none of its own borrows its pieces'.
async function buildOverstockMedia(accessToken: string, sku: string, files: DbxFile[]): Promise<OverstockMedia> {
  const own = ownImageFiles(files, sku);
  const parsed = parseMasterSku(sku);
  const roles = groupOverstockImagesByRole(own, sku, !!parsed);
  const comps = groupOverstockComponents(own, sku, !!parsed);
  const compShots = comps.flatMap((c) => OVERSTOCK_COMPONENT_ORDER.flatMap((r) => c.roles[r] ?? []));

  let gallery: DbxFile[];
  let pieceLineDrawings: DbxFile[] = [];
  let fromNames = false;

  if (parsed) {
    const dirs = [...new Set(own.map((f) => dirOf(f.path_lower)))];
    const siblings: DbxFile[] = [];
    for (const d of dirs) siblings.push(...(await listDirFiles(accessToken, d)));
    fromNames = dirs.length > 0 && !dirs.some((d) => d.slice(d.lastIndexOf("/") + 1).includes("#"));

    const pieceShots: DbxFile[] = [];
    for (const k of parsed.pieces) {
      const pieceSku = `${parsed.base}-${k}${parsed.suffix}`;
      let cand = ownImageFiles(siblings, pieceSku, { allowMasterFolders: true });
      if (!cand.length) cand = ownImageFiles((await collectMatchedFiles(accessToken, OVERSTOCK_ROOT, pieceSku)).files, pieceSku);
      const byRole = groupOverstockImagesByRole(cand, pieceSku);
      pieceShots.push(...OVERSTOCK_COMPONENT_ORDER.flatMap((r) => byRole[r] ?? []));
      pieceLineDrawings.push(...(byRole.LineDrawing ?? []));
    }
    gallery = [
      ...(roles.Main ?? []),
      ...pieceShots,
      ...(["Front", "Side", "Back", "Open", "Detail", "Swatch"] as OverstockRole[]).flatMap((r) => roles[r] ?? []),
    ];
  } else {
    gallery = OVERSTOCK_GALLERY_ORDER.flatMap((r) => roles[r] ?? []);
    // component shots go after the SKU's own Main..Open, before Detail / Swatch
    if (compShots.length) {
      const own = (["Main", "Front", "Side", "Back", "Open"] as OverstockRole[]).reduce((n, r) => n + (roles[r]?.length ?? 0), 0);
      gallery.splice(own, 0, ...compShots);
    }
  }

  const seen = new Set<string>();
  gallery = gallery.filter((f) => { const k = f.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  // A master named by component ("#5" = table + chairs) takes only the last
  // component's line drawing (the chairs'), as in the real template; its
  // component shots stay out of the gallery.
  const lastCompDrawing = comps.length ? (comps[comps.length - 1].roles.LineDrawing ?? []).slice(0, 1) : [];
  const lineDrawings = (roles.LineDrawing ?? []).length ? roles.LineDrawing!
    : parsed ? (pieceLineDrawings.length ? pieceLineDrawings : lastCompDrawing)
    : [];
  return { gallery, background: roles.Background?.[0] ?? null, lineDrawings, main: roles.Main?.[0] ?? null, fromNames };
}

// Matches a PDF whose filename (minus extension) is EXACTLY `exactStem`,
// searched via Dropbox's fuzzy search_v2 on `searchQuery` (the substring
// most likely to surface it) then filtered to the one real hit. Needed
// wherever an identifying code sits as a filename SUFFIX rather than the
// prefix filenameMatchesSku() checks everywhere else in this file — see the
// two callers below for the two real cases that need this.
async function findPdfByExactStem(accessToken: string, root: string, searchQuery: string, exactStem: string): Promise<DbxFile | null> {
  const matches = await searchSupplierSku(accessToken, root, searchQuery);
  const wanted = exactStem.toLowerCase();
  for (const m of matches) {
    const meta = m.metadata?.metadata;
    if (!meta || meta[".tag"] !== "file" || extOf(meta.name) !== "pdf") continue;
    if (meta.name.slice(0, meta.name.length - 4).toLowerCase() === wanted) return meta;
  }
  return null;
}

// The AI_<SKU>.pdf assembly-instruction files live flat inside dated batch
// folders under "2_OVSTK PDF" (e.g. ".../2_OVSTK PDF/July 2026/
// AI_194S4208BLK-1.pdf") with the SKU as a suffix. Confirmed only the
// family's anchor SKU gets one (Dropbox has no AI_ file at all for the
// other colorways of a multi-variant family) — matches the golden export,
// where only the first/anchor row has Product PDF 1 filled in.
async function findOverstockAssemblyPdf(accessToken: string, supplierSku: string): Promise<DbxFile | null> {
  return findPdfByExactStem(accessToken, OVERSTOCK_ROOT, supplierSku, `ai_${supplierSku}`);
}

// Amazon_AI's assembly-instruction PDFs are named "InstallationManual_<UPC>
// .pdf" — confirmed against real Amazon Vendor Central "Item setup" exports
// that Vendor SKU = External Product ID = UPC for these listings, so the
// UPC the user searches by IS the filename match directly. No folder
// structure or crosswalk involved at all.
async function findAmazonAssemblyPdf(accessToken: string, upc: string): Promise<DbxFile | null> {
  return findPdfByExactStem(accessToken, AMAZON_AI_ROOT, upc, `installationmanual_${upc}`);
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function httpError(status: number, message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

// Every role (reviewer/editor/admin) gets full access to this tool — there's
// nothing to differentiate on — but it now requires a real signed-in
// account instead of being reachable anonymously. Resolves the caller's own
// Supabase Auth access token (sent by sb.functions.invoke once someone is
// signed in, not the shared anon key) to their app_users row.
async function requireSignedIn(req: Request): Promise<void> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  const userResp = token
    ? await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON, Authorization: `Bearer ${token}` } })
    : null;
  const user = userResp?.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) throw httpError(401, "Sign in with an active account to use this.");

  const roleResp = await fetch(
    `${SB_URL}/rest/v1/app_users?user_id=eq.${user.id}&select=role,active`,
    { headers: { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` } },
  );
  const rows = roleResp.ok ? await roleResp.json().catch(() => []) : [];
  const row = rows?.[0];
  if (!row?.active) throw httpError(403, "Sign in with an active account to use this.");
}

// ---------- Supabase: batch-check which candidate strings are real model_numbers ----------
async function checkModelNumbers(candidates: string[]): Promise<Set<string>> {
  if (!candidates.length) return new Set();
  const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_check_model_numbers`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_candidates: [...new Set(candidates)] }),
  });
  if (!r.ok) throw new Error(`wf_check_model_numbers ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const rows: { candidate: string; model_number: string | null }[] = await r.json();
  return new Set(rows.filter((row) => row.model_number).map((row) => row.candidate));
}

// ---------- Supabase: UPC -> internal model_number (sql/77) ----------
// Best-effort only — purely to fill "Internal Model Number" for
// traceability. Amazon's actual Dropbox lookup is UPC-keyed directly (see
// findAmazonAssemblyPdf()), no database round-trip needed for that part.
async function lookupModelNumbersByUpcs(upcs: string[]): Promise<Map<string, string | null>> {
  if (!upcs.length) return new Map();
  const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_lookup_model_numbers_by_upc`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_upcs: [...new Set(upcs)] }),
  });
  if (!r.ok) throw new Error(`wf_lookup_model_numbers_by_upc ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const rows: { upc: string; model_number: string | null }[] = await r.json();
  const map = new Map<string, string | null>();
  for (const row of rows) map.set(row.upc, row.model_number);
  return map;
}

// ---------- Supabase: known Supplier SKU prefixes for a marketplace ----------
// Sourced from marketplace_categories.sku_prefix (sql/68) rather than a
// hardcoded list, so a newly-identified prefix can be added with an
// UPDATE/INSERT and takes effect on the next request — no redeploy needed.
// Empty array = no prefix, Supplier SKU is the model_number verbatim
// (confirmed for Amazon).
async function marketplaceSkuPrefixes(marketplace: string): Promise<string[]> {
  const marketplaceCode = MARKETPLACE_CODE[marketplace] ?? marketplace;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_marketplace_sku_prefixes`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_marketplace_code: marketplaceCode }),
  });
  if (!r.ok) throw new Error(`wf_marketplace_sku_prefixes ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return await r.json();
}

// ---------- Supabase: product_identifiers crosswalk (marketplaces with no known prefix scheme) ----------
async function resolveSupplierSkusViaIdentifiers(modelNumbers: string[], marketplace: string): Promise<Map<string, string | null>> {
  const marketplaceCode = MARKETPLACE_CODE[marketplace] ?? marketplace;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_resolve_supplier_skus`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_model_numbers: modelNumbers, p_marketplace_code: marketplaceCode }),
  });
  if (!r.ok) throw new Error(`wf_resolve_supplier_skus ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const rows: { model_number: string; supplier_sku: string | null }[] = await r.json();
  const map = new Map<string, string | null>();
  for (const row of rows) map.set(row.model_number, row.supplier_sku);
  return map;
}

// product_info_master.internal_item_type of one model number ("Dining Room
// Chairs"), or null when unknown. Best effort: a lookup failure is "unknown".
async function itemTypeOf(modelNumber: string | null): Promise<string | null> {
  if (!modelNumber) return null;
  try {
    const r = await fetch(
      `${SB_URL}/rest/v1/product_info_master?model_number=eq.${encodeURIComponent(modelNumber)}&select=internal_item_type&limit=1`,
      { headers: { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` } },
    );
    if (!r.ok) return null;
    const rows: { internal_item_type: string | null }[] = await r.json();
    return rows[0]?.internal_item_type ?? null;
  } catch {
    return null;
  }
}

async function resolveModelNumbersViaIdentifiers(supplierSkus: string[], marketplace: string): Promise<Map<string, string | null>> {
  const marketplaceCode = MARKETPLACE_CODE[marketplace] ?? marketplace;
  const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_resolve_model_numbers`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_supplier_skus: supplierSkus, p_marketplace_code: marketplaceCode }),
  });
  if (!r.ok) throw new Error(`wf_resolve_model_numbers ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const rows: { supplier_sku: string; model_number: string | null }[] = await r.json();
  const map = new Map<string, string | null>();
  for (const row of rows) map.set(row.supplier_sku, row.model_number);
  return map;
}

// ---------- Dropbox ----------
let cachedAccessToken: { token: string; expiresAt: number } | null = null;

async function dbxAccessToken(): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now() + 60_000) return cachedAccessToken.token;
  const r = await fetch("https://api.dropboxapi.com/oauth2/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + btoa(`${DBX_APP_KEY}:${DBX_APP_SECRET}`),
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: DBX_REFRESH_TOKEN }),
  });
  if (!r.ok) throw new Error(`Dropbox token refresh ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  cachedAccessToken = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cachedAccessToken.token;
}

// Dropbox answers 429 too_many_requests (with retry_after seconds) when the
// app sends too many calls (this includes other people running the tool at
// the same time: the limit is shared). A short wait is worth retrying. A long
// one is not: sleeping 30s a few times pushes the request past Supabase's
// ~150s gateway limit and the whole batch dies with an unreadable error. So
// above RATE_LIMIT_MAX_WAIT_S we fail fast with a message the page recognizes
// ("rate-limited") and the page re-sends those rows after waiting.
const RATE_LIMIT_MAX_WAIT_S = 20;

// Supabase cuts a request off at ~150s. Each request gets a time budget
// (REQUEST_BUDGET_MS); once it is used up, further Dropbox calls fail fast
// with a "rate-limited" message so the request still returns on time with
// what it finished, and the page re-sends the rest. AsyncLocalStorage keeps
// the deadline per request when one isolate serves several at once.
const REQUEST_BUDGET_MS = 110_000;
const budget = new AsyncLocalStorage<{ deadline: number }>();
function budgetLeftMs(): number { const b = budget.getStore(); return b ? b.deadline - Date.now() : Infinity; }
async function dbxPost(accessToken: string, api: string, body: unknown): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    if (budgetLeftMs() <= 0) throw new Error("Dropbox is rate-limited (this request ran out of time), retry later");
    const r = await fetch(`https://api.dropboxapi.com/2/${api}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    if (r.status === 429) {
      let wait = Number(r.headers.get("retry-after"));
      if (!wait) { try { wait = JSON.parse(text)?.error?.retry_after; } catch { /* not JSON */ } }
      wait = Number(wait) || 5;
      if (wait > RATE_LIMIT_MAX_WAIT_S || attempt >= 2 || (wait + 1) * 1000 > budgetLeftMs()) throw new Error(`Dropbox is rate-limited, retry in ${wait}s`);
      await new Promise((res) => setTimeout(res, (wait + 1) * 1000));
      continue;
    }
    // 502/503/504: Dropbox itself is briefly down; it usually answers on the next try
    if (r.status >= 502 && r.status <= 504 && attempt < 3 && 3000 < budgetLeftMs()) {
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
      continue;
    }
    if (!r.ok) throw new Error(`Dropbox ${api} ${r.status}: ${r.status >= 500 ? "Dropbox is temporarily unavailable, retry later" : text.slice(0, 400)}`);
    return text ? JSON.parse(text) : null;
  }
}

// Like Promise.all(items.map(fn)) but at most `limit` in flight, so a
// 40-image family doesn't fire 40 Dropbox calls at the same moment.
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

type DbxFile = { path_lower: string; path_display: string; name: string };

async function searchSupplierSku(accessToken: string, root: string, supplierSku: string): Promise<any[]> {
  const data = await dbxPost(accessToken, "files/search_v2", {
    query: supplierSku,
    options: { path: root, max_results: 200, filename_only: true, file_status: "active" },
  });
  return data?.matches ?? [];
}

// Recursive: some SKU folders hold images directly, others nest each color
// variant in its own subfolder one level down (e.g.
// ".../8301-1PW/8301BRW-1PW/*.jpg") — a non-recursive listing silently
// returns zero files for the latter shape, which looks identical from the
// caller's side to "this SKU has no photos".
async function listFolder(accessToken: string, path: string): Promise<DbxFile[]> {
  const out: DbxFile[] = [];
  let data = await dbxPost(accessToken, "files/list_folder", { path, recursive: true });
  while (true) {
    for (const e of data.entries ?? []) if (e[".tag"] === "file") out.push(e);
    if (!data.has_more) break;
    data = await dbxPost(accessToken, "files/list_folder/continue", { cursor: data.cursor });
  }
  return out;
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i + 1).toLowerCase();
}

function sequenceKey(name: string): [number, string] {
  const base = name.slice(0, name.length - extOf(name).length - 1);
  const m = base.match(/_(\d+)$/);
  return m ? [Number(m[1]), base] : [Number.MAX_SAFE_INTEGER, base];
}

function filenameMatchesSku(name: string, supplierSku: string): boolean {
  const base = name.slice(0, name.length - extOf(name).length - 1);
  const needle = supplierSku.toLowerCase();
  const hay = base.toLowerCase();
  return hay === needle || hay.startsWith(needle + "_") || hay.startsWith(needle + "-");
}

// A file whose own name doesn't follow the "<sku>_<n>.ext" convention still
// counts if it lives directly inside a folder named exactly after the SKU
// (real photos are sometimes named descriptively, e.g. a product title
// instead of the SKU) — this only matters when Dropbox's search surfaces
// the file itself as the match rather than its containing folder.
function parentFolderMatchesSku(pathLower: string, supplierSku: string): boolean {
  const parts = pathLower.split("/");
  const parent = parts[parts.length - 2];
  return parent === supplierSku.toLowerCase();
}

// `matched` is true the moment Dropbox has ANYTHING under this SKU (a file
// or a folder), even if none of it is an image (e.g. a folder that only
// holds an installation-manual PDF) — that distinction matters to callers
// deciding whether a candidate prefix guess is the real Supplier SKU: a
// real SKU with zero photos is a different outcome from "no such SKU".
// Returns every matched file regardless of extension (images, PDFs,
// videos, stray .eps design files) — callers filter/classify for their own
// marketplace's needs (see sortedImages() and classifyOverstockRole()).
async function collectMatchedFiles(accessToken: string, root: string, supplierSku: string): Promise<{ files: DbxFile[]; matched: boolean }> {
  const matches = await searchSupplierSku(accessToken, root, supplierSku);
  const files: DbxFile[] = [];
  const seenPaths = new Set<string>();
  const seenFolders = new Set<string>();
  let matched = false;

  for (const m of matches) {
    const meta = m.metadata?.metadata;
    if (!meta) continue;
    if (meta[".tag"] === "file") {
      if (!filenameMatchesSku(meta.name, supplierSku) && !parentFolderMatchesSku(meta.path_lower, supplierSku)) continue;
      matched = true;
      if (seenPaths.has(meta.path_lower)) continue;
      seenPaths.add(meta.path_lower);
      files.push(meta);
    } else if (meta[".tag"] === "folder") {
      if (seenFolders.has(meta.path_lower)) continue;
      seenFolders.add(meta.path_lower);
      // Dropbox's search is fuzzy/token-based, not exact — it will return a
      // folder as "relevant" even when the folder's real name has nothing
      // to do with the candidate string (e.g. querying the bare model
      // number "1031BR-1" can surface a folder actually named
      // "210S1031BR-1", an entirely different, prefixed SKU). Trusting a
      // folder wholesale is only safe when its own name IS the candidate
      // (covers real folders with descriptively-named photos inside, e.g.
      // ".../210A458B-PU/OakvillePark ... Ottoman (1).jpg"); otherwise only
      // keep files from inside it that independently pass the same
      // relevance check a direct file match would — this also correctly
      // narrows a shared "base model" grouping folder (multiple colors
      // flattened together) down to just the one variant asked for.
      const exactFolder = meta.name.toLowerCase() === supplierSku.toLowerCase();
      if (exactFolder) matched = true;
      const inside = await listFolder(accessToken, meta.path_lower);
      for (const f of inside) {
        if (!exactFolder && !filenameMatchesSku(f.name, supplierSku) && !parentFolderMatchesSku(f.path_lower, supplierSku)) continue;
        matched = true;
        if (seenPaths.has(f.path_lower)) continue;
        seenPaths.add(f.path_lower);
        files.push(f);
      }
    }
  }

  return { files, matched };
}

function sortedImages(files: DbxFile[]): DbxFile[] {
  const images = files.filter((f) => IMAGE_EXT.has(extOf(f.name)));
  images.sort((a, b) => {
    const [an, ab] = sequenceKey(a.name);
    const [bn, bb] = sequenceKey(b.name);
    return an !== bn ? an - bn : ab.localeCompare(bb);
  });
  return images;
}

// Try the bare model_number first, then each known prefix prepended, and
// keep whichever candidate is confirmed to actually exist in Dropbox —
// that candidate IS the Supplier SKU, whether or not it happens to have
// any matching files (a real SKU with zero images is still a resolved SKU,
// not a failed guess). Marketplaces with no known prefix scheme (empty
// marketplaceSkuPrefixes() result) just try the bare value.
async function collectByModelNumber(
  accessToken: string,
  root: string,
  modelNumber: string,
  prefixes: string[],
): Promise<{ supplierSku: string; files: DbxFile[] } | null> {
  const candidates = [modelNumber, ...prefixes.map((p) => p + modelNumber)];
  for (const candidate of candidates) {
    const { files, matched } = await collectMatchedFiles(accessToken, root, candidate);
    if (matched) return { supplierSku: candidate, files };
  }
  return null;
}

// format: "raw" (raw file bytes, no Dropbox download-page redirect — what
// Overstock's real upload templates need) or "dl" (forces a
// download — what Amazon/Boscov use instead). Per-marketplace, not a global
// choice — see MarketplaceConfig.linkFormat and the two callers that pass
// "dl" explicitly (Overstock gets it via cfg.linkFormat too).
// A shared link for a file never changes, and the same file often needs one
// several times (Product Image and Variation Image both list it). Reuse the
// answer instead of spending another Dropbox call, which also helps stay
// under Dropbox's rate limit.
const linkCache = new Map<string, Promise<string>>();
function directLinkFor(accessToken: string, path: string, format: "raw" | "dl" = "raw"): Promise<string> {
  const key = `${path}|${format}`;
  let hit = linkCache.get(key);
  if (!hit) {
    hit = fetchDirectLink(accessToken, path, format);
    linkCache.set(key, hit);
    hit.catch(() => linkCache.delete(key));
  }
  return hit;
}

async function fetchDirectLink(accessToken: string, path: string, format: "raw" | "dl"): Promise<string> {
  const existing = await dbxPost(accessToken, "sharing/list_shared_links", { path, direct_only: true });
  let url: string | undefined = existing?.links?.[0]?.url;
  if (!url) {
    try {
      const created = await dbxPost(accessToken, "sharing/create_shared_link_with_settings", { path });
      url = created?.url;
    } catch (e) {
      if (String(e).includes("shared_link_already_exists")) {
        const retry = await dbxPost(accessToken, "sharing/list_shared_links", { path, direct_only: true });
        url = retry?.links?.[0]?.url;
      } else {
        throw e;
      }
    }
  }
  if (!url) throw new Error(`Could not get a shared link for ${path}`);
  const param = `${format}=1`;
  if (url.includes("dl=0")) return url.replace("dl=0", param);
  if (url.includes("dl=1") || url.includes("raw=1")) return url.replace(/(?:dl|raw)=1/, param);
  return url + (url.includes("?") ? `&${param}` : `?${param}`);
}

// ---------- Storage: Supabase dropbox_media_links ----------
// One per request. A re-run of the same SKU keeps its row (so a row doesn't
// move), so "created order" alone doesn't match the pasted order. Every row
// gets last_run (same timestamp for the whole request) and batch_order
// (1-based position in what was pasted); the results table sorts by those two.
type Run = { at: string; n: number };
// The frontend splits a long paste into several requests (one request that
// runs past ~150s gets cut off by Supabase's gateway), so it passes the same
// runAt and a running orderOffset to keep one timestamp and one continuous
// Batch Order across all the chunks.
function newRun(body: { runAt?: unknown; orderOffset?: unknown } = {}): Run {
  const at = typeof body.runAt === "string" && !Number.isNaN(Date.parse(body.runAt)) ? new Date(body.runAt).toISOString() : new Date().toISOString();
  const offset = Number.isInteger(body.orderOffset) && (body.orderOffset as number) > 0 ? (body.orderOffset as number) : 0;
  return { at, n: offset };
}
function stampRun(fields: Record<string, unknown>, run: Run): void {
  fields["Last Run"] = run.at;
  fields["Batch Order"] = ++run.n;
}

// Writes one row and says whether it was new or already there. `fields` is the
// same flat object the old Airtable write took: the key columns, the
// "Last Run"/"Batch Order" stamp, and every media field (null = cleared, which
// simply isn't stored). The row's media is replaced wholesale on a re-run —
// nothing is merged or kept as history, so a re-run with fewer images can't
// leave stale links behind. SKU match is case-insensitive (dml_upsert, sql/98).
async function saveMediaLinks(marketplace: string, supplierSku: string, modelNumber: string | null, fields: Record<string, unknown>): Promise<"created" | "updated"> {
  const marketplaceCode = MARKETPLACE_CODE[marketplace] ?? marketplace;
  const media: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (k === "Supplier SKU" || k === "Internal Model Number" || k === "Last Run" || k === "Batch Order") continue;
    if (typeof v === "string") media[k] = v;
  }
  const r = await fetch(`${SB_URL}/rest/v1/rpc/dml_upsert`, {
    method: "POST",
    headers: {
      apikey: SB_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_marketplace_code: marketplaceCode,
      p_supplier_sku: supplierSku,
      p_internal_model_number: modelNumber,
      p_media: media,
      p_last_run: fields["Last Run"] ?? null,
      p_batch_order: fields["Batch Order"] ?? null,
    }),
  });
  if (!r.ok) throw new Error(`Saving ${supplierSku} failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) === "created" ? "created" : "updated";
}

// Overstock families are found automatically: SKUs with the same style number
// and the same set marker, differing only in the color code, are one family
// ("194S9745TP#3" + "194S9745BE#3"; "194S4208BLK-1" + "194S4208BUE-1"). The
// marker is "-<n>" or "#<n>" plus whatever follows ("-1PWH", "#3PW", "#23LRC"),
// so -1 / -2 / -3 / #2 / #3 and the PW variants are all different families.
// A SKU that doesn't fit the pattern is a family of its own. Works the same on
// model numbers ("9745TP#3"). A blank line in the pasted list still forces a
// split: each pasted block is only ever split further, never merged.
function overstockFamilyKey(sku: string): string {
  const up = sku.trim().toUpperCase()
  // color code before the set marker: 194S9516BLK-1PWH, 194S9745TP#3
  let m: RegExpMatchArray | null = up.match(/^([A-Z0-9]*?\d)([A-Z]{1,6})([-#]\d+[A-Z0-9]*)$/)
  if (m) return m[1] + m[3]
  // no color code before the marker: the SKU without a color (194S8429#2,
  // 193D6022-36), or the color comes after it (193D6029-24BK)
  m = up.match(/^([A-Z0-9]*?\d)([-#]\d+)([A-Z]{1,4})?$/)
  if (m) return m[1] + m[2]
  // no marker, ends in S: 193D6022S / 193D6022WHS
  m = up.match(/^([A-Z0-9]*?\d)([A-Z]{0,6})S$/)
  if (m) return m[1] + 'S'
  return 'single:' + up
}
function autoOverstockFamilies(groups: string[][]): string[][] {
  const out: string[][] = [];
  for (const g of groups) {
    const byKey = new Map<string, string[]>();
    for (const v of g) {
      const k = overstockFamilyKey(v);
      const list = byKey.get(k) ?? [];
      list.push(v);
      byKey.set(k, list);
    }
    out.push(...byKey.values());
  }
  return out;
}

// ---------- Request handling ----------
type Item = { input: string; modelNumber: string | null; supplierSku: string | null };
type Result = {
  input: string;
  supplierSku: string | null;
  modelNumber: string | null;
  imageCount: number;
  action: "created" | "updated" | null;
  error: string | null;
  note?: string; // not an error: something worth a human look
  files?: { product: string[]; variation: string[]; pdf: string | null }; // Overstock: the real Dropbox file names written
};

// One family (a group of Item, already resolved against product_info_master
// by the same logic every other marketplace uses) -> one Airtable ROW PER
// MEMBER in the "Overstock (Product+Variation Pic)" table — matching the
// golden real-template export the user gave: it's a normal parent/child
// variation submission, one row per SKU, not one merged row per family.
// Only the family's first ("anchor") member gets a Product Image list and
// the assembly PDF; every member gets its own full Variation Image gallery
// and its own row. A single-item "family" (one member) is the degenerate
// case: that one member is its own anchor.
async function processOverstockFamily(accessToken: string, groupItems: Item[], prefixes: string[], run: Run): Promise<Result[]> {
  const members: { input: string; supplierSku: string; modelNumber: string | null; media: OverstockMedia }[] = [];
  const unresolved: Item[] = [];
  const lookupErrors = new Map<string, string>();
  for (const item of groupItems) {
    try {
      let supplierSku = item.supplierSku;
      let files: DbxFile[];
      if (supplierSku) {
        files = (await collectMatchedFiles(accessToken, OVERSTOCK_ROOT, supplierSku)).files;
      } else if (item.modelNumber) {
        const guessed = await collectByModelNumber(accessToken, OVERSTOCK_ROOT, item.modelNumber, prefixes);
        if (!guessed) {
          const viaIdentifiers = await resolveSupplierSkusViaIdentifiers([item.modelNumber], "Overstock");
          supplierSku = viaIdentifiers.get(item.modelNumber) ?? null;
          files = supplierSku ? (await collectMatchedFiles(accessToken, OVERSTOCK_ROOT, supplierSku)).files : [];
        } else {
          supplierSku = guessed.supplierSku;
          files = guessed.files;
        }
      } else {
        files = [];
      }
      if (!supplierSku) {
        unresolved.push(item);
        continue;
      }
      members.push({ input: item.input, supplierSku, modelNumber: item.modelNumber, media: await buildOverstockMedia(accessToken, supplierSku, files) });
    } catch (e) {
      // Dropbox/DB error for this one member — the rest of the family still gets written.
      // Keep the reason: "could not find" would be wrong for e.g. a rate limit.
      lookupErrors.set(item.input, (e as Error).message ?? String(e));
      unresolved.push(item);
    }
  }

  const results: Result[] = unresolved.map((item) => ({
    input: item.input,
    supplierSku: null,
    modelNumber: item.modelNumber,
    imageCount: 0,
    action: null,
    error: lookupErrors.get(item.input) ?? "Could not find a Supplier SKU for this item.",
  }));
  if (!members.length) return results;

  const isMultiVariant = members.length > 1;
  const anchor = members[0];

  // Product Image. Which layout depends on OVERSTOCK_RULES (see there).
  //   "sample" (the two correct template files):
  //     - one item: its whole gallery.
  //     - color variants, masters (#2/#3): the anchor's whole gallery with the
  //       other members' main shots inserted right after the anchor's own.
  //     - color variants, single pieces: just each member's main shot.
  //   "folders" (the four live-listing screenshots):
  //     - color variants: each member's room scene (its Main if it has none)
  //       + the line drawing(s).
  //     - one item: room scene, line drawing(s), then its gallery (a master
  //       leaves out its own full-set front shot, which is its Variation Image).
  const anchorIsMaster = anchor.supplierSku.includes("#");
  const mainsOf = (ms: typeof members) => ms.flatMap((m) => (m.media.main ? [m.media.main] : []));
  let anchorProductImages: DbxFile[];
  if (OVERSTOCK_RULES === "folders") {
    // Line drawings: all of the first member that has any (a master can have 2-3).
    const lineDrawings = members.find((m) => m.media.lineDrawings.length)?.media.lineDrawings ?? [];
    anchorProductImages = isMultiVariant
      ? [...members.flatMap((m) => { const f = m.media.background ?? m.media.main; return f ? [f] : []; }), ...lineDrawings]
      : (() => {
        // First image: the room scene, or the Main when there is none. A master
        // with a room scene leaves its own Main out (that's its Variation Image).
        const first = anchor.media.background ?? anchor.media.main;
        const skip = anchor.media.background && anchorIsMaster ? anchor.media.main : first;
        return [
          ...(first ? [first] : []),
          ...anchor.media.lineDrawings,
          ...anchor.media.gallery.filter((f) => !(skip && f.path_lower === skip.path_lower) && !(first && f.path_lower === first.path_lower)),
        ];
      })();
  } else if (!isMultiVariant) {
    anchorProductImages = anchor.media.gallery;
  } else if (anchorIsMaster) {
    const first = anchor.media.main;
    const others = mainsOf(members.filter((m) => m !== anchor));
    anchorProductImages = first
      ? [first, ...others, ...anchor.media.gallery.filter((f) => f.path_lower !== first.path_lower)]
      : [...others, ...anchor.media.gallery];
  } else {
    anchorProductImages = mainsOf(members);
  }

  // Assembly PDF: try each member in family order, first one Dropbox
  // actually has an AI_<sku>.pdf for (in practice only the anchor ever
  // does, but this doesn't assume that).
  let pdf: DbxFile | null = null;
  for (const m of members) {
    pdf = await findOverstockAssemblyPdf(accessToken, m.supplierSku);
    if (pdf) break;
  }
  const pdfUrl = pdf ? await directLinkFor(accessToken, pdf.path_lower, "raw") : null;

  // A single dining chair without color variants has no Variation Image in
  // the real templates (the other single pieces carry their Main there).
  const noVariationImage = !isMultiVariant && !anchorIsMaster && (await itemTypeOf(anchor.modelNumber)) === "Dining Room Chairs";

  for (const member of members) {
    try {
      const isAnchor = member === anchor;
      const productImages = isAnchor ? anchorProductImages.slice(0, 20) : [];
      // Color variants: every member (anchor included) gets its own gallery
      // as its Variation Image. No variants (a one-member "family"): just
      // its main shot — the whole gallery already went into Product Image —
      // except that, under the "sample" rules, a master's Variation Image is
      // its whole gallery too.
      const wholeGallery = isMultiVariant || (OVERSTOCK_RULES === "sample" && member.supplierSku.includes("#"));
      const variationImages = noVariationImage ? [] : (wholeGallery ? member.media.gallery : member.media.main ? [member.media.main] : []).slice(0, 20);

      const [productUrls, variationUrls] = await Promise.all([
        mapLimit(productImages, 5, (f) => directLinkFor(accessToken, f.path_lower, "raw")),
        mapLimit(variationImages, 5, (f) => directLinkFor(accessToken, f.path_lower, "raw")),
      ]);

      const fields: Record<string, unknown> = {
        "Supplier SKU": member.supplierSku,
        "Internal Model Number": member.modelNumber,
        "Product PDF 1": isAnchor ? pdfUrl : null,
        "PDF 1 Type": isAnchor && pdfUrl ? "Installation/Assembly Instructions" : null,
      };
      for (let i = 0; i < 20; i++) {
        fields[`Product Image ${i + 1}`] = productUrls[i] ?? null;
        fields[`Variation Image ${i + 1}`] = variationUrls[i] ?? null;
      }

      stampRun(fields, run);
      const action = await saveMediaLinks("Overstock", member.supplierSku, member.modelNumber, fields);

      results.push({
        input: member.input,
        supplierSku: member.supplierSku,
        modelNumber: member.modelNumber,
        imageCount: productUrls.length + variationUrls.length + (isAnchor && pdfUrl ? 1 : 0),
        action,
        error: null,
        note: member.media.fromNames ? "Master gallery built by file name (no master folder) / 按文件名拼的图册，请人工看一眼" : undefined,
        files: { product: productImages.map((f) => f.name), variation: variationImages.map((f) => f.name), pdf: isAnchor && pdf ? pdf.name : null },
      });
    } catch (e) {
      results.push({
        input: member.input,
        supplierSku: member.supplierSku,
        modelNumber: member.modelNumber,
        imageCount: 0,
        action: null,
        error: (e as Error).message ?? String(e),
      });
    }
  }

  return results;
}

// UPC in, one Airtable row out. No Supplier SKU/model_number crosswalk —
// the UPC itself IS the Supplier SKU (matches how real Amazon Vendor
// Central listings work) and the Dropbox filename match. modelNumber is a
// best-effort reverse lookup purely for the "Internal Model Number" column.
async function processAmazonByUpc(accessToken: string, upc: string, modelNumber: string | null, run: Run): Promise<Result> {
  try {
    const pdf = await findAmazonAssemblyPdf(accessToken, upc);
    const pdfUrl = pdf ? await directLinkFor(accessToken, pdf.path_lower, "dl") : null;

    const fields: Record<string, unknown> = {
      "Supplier SKU": upc,
      "Internal Model Number": modelNumber,
      "Assembly Instructions": pdfUrl,
    };

    stampRun(fields, run);
    const action = await saveMediaLinks("Amazon", upc, modelNumber, fields);

    return {
      input: upc,
      supplierSku: upc,
      modelNumber,
      imageCount: pdfUrl ? 1 : 0,
      action,
      error: null,
    };
  } catch (e) {
    return {
      input: upc,
      supplierSku: upc,
      modelNumber,
      imageCount: 0,
      action: null,
      error: (e as Error).message ?? String(e),
    };
  }
}

// Column order of a marketplace's results table = the order its upload
// template wants the links in, so "Copy" pastes straight into it.
function mediaColumns(marketplace: string): string[] {
  if (marketplace === "Overstock") {
    return [
      ...Array.from({ length: 20 }, (_, i) => `Product Image ${i + 1}`),
      ...Array.from({ length: 20 }, (_, i) => `Variation Image ${i + 1}`),
      "Product PDF 1", "PDF 1 Type",
    ];
  }
  if (marketplace === "Amazon") return ["Assembly Instructions"];
  return MARKETPLACE[marketplace]?.imageFields ?? [];
}

// The results table: what's stored for one marketplace. "latest" = every row
// of the most recent export run (in pasted order); "all" = everything, newest
// run first, optionally narrowed by a SKU/model-number search.
async function listMediaLinks(body: Record<string, unknown>): Promise<Response> {
  const marketplace = String(body.marketplace ?? "").trim();
  if (marketplace !== "Overstock" && marketplace !== "Amazon" && !MARKETPLACE[marketplace]) {
    throw httpError(400, `Unknown marketplace "${marketplace}".`);
  }
  const code = MARKETPLACE_CODE[marketplace] ?? marketplace;
  const scope = body.scope === "all" ? "all" : "latest";
  const limit = Math.min(Math.max(Number.isInteger(body.limit) ? (body.limit as number) : 500, 1), 2000);
  const q = String(body.q ?? "").trim();

  const headers = { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` };
  const base = `${SB_URL}/rest/v1/dropbox_media_links?marketplace_code=eq.${encodeURIComponent(code)}`;
  const get = async (qs: string) => {
    const r = await fetch(`${base}${qs}`, { headers });
    if (!r.ok) throw new Error(`Reading saved links failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
    return await r.json();
  };

  let filter = "";
  let order = "&order=last_run.desc.nullslast,batch_order.asc.nullslast,supplier_sku.asc";
  let lastRun: string | null = null;
  if (scope === "latest") {
    const top = await get("&select=last_run&last_run=not.is.null&order=last_run.desc&limit=1");
    lastRun = top[0]?.last_run ?? null;
    if (!lastRun) return json({ marketplace, scope, columns: mediaColumns(marketplace), rows: [], lastRun: null });
    filter = `&last_run=eq.${encodeURIComponent(lastRun)}`;
    order = "&order=batch_order.asc.nullslast,supplier_sku.asc";
  }
  if (q) {
    // PostgREST's own wildcard is *, and , ( ) . break its filter syntax.
    const safe = q.replace(/[*,()\\]/g, " ").replace(/"/g, "");
    const pat = `*${safe}*`;
    filter += `&or=(supplier_sku.ilike.${encodeURIComponent(`"${pat}"`)},internal_model_number.ilike.${encodeURIComponent(`"${pat}"`)})`;
  }
  const rows = await get(
    `&select=supplier_sku,internal_model_number,media,last_run,batch_order,created_at,updated_at${filter}${order}&limit=${limit}`,
  );
  return json({ marketplace, scope, columns: mediaColumns(marketplace), rows, lastRun });
}

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    await requireSignedIn(req);

    const body = await req.json().catch(() => ({}));
    if (body.action === "list") return await listMediaLinks(body);
    const marketplace = String(body.marketplace ?? "").trim();
    const searchBy = body.searchBy === "modelNumber" ? "modelNumber" : "supplierSku";

    // Groups preserve family boundaries (blank-line-separated batches in the
    // frontend's textarea) — every marketplace except Overstock flattens
    // them straight back into one item per value, same as before groups
    // existed; Overstock treats each group as one family (see
    // processOverstockFamily()). `values` (a flat list, no grouping) is
    // still accepted for any older caller.
    let groups: string[][];
    if (Array.isArray(body.groups)) {
      groups = body.groups
        .map((g: unknown) => (Array.isArray(g) ? g.map((v) => String(v ?? "").trim()).filter(Boolean) : []))
        .filter((g: string[]) => g.length > 0);
    } else if (Array.isArray(body.values)) {
      groups = body.values.map((v: unknown) => [String(v ?? "").trim()]).filter((g: string[]) => g[0]);
    } else {
      groups = [];
    }
    const values = [...new Set(groups.flat())];

    const isOverstock = marketplace === "Overstock";
    if (isOverstock) groups = autoOverstockFamilies(groups);
    const isAmazon = marketplace === "Amazon";
    const cfg = MARKETPLACE[marketplace];
    if (!isOverstock && !isAmazon && !cfg) throw httpError(400, `Unknown marketplace "${marketplace}". Expected one of: Overstock, Amazon, ${Object.keys(MARKETPLACE).join(", ")}`);
    if (!values.length) throw httpError(400, "values is required (at least one UPC, Supplier SKU, or model number).");

    // Amazon is UPC-only now (see processAmazonByUpc()) — no Supplier
    // SKU/model_number crosswalk, no searchBy branching, doesn't touch any
    // of the resolution logic below at all.
    if (isAmazon) {
      const accessToken = await dbxAccessToken();
      const modelNumbers = await lookupModelNumbersByUpcs(values);
      const results: Result[] = [];
      const run = newRun(body);
      for (const upc of values) results.push(await processAmazonByUpc(accessToken, upc, modelNumbers.get(upc) ?? null, run));
      return json({ marketplace, searchBy: "upc", results });
    }

    const prefixes = await marketplaceSkuPrefixes(marketplace);
    const accessToken = await dbxAccessToken();
    const results: Result[] = [];
    let items: Item[];

    if (searchBy === "modelNumber") {
      // Supplier SKU is unknown up front for OVSTK/WMDV — resolved by trying
      // prefix guesses against Dropbox directly below, per item. Marketplaces
      // with no known prefix scheme (Boscov) fall back to the
      // product_identifiers crosswalk, or trivially resolve via the "bare
      // value" guess in collectByModelNumber when Supplier SKU equals
      // model_number verbatim.
      items = values.map((v) => ({ input: v, modelNumber: v, supplierSku: null }));
    } else {
      // Reverse: strip each known prefix off the given Supplier SKU and see
      // which stripped candidate is a real model_number. Always tries the
      // bare value itself too (candidates includes `v`/`upper` even when
      // prefixes is empty) — covers marketplaces with no prefix scheme where
      // Supplier SKU equals model_number verbatim, e.g. Boscov's Dropbox
      // folders ("B2024WH-16S5" is literally product_info_master's
      // model_number, confirmed against 40+ real folders). Whatever's left
      // unresolved falls back to the product_identifiers crosswalk, which is
      // what marketplaces with unrelated SKU/model_number strings need.
      const byPrefixLenDesc = [...prefixes].sort((a, b) => b.length - a.length);
      const candidatesByValue = new Map<string, string[]>();
      const allCandidates: string[] = [];
      for (const v of values) {
        // Real prefixes and model_numbers are consistently uppercase in
        // practice, but nothing stops someone pasting "194s1031br-1" —
        // check case-insensitively and also try the uppercased form
        // itself, since that's what a real model_number lookup expects.
        const upper = v.toUpperCase();
        const cands = [v, upper];
        for (const p of byPrefixLenDesc) {
          if (upper.startsWith(p)) cands.push(upper.slice(p.length));
        }
        candidatesByValue.set(v, cands);
        allCandidates.push(...cands);
      }
      const realModelNumbers = await checkModelNumbers(allCandidates);
      const unresolved = values.filter((v) => !candidatesByValue.get(v)!.some((c) => realModelNumbers.has(c)));
      const viaIdentifiers = unresolved.length ? await resolveModelNumbersViaIdentifiers(unresolved, marketplace) : new Map<string, string | null>();
      items = values.map((v) => {
        const match = candidatesByValue.get(v)!.find((c) => realModelNumbers.has(c)) ?? viaIdentifiers.get(v) ?? null;
        return { input: v, modelNumber: match, supplierSku: v };
      });
    }

    if (isOverstock) {
      const run = newRun(body);
      const itemByValue = new Map(items.map((it) => [it.input, it]));
      for (const group of groups) {
        const groupItems = group.map((v) => itemByValue.get(v)).filter((it): it is Item => !!it);
        results.push(...(await processOverstockFamily(accessToken, groupItems, prefixes, run)));
      }
      return json({ marketplace, searchBy, results });
    }

    const run = newRun(body);
    for (const item of items) {
      try {
        let files: DbxFile[];
        if (item.supplierSku) {
          files = (await collectMatchedFiles(accessToken, cfg!.dropboxRoot, item.supplierSku)).files;
        } else if (item.modelNumber) {
          const guessed = await collectByModelNumber(accessToken, cfg!.dropboxRoot, item.modelNumber, prefixes);
          if (!guessed) {
            // No prefix guess matched anything in Dropbox — last resort for
            // marketplaces that also carry a product_identifiers crosswalk.
            const viaIdentifiers = await resolveSupplierSkusViaIdentifiers([item.modelNumber], marketplace);
            item.supplierSku = viaIdentifiers.get(item.modelNumber) ?? null;
            files = item.supplierSku ? (await collectMatchedFiles(accessToken, cfg!.dropboxRoot, item.supplierSku)).files : [];
          } else {
            item.supplierSku = guessed.supplierSku;
            files = guessed.files;
          }
        } else {
          files = [];
        }

        if (!item.supplierSku) {
          results.push({
            input: item.input,
            supplierSku: null,
            modelNumber: item.modelNumber,
            imageCount: 0,
            action: null,
            error: "Could not find a Supplier SKU for this model number (tried known prefixes and the crosswalk table).",
          });
          continue;
        }

        // allFieldNames is every field this marketplace could ever write,
        // nulled out up front so a re-run with fewer/different files clears
        // stale links instead of leaving them behind.
        const slots: { field: string; file: DbxFile }[] = [];
        const allFieldNames = cfg!.imageFields;
        const images = sortedImages(files).slice(0, cfg!.imageFields.length);
        images.forEach((file, i) => slots.push({ field: cfg!.imageFields[i], file }));

        const urls = await mapLimit(slots, 5, (s) => directLinkFor(accessToken, s.file.path_lower, cfg!.linkFormat));

        const fields: Record<string, unknown> = {
          "Supplier SKU": item.supplierSku,
          "Internal Model Number": item.modelNumber,
        };
        for (const name of allFieldNames) fields[name] = null;
        slots.forEach((s, i) => {
          fields[s.field] = urls[i];
        });

        stampRun(fields, run);
        const action = await saveMediaLinks(marketplace, item.supplierSku, item.modelNumber, fields);

        results.push({
          input: item.input,
          supplierSku: item.supplierSku,
          modelNumber: item.modelNumber,
          imageCount: urls.length,
          action,
          error: null,
        });
      } catch (e) {
        results.push({
          input: item.input,
          supplierSku: item.supplierSku,
          modelNumber: item.modelNumber,
          imageCount: 0,
          action: null,
          error: (e as Error).message ?? String(e),
        });
      }
    }

    return json({ marketplace, searchBy, results });
  } catch (e) {
    const status = (e as any)?.status ?? 500;
    return json({ error: (e as Error).message ?? String(e) }, status);
  }
}

Deno.serve((req: Request) => budget.run({ deadline: Date.now() + REQUEST_BUDGET_MS }, () => handle(req)));
