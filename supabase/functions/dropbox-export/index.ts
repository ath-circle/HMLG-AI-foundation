// =============================================================
// dropbox-export · Photo-link export tool
//
// For a batch of items (Supplier SKUs, or internal model_numbers), finds
// each item's photos under the matching Dropbox marketplace root, orders
// them by their trailing _N sequence, and writes the ordered links straight
// into the "Dropbox Image URL" Airtable base — one table per marketplace,
// one row per Supplier SKU, into that marketplace's own real image-field
// names (Overstock's Product/Variation Image 1-20, Amazon's Main/Other/
// Swatch Image URL, Walmart's Main/Additional/Swatch Image URL — see
// IMAGE_FIELDS below). Video/PDF/Assembly-instruction fields exist on
// Amazon/Walmart's tables too (mirroring those templates) but are never
// written by this tool — Dropbox only ever holds photos here, so those
// stay for humans to fill by hand.
//
// Two ways to identify an item, and both Supplier SKU and Internal Model
// Number are always written to the row regardless of which one was
// searched by:
//   - supplierSku:   the platform's own style number. Dropbox folders and
//                     filenames are keyed by this directly (e.g.
//                     "194S1031BR-1") — searched as-is.
//   - modelNumber:   our internal product_info_master.model_number.
//
// The Supplier SKU <-> model_number crosswalk for Overstock/Walmart is NOT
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
// Amazon and Boscov need neither: both marketplaces' Dropbox folders/files
// are bare model_numbers already (no prefix at all), and neither has
// marketplace_categories.sku_prefix rows. Boscov's root sits directly under
// Dropbox's own root ("/Boscov Image"), not under /Ying like the others.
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
// /auth/v1/user with the caller's own JWT. Dropbox and Airtable
// credentials are this function's own secrets and never reach the browser.
//
// Env: DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_REFRESH_TOKEN,
//      AIRTABLE_API_KEY, SB_URL (or SUPABASE_URL),
//      SB_ANON_KEY (or SUPABASE_ANON_KEY),
//      SB_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_ROLE_KEY)
// =============================================================

import { MARKETPLACE_CODE } from "../_shared/marketplaces.ts";

const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SB_ANON_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SERVICE_ROLE_KEY = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DBX_APP_KEY = Deno.env.get("DROPBOX_APP_KEY")!;
const DBX_APP_SECRET = Deno.env.get("DROPBOX_APP_SECRET")!;
const DBX_REFRESH_TOKEN = Deno.env.get("DROPBOX_REFRESH_TOKEN")!;
const AIRTABLE_API_KEY = Deno.env.get("AIRTABLE_API_KEY")!;

// "Dropbox Image URL" Airtable base — dedicated to this tool, distinct
// from AIRTABLE_BASE_ID (the listing base other functions write to).
const AIRTABLE_BASE_ID = "appS1dCwmmvBgqDWc";

// Ordered list of Airtable field names to drop found images into, one
// marketplace's own real template fields at a time — first image fills the
// first field, and so on; unused trailing fields are cleared to null so a
// re-run with fewer images doesn't leave stale links behind.
const OVERSTOCK_IMAGE_FIELDS = [
  ...Array.from({ length: 20 }, (_, i) => `Product Image ${i + 1}`),
  ...Array.from({ length: 20 }, (_, i) => `Variation Image ${i + 1}`),
];
// Real Dropbox folders regularly hold far more photos than either
// marketplace's own template defines named slots for (one Walmart SKU
// folder had 13 real photos against a 6-slot template) — expanded past the
// literal template field count so a large photo set doesn't get silently
// truncated. Overflow beyond a marketplace's own named fields lands in
// numbered slots that don't exist in the platform's real template, but
// having the link somewhere beats dropping it.
const AMAZON_IMAGE_FIELDS = [
  "Main Image URL",
  ...Array.from({ length: 20 }, (_, i) => `Other Image URL ${i + 1}`),
  "Swatch Image URL",
];
const WALMART_IMAGE_FIELDS = [
  "Main Image URL",
  ...Array.from({ length: 20 }, (_, i) => `Additional Image URL ${i + 1}`),
  "Swatch Image URL",
];
// No real Boscov posting template on hand to mirror field names from (unlike
// the other three, which come from actual downloaded .xlsx/.xlsm templates)
// — user picked plain numbered fields for now.
const BOSCOV_IMAGE_FIELDS = Array.from({ length: 20 }, (_, i) => `Image ${i + 1}`);

const MARKETPLACE: Record<string, { dropboxRoot: string; airtableTableId: string; imageFields: string[] }> = {
  Amazon: { dropboxRoot: "/Ying/Amazon", airtableTableId: "tbluWDUSzV24jiyZQ", imageFields: AMAZON_IMAGE_FIELDS },
  Overstock: { dropboxRoot: "/Ying/Overstock", airtableTableId: "tblVBvFqbPKWdZ8Or", imageFields: OVERSTOCK_IMAGE_FIELDS },
  Walmart: { dropboxRoot: "/Ying/Walmart", airtableTableId: "tblKmar3Ry08tXZMW", imageFields: WALMART_IMAGE_FIELDS },
  // Boscov's Dropbox root sits at the top level (not under /Ying like the
  // others), and pointed at "Pic_New Item Setup_202607" itself rather than
  // its parent would miss any future dated batch folder Boscov adds later —
  // rooted one level up so search_v2 covers every batch automatically.
  Boscov: { dropboxRoot: "/Boscov Image", airtableTableId: "tblge2JAD2VObZ3aF", imageFields: BOSCOV_IMAGE_FIELDS },
};

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "webp", "gif", "tif", "tiff", "bmp"]);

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

async function requireUser(authHeader: string | null): Promise<void> {
  if (!authHeader) throw httpError(401, "Sign in first.");
  const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON, Authorization: authHeader } });
  if (!r.ok) throw httpError(401, "Sign in first.");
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

async function dbxPost(accessToken: string, api: string, body: unknown): Promise<any> {
  const r = await fetch(`https://api.dropboxapi.com/2/${api}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Dropbox ${api} ${r.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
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
async function collectImageFiles(accessToken: string, root: string, supplierSku: string): Promise<{ images: DbxFile[]; matched: boolean }> {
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

  const images = files.filter((f) => IMAGE_EXT.has(extOf(f.name)));
  images.sort((a, b) => {
    const [an, ab] = sequenceKey(a.name);
    const [bn, bb] = sequenceKey(b.name);
    return an !== bn ? an - bn : ab.localeCompare(bb);
  });
  return { images, matched };
}

// Try the bare model_number first, then each known prefix prepended, and
// keep whichever candidate is confirmed to actually exist in Dropbox —
// that candidate IS the Supplier SKU, whether or not it happens to have
// any photos (a real SKU with zero images is still a resolved SKU, not a
// failed guess). Marketplaces with no known prefix scheme (empty
// marketplaceSkuPrefixes() result) just try the bare value.
async function collectByModelNumber(
  accessToken: string,
  root: string,
  modelNumber: string,
  prefixes: string[],
): Promise<{ supplierSku: string; images: DbxFile[] } | null> {
  const candidates = [modelNumber, ...prefixes.map((p) => p + modelNumber)];
  for (const candidate of candidates) {
    const { images, matched } = await collectImageFiles(accessToken, root, candidate);
    if (matched) return { supplierSku: candidate, images };
  }
  return null;
}

async function directLinkFor(accessToken: string, path: string): Promise<string> {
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
  return url.includes("dl=0") ? url.replace("dl=0", "dl=1") : url + (url.includes("?") ? "&dl=1" : "?dl=1");
}

// ---------- Airtable ----------
function escapeAirtableFormulaValue(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function airtableFindBySupplierSku(tableId: string, supplierSku: string): Promise<string | null> {
  // Case-insensitive on purpose: Airtable's "=" is case-sensitive, so a
  // Supplier SKU typed with different casing on a later run (e.g.
  // "194s1031br-1" vs "194S1031BR-1") would otherwise silently create a
  // second row instead of updating the existing one.
  const formula = `LOWER({Supplier SKU}) = LOWER('${escapeAirtableFormulaValue(supplierSku)}')`;
  const url = `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${tableId}?filterByFormula=${encodeURIComponent(formula)}&maxRecords=1`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${AIRTABLE_API_KEY}` } });
  if (!r.ok) throw new Error(`Airtable find ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return data.records?.[0]?.id ?? null;
}

async function airtableUpsert(tableId: string, recordId: string | null, fields: Record<string, unknown>): Promise<{ id: string; action: "created" | "updated" }> {
  const url = recordId
    ? `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${tableId}/${recordId}`
    : `https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${tableId}`;
  const r = await fetch(url, {
    method: recordId ? "PATCH" : "POST",
    headers: { Authorization: `Bearer ${AIRTABLE_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
  });
  if (!r.ok) throw new Error(`Airtable ${recordId ? "update" : "create"} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const data = await r.json();
  return { id: data.id, action: recordId ? "updated" : "created" };
}

// ---------- Request handling ----------
type Item = { input: string; modelNumber: string | null; supplierSku: string | null; images?: DbxFile[] };
type Result = {
  input: string;
  supplierSku: string | null;
  modelNumber: string | null;
  imageCount: number;
  airtableRecordId: string | null;
  airtableAction: "created" | "updated" | null;
  error: string | null;
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  try {
    await requireUser(req.headers.get("authorization"));

    const body = await req.json().catch(() => ({}));
    const marketplace = String(body.marketplace ?? "").trim();
    const searchBy = body.searchBy === "modelNumber" ? "modelNumber" : "supplierSku";
    const rawValues: string[] = Array.isArray(body.values) ? body.values : [];
    const values = [...new Set(rawValues.map((v) => String(v ?? "").trim()).filter(Boolean))];

    const cfg = MARKETPLACE[marketplace];
    if (!cfg) throw httpError(400, `Unknown marketplace "${marketplace}". Expected one of: ${Object.keys(MARKETPLACE).join(", ")}`);
    if (!values.length) throw httpError(400, "values is required (at least one Supplier SKU or model number).");

    const prefixes = await marketplaceSkuPrefixes(marketplace);
    const accessToken = await dbxAccessToken();
    const results: Result[] = [];
    let items: Item[];

    if (searchBy === "modelNumber") {
      // Supplier SKU is unknown up front for OVSTK/WMDV — resolved by trying
      // prefix guesses against Dropbox directly below, per item. Marketplaces
      // with no known prefix scheme fall back to the product_identifiers
      // crosswalk (works for Amazon trivially since prefixes is empty and
      // the "bare value" guess in collectByModelNumber already covers it,
      // and likewise for any marketplace with no sku_prefix rows at all).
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
      // what marketplaces with unrelated SKU/model_number strings need (e.g.
      // Amazon's real Dropbox files are ASIN-named, not model_number-named).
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

    for (const item of items) {
      try {
        let images: DbxFile[];
        if (item.supplierSku) {
          images = (await collectImageFiles(accessToken, cfg.dropboxRoot, item.supplierSku)).images;
        } else if (item.modelNumber) {
          const guessed = await collectByModelNumber(accessToken, cfg.dropboxRoot, item.modelNumber, prefixes);
          if (!guessed) {
            // No prefix guess matched anything in Dropbox — last resort for
            // marketplaces that also carry a product_identifiers crosswalk.
            const viaIdentifiers = await resolveSupplierSkusViaIdentifiers([item.modelNumber], marketplace);
            item.supplierSku = viaIdentifiers.get(item.modelNumber) ?? null;
            images = item.supplierSku ? (await collectImageFiles(accessToken, cfg.dropboxRoot, item.supplierSku)).images : [];
          } else {
            item.supplierSku = guessed.supplierSku;
            images = guessed.images;
          }
        } else {
          images = [];
        }
        images = images.slice(0, cfg.imageFields.length);

        if (!item.supplierSku) {
          results.push({
            input: item.input,
            supplierSku: null,
            modelNumber: item.modelNumber,
            imageCount: 0,
            airtableRecordId: null,
            airtableAction: null,
            error: "Could not find a Supplier SKU for this model number (tried known prefixes and the crosswalk table).",
          });
          continue;
        }

        const urls = await Promise.all(images.map((f) => directLinkFor(accessToken, f.path_lower)));

        const fields: Record<string, unknown> = {
          "Supplier SKU": item.supplierSku,
          "Internal Model Number": item.modelNumber,
        };
        cfg.imageFields.forEach((fieldName, i) => {
          fields[fieldName] = urls[i] ?? null;
        });

        const existingId = await airtableFindBySupplierSku(cfg.airtableTableId, item.supplierSku);
        const { id, action } = await airtableUpsert(cfg.airtableTableId, existingId, fields);

        results.push({
          input: item.input,
          supplierSku: item.supplierSku,
          modelNumber: item.modelNumber,
          imageCount: urls.length,
          airtableRecordId: id,
          airtableAction: action,
          error: null,
        });
      } catch (e) {
        results.push({
          input: item.input,
          supplierSku: item.supplierSku,
          modelNumber: item.modelNumber,
          imageCount: 0,
          airtableRecordId: null,
          airtableAction: null,
          error: (e as Error).message ?? String(e),
        });
      }
    }

    return json({ marketplace, searchBy, results });
  } catch (e) {
    const status = (e as any)?.status ?? 500;
    return json({ error: (e as Error).message ?? String(e) }, status);
  }
});
