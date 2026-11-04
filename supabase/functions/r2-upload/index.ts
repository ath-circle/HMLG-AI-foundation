// =============================================================
// r2-upload · folder upload of product photos straight to Cloudflare R2
//
// The browser never sends file bytes through this function. Flow:
//   1. "check": the page sends the relative path + size of every file in the
//      dropped folder (3-4 levels deep). Each path is validated here — it must
//      be a .jpg / .pdf / .mp4 with a model number in the right place (see
//      "Path rule" below) — and every file that
//      passes gets a presigned PUT URL (1 hour). Failing files come back with
//      a reason and are NOT uploaded.
//   2. The browser PUTs each file to its URL, directly to R2. The object key is
//      the path the user dropped, so the folder structure carries over as-is,
//      and an existing key is simply overwritten.
//   3. "done": the page reports the keys it uploaded. Each is confirmed with a
//      presigned HEAD against R2 (exists, same size) and written to
//      r2_media_files (sql/100), so a bad report can't create a row for a
//      file that isn't there.
//   4. "list": the newest batch and its files (first 200), with public URLs.
//   5. Batches (sql/102): "start" opens a batch for one folder upload (its id is
//      the batch number) and "done" stamps every recorded row with it; "batches"
//      lists the latest ones; "export" returns the links grouped per model
//      number, either for pasted model numbers or for one batch — the page
//      turns that into a CSV.
//
// Path rule: the page picks a marketplace ("walmart", "wholesale" or the temporary
// "walmart-upload", which uses the same rules as walmart) and the first
// folder must be exactly that lowercase name ("walmart/…") — nothing else may
// sit at the bucket's root. Folders in between are anything. Three kinds of
// file are accepted, and the model number comes from a different place for each:
//   - .jpg / .jpeg (image): the folder that DIRECTLY holds it is the model number
//       walmart/9717/9717DBR-1SW/210S9717DBR-1SW_1.jpg -> 9717DBR-1SW
//   - wholesale .jpg: straight under wholesale/, the file name is <model>_<n>.jpg
//       wholesale/8429BE-1_1.jpg -> 8429BE-1 (a leading 210S is still tolerated and dropped)
//   - .pdf (assembly instruction, "ai"): the file name is the model number
//       walmart/ai/5909S.pdf -> 5909S
//   - .mp4 (video): the file name is the model number
//       walmart/videos/5909S.mp4 -> 5909S
//   - .jpg directly inside walmart/videos/ (the video's thumbnail): file name
//       walmart/videos/5909S.jpg -> 5909S
// The name is NOT checked against product_info_master: it is taken as written
// (upper-cased, or the system's own spelling when the model exists there) and
// is what "export by model number" matches on. The one name that is refused is
// the template's example, 0000AA-… .
//
// Access: any active account (reviewer/editor/admin), same as dropbox-export.
// Secrets (Supabase Edge Function secrets): R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET, and optionally R2_PUBLIC_BASE (the bucket's
// public https URL / custom domain, no trailing slash).
// =============================================================

const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SB_ANON_KEY") ?? Deno.env.get("SUPABASE_ANON_KEY")!;
const SB_SERVICE_ROLE_KEY = Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const R2_ACCOUNT_ID = Deno.env.get("R2_ACCOUNT_ID") ?? "";
const R2_ACCESS_KEY_ID = Deno.env.get("R2_ACCESS_KEY_ID") ?? "";
const R2_SECRET_ACCESS_KEY = Deno.env.get("R2_SECRET_ACCESS_KEY") ?? "";
const R2_BUCKET = Deno.env.get("R2_BUCKET") ?? "";
const R2_PUBLIC_BASE = (Deno.env.get("R2_PUBLIC_BASE") ?? "").replace(/\/+$/, "");

// Marketplaces that can be chosen on the page. The first folder of every
// uploaded path must be exactly the marketplace's lowercase id, so nobody
// scatters new folders across the bucket's root.
// resize: photos of this marketplace are handed out through Cloudflare image
// resizing (long side at most that many pixels) instead of as the original file.
// The links only change once the zone has Transformations on and the secret
// R2_IMAGE_RESIZE is "1", so the exports never point at a URL that does not work yet.
// bucket / publicBase: a marketplace that lives in its own bucket with its own public
// URL (default: R2_BUCKET / R2_PUBLIC_BASE). "walmart-upload" is the temporary r2.dev
// copy of walmart; its folder is named walmart-upload so its keys never clash with walmart's.
const MARKETPLACES: Record<string, { root: string; resize?: number; bucket?: string; publicBase?: string }> = {
  walmart: { root: "walmart" },
  wholesale: { root: "wholesale", resize: 1024 },
  "walmart-upload": { root: "walmart-upload", bucket: "walmart-upload", publicBase: "https://pub-35bfb06ba6ce43309ab92e2b7526bbbd.r2.dev" },
};
const bucketOf = (key: string) => MARKETPLACES[key.split("/")[0]]?.bucket ?? R2_BUCKET;
const baseOf = (key: string) => MARKETPLACES[key.split("/")[0]]?.publicBase ?? R2_PUBLIC_BASE;
const RESIZE_ON = Deno.env.get("R2_IMAGE_RESIZE") === "1";
function requireMarketplace(v: unknown): { root: string; resize?: number; bucket?: string; publicBase?: string } {
  const m = MARKETPLACES[String(v ?? "")];
  if (!m) throw httpError(400, `Pick a marketplace: ${Object.keys(MARKETPLACES).join(", ")}.`);
  return m;
}

const MAX_FILES_PER_CALL = 300;
// Per-file size caps by kind: photos are ~10 MB, so these only catch mistakes.
const MAX_BYTES = { image: 50 * 1024 * 1024, thumb: 50 * 1024 * 1024, ai: 100 * 1024 * 1024, video: 2 * 1024 * 1024 * 1024 } as const;
const MAX_LABEL = { image: "50 MB", thumb: "50 MB", ai: "100 MB", video: "2 GB" } as const;
const PRESIGN_SECONDS = 3600;
type Kind = "image" | "thumb" | "ai" | "video";
const KIND_BY_EXT: Record<string, Kind> = { jpg: "image", jpeg: "image", pdf: "ai", mp4: "video" };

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

// ---------- auth (same rule as dropbox-export: any active account) ----------
async function requireSignedIn(req: Request): Promise<{ id: string; email: string }> {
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
  if (!rows?.[0]?.active) throw httpError(403, "Sign in with an active account to use this.");
  return { id: user.id as string, email: String(user.email ?? "") };
}

// ---------- SigV4 presigned URLs for R2 (S3-compatible, path-style) ----------
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}
async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}
// RFC 3986 encoding (encodeURIComponent leaves !'()* alone; S3 wants them encoded).
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encodeKey = (key: string) => key.split("/").map(rfc3986).join("/");

async function presign(method: "PUT" | "HEAD", key: string): Promise<string> {
  const bucket = bucketOf(key);
  const host = `${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20261012T031500Z
  const date = amzDate.slice(0, 8);
  const scope = `${date}/auto/s3/aws4_request`;
  const params: [string, string][] = [
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${R2_ACCESS_KEY_ID}/${scope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(PRESIGN_SECONDS)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const query = params.map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join("&");
  const path = `/${bucket}/${encodeKey(key)}`;
  const canonical = [method, path, query, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonical)].join("\n");
  let k: ArrayBuffer = await hmac(enc.encode("AWS4" + R2_SECRET_ACCESS_KEY), date);
  k = await hmac(k, "auto");
  k = await hmac(k, "s3");
  k = await hmac(k, "aws4_request");
  const signature = hex(await hmac(k, toSign));
  return `https://${host}${path}?${query}&X-Amz-Signature=${signature}`;
}

function requireR2Configured() {
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) {
    throw httpError(503, "R2 is not configured yet (missing R2_* secrets on the function).");
  }
}

// ---------- path rules ----------
type Reject = { code: "ext" | "depth" | "path" | "toolarge" | "nomodel" | "example" | "root"; detail?: string };

function cleanPath(raw: string): string[] | null {
  const parts = String(raw ?? "").replace(/\\/g, "/").split("/").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const p of parts) if (p === "." || p === ".." || /[\x00-\x1f]/.test(p)) return null;
  const key = parts.join("/");
  if (enc.encode(key).length > 900) return null;
  return parts;
}

function stemOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}
function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

const kindOf = (name: string): Kind | null => KIND_BY_EXT[extOf(name)] ?? null;
const kindOfKey = (key: string): Kind => {
  const ps = key.split("/");
  return ps.length === 3 && ps[1] === "videos" && kindOf(ps[2]) === "image" ? "thumb" : kindOf(key) ?? "image";
};

// The template's example model numbers (0000AA-1, 0000AA-2 …) must be renamed.
const isTemplateExample = (name: string) => /^0000AA/i.test(name);

// The model number a name stands for: the system's own spelling when the model
// exists there, otherwise the name as written, upper-cased — so "5909s" in a
// file name and "5909S" in a folder end up as one model.
async function canonicalModels(names: string[]): Promise<Map<string, string>> {
  const found = await resolveModelNumbers(names);
  const out = new Map<string, string>();
  for (const n of names) out.set(n, found.get(n) ?? found.get(n.toUpperCase()) ?? n.toUpperCase());
  return out;
}

// Where a path's model number comes from: the folder holding a photo, the file
// name of a pdf / mp4. candidate is "" when the path has no such place (a photo
// straight under the marketplace root).
const isThumbPath = (parts: string[]) => parts.length === 3 && parts[1] === "videos" && kindOf(parts[2]) === "image";

function modelCandidate(parts: string[]): { kind: Kind; candidate: string } | null {
  const name = parts[parts.length - 1];
  const kind = kindOf(name);
  if (!kind) return null;
  // a .jpg straight inside <root>/videos/ is the video's thumbnail: the file name is the model number
  // "*" cannot be typed into a Windows folder / file name, so people write "#" for it
  // (2560-1#4 -> 2560-1*4).
  const star = (c: string) => c.replace(/#/g, "*");
  // wholesale photos sit straight in wholesale/ and the file name carries the model:
  // 8429BE-1_1.jpg -> 8429BE-1 (the _<n> photo number is dropped; an old-style 210S prefix is too)
  if (kind === "image" && parts[0] === "wholesale") return { kind, candidate: star(stemOf(name).replace(/^210S/i, "").replace(/_\d+$/, "")) };
  if (kind === "image" && isThumbPath(parts)) return { kind: "thumb", candidate: star(stemOf(name)) };
  if (kind === "image") return { kind, candidate: star(parts.length >= 3 ? parts[parts.length - 2] : "") };
  return { kind, candidate: star(stemOf(name)) };
}

async function resolveModelNumbers(candidates: string[]): Promise<Map<string, string>> {
  const all = [...new Set(candidates.flatMap((c) => [c, c.toUpperCase()]))];
  const found = new Map<string, string>(); // candidate (as sent) -> model_number
  for (let i = 0; i < all.length; i += 500) {
    const r = await fetch(`${SB_URL}/rest/v1/rpc/wf_check_model_numbers`, {
      method: "POST",
      headers: { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_candidates: all.slice(i, i + 500) }),
    });
    if (!r.ok) throw httpError(502, `Supabase model number check failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
    for (const row of await r.json()) if (row.model_number) found.set(row.candidate, row.model_number);
  }
  return found;
}

type CheckedFile = { path: string; ok: boolean; key?: string; model_number?: string; url?: string; reason?: Reject };

async function checkFiles(files: { path: string; size: number }[], root: string): Promise<CheckedFile[]> {
  requireR2Configured();
  type Pending = { path: string; parts: string[]; candidate: string };
  const out: (CheckedFile | Pending)[] = files.map((f) => {
    const parts = cleanPath(f.path);
    if (!parts) return { path: f.path, ok: false, reason: { code: "path" } as Reject };
    const name = parts[parts.length - 1];
    const mc = modelCandidate(parts);
    if (!mc) return { path: f.path, ok: false, reason: { code: "ext", detail: extOf(name) || name } };
    if (parts.length < 2) return { path: f.path, ok: false, reason: { code: "depth" } };
    if (parts[0] !== root) return { path: f.path, ok: false, reason: { code: "root", detail: root } };
    if (!(f.size > 0) || f.size > MAX_BYTES[mc.kind]) return { path: f.path, ok: false, reason: { code: "toolarge", detail: MAX_LABEL[mc.kind] } };
    if (!mc.candidate) return { path: f.path, ok: false, reason: { code: "nomodel" } };
    if (isTemplateExample(mc.candidate)) return { path: f.path, ok: false, reason: { code: "example", detail: mc.candidate } };
    return { path: f.path, parts, candidate: mc.candidate };
  });

  const canon = await canonicalModels(out.flatMap((o) => ("parts" in o ? [o.candidate] : [])));
  const results: CheckedFile[] = [];
  for (const o of out) {
    if (!("parts" in o)) { results.push(o); continue; }
    const key = o.parts.join("/");
    results.push({ path: o.path, ok: true, key, model_number: canon.get(o.candidate)!, url: await presign("PUT", key) });
  }
  return results;
}

// ---------- done / list ----------
async function confirmUploads(userId: string, marketplace: string, root: string, batchId: number | null, files: { key: string; model_number: string; size: number }[]) {
  requireR2Configured();
  const results: { key: string; ok: boolean; error?: string }[] = [];
  const good: Record<string, unknown>[] = [];
  const candOf = (k: string) => { const ps = cleanPath(k); return (ps && modelCandidate(ps)?.candidate) || ""; };
  const canon = await canonicalModels([...new Set(files.map((f) => candOf(String(f.key ?? ""))).filter(Boolean))]);
  let next = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (next < files.length) {
      const f = files[next++];
      const key = String(f.key ?? "");
      const parts = cleanPath(key);
      const cand = candOf(key);
      const model = cand ? canon.get(cand) : undefined;
      if (!parts || parts.join("/") !== key || parts[0] !== root || !model || model !== String(f.model_number ?? "") || isTemplateExample(cand) || !modelCandidate(parts)) {
        results.push({ key, ok: false, error: "invalid key or model number" });
        continue;
      }
      try {
        const head = await fetch(await presign("HEAD", key), { method: "HEAD" });
        if (!head.ok) { results.push({ key, ok: false, error: `not found in R2 (${head.status})` }); continue; }
        const size = Number(head.headers.get("content-length") ?? NaN);
        good.push({
          r2_key: key, marketplace, batch_id: batchId, model_number: model, file_name: parts[parts.length - 1], size_bytes: size,
          content_type: head.headers.get("content-type") || "application/octet-stream", uploaded_by: userId, uploaded_at: new Date().toISOString(),
        });
        results.push({ key, ok: true });
      } catch (e) {
        results.push({ key, ok: false, error: String((e as Error).message ?? e) });
      }
    }
  }));
  if (good.length) {
    const r = await fetch(`${SB_URL}/rest/v1/r2_media_files?on_conflict=r2_key`, {
      method: "POST",
      headers: {
        apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(good),
    });
    if (!r.ok) throw httpError(502, `Saving upload records failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  return results;
}

// The newest batch (one folder upload) and its files, for the "Last uploaded
// photos" list on the Upload tab. The page shows at most MAX_LIST_ROWS of them;
// the batch's totals say how many there really are.
const MAX_LIST_ROWS = 200;
async function listFiles() {
  const [batch] = await recentBatches().then((b: Record<string, unknown>[]) => b.slice(0, 1));
  if (!batch) return { batch: null, rows: [] };
  const r = await fetch(
    `${SB_URL}/rest/v1/r2_media_files?select=r2_key,marketplace,batch_id,model_number,file_name,size_bytes,uploaded_at&batch_id=eq.${batch.id}&order=model_number,file_name&limit=${MAX_LIST_ROWS}`,
    { headers: { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` } },
  );
  if (!r.ok) throw httpError(502, `Reading upload records failed: ${r.status}`);
  const rows = await r.json();
  return { batch, rows: rows.map((x: Record<string, string>) => ({ ...x, url: baseOf(x.r2_key) ? `${baseOf(x.r2_key)}/${encodeKey(x.r2_key)}` : null })) };
}


// ---------- batches + export ----------
const sbHeaders = () => ({ apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` });
const urlFor = (key: string) => {
  const size = MARKETPLACES[key.split("/")[0]]?.resize;
  return RESIZE_ON && size && kindOf(key) === "image"
    ? `${baseOf(key)}/cdn-cgi/image/width=${size},height=${size},fit=scale-down,format=jpeg/${encodeKey(key)}`
    : `${baseOf(key)}/${encodeKey(key)}`;
};

async function startBatch(user: { id: string; email: string }, marketplace: string): Promise<number> {
  const r = await fetch(`${SB_URL}/rest/v1/r2_upload_batches`, {
    method: "POST",
    headers: { ...sbHeaders(), "Content-Type": "application/json", Prefer: "return=representation" },
    body: JSON.stringify({ marketplace, uploaded_by: user.id, uploaded_by_email: user.email }),
  });
  if (!r.ok) throw httpError(502, `Creating the batch failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return (await r.json())[0].id as number;
}

async function recentBatches() {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/r2_recent_batches`, {
    method: "POST",
    headers: { ...sbHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ p_limit: 10 }),
  });
  if (!r.ok) throw httpError(502, `Reading batches failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return await r.json();
}

// PostgREST returns at most 1000 rows per request, so page through.
async function fetchAllRows(path: string): Promise<Record<string, string>[]> {
  const out: Record<string, string>[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { ...sbHeaders(), Range: `${from}-${from + 999}`, "Range-Unit": "items" } });
    if (!r.ok && r.status !== 206) throw httpError(502, `Reading uploaded photos failed: ${r.status} ${(await r.text()).slice(0, 200)}`);
    const rows = await r.json();
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

// Links grouped per model number, each group in file-name order (numeric aware:
// 9515_2 before 9515_10).
function groupByModel(rows: Record<string, string>[]) {
  const byModel = new Map<string, { key: string; file_name: string; url: string; kind: Kind }[]>();
  for (const x of rows) {
    const list = byModel.get(x.model_number) ?? [];
    list.push({ key: x.r2_key, file_name: x.file_name, url: urlFor(x.r2_key), kind: kindOfKey(x.r2_key) });
    byModel.set(x.model_number, list);
  }
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return [...byModel.entries()]
    .sort((a, b) => collator.compare(a[0], b[0]))
    .map(([model_number, files]) => ({ model_number, files: files.sort((a, b) => collator.compare(a.file_name, b.file_name)) }));
}

async function exportLinks(body: Record<string, unknown>) {
  if (!R2_PUBLIC_BASE) throw httpError(503, "R2_PUBLIC_BASE is not set, so there are no public links to export.");
  const cols = "r2_key,model_number,file_name";
  if (body.mode === "batch") {
    const id = Number(body.batch_id);
    if (!Number.isInteger(id) || id < 1) throw httpError(400, "batch_id is required.");
    const rows = await fetchAllRows(`r2_media_files?select=${cols}&batch_id=eq.${id}&order=model_number,file_name`);
    return { groups: groupByModel(rows), missing: [] as string[] };
  }
  if (body.mode === "models") {
    const mp = String(body.marketplace ?? "");
    requireMarketplace(mp);
    const wanted = [...new Set((Array.isArray(body.models) ? body.models : []).map((m: unknown) => String(m ?? "").trim().replace(/#/g, "*")).filter(Boolean))] as string[];
    if (!wanted.length) throw httpError(400, "models is required (at least one model number).");
    if (wanted.length > 2000) throw httpError(400, "At most 2000 model numbers at once.");
    // Pasted text may differ in case from the stored model number: use the same
    // spelling the upload used (the system's, else upper case).
    const canonMap = await canonicalModels(wanted);
    const canon = new Map<string, string>(wanted.map((w) => [w, canonMap.get(w)!]));
    const missing: string[] = [];
    const models = [...new Set(canon.values())];
    const rows: Record<string, string>[] = [];
    for (let i = 0; i < models.length; i += 60) {
      const inList = models.slice(i, i + 60).map((m) => `"${m.replace(/"/g, '\\"')}"`).join(",");
      rows.push(...await fetchAllRows(`r2_media_files?select=${cols}&marketplace=eq.${encodeURIComponent(mp)}&model_number=in.(${encodeURIComponent(inList)})&order=model_number,file_name`));
    }
    const groups = groupByModel(rows);
    const have = new Set(groups.map((g) => g.model_number));
    // Keep the order the user pasted; models with no uploaded photos are reported separately.
    const order = new Map(wanted.map((w, i) => [canon.get(w) ?? "", i]));
    groups.sort((a, b) => (order.get(a.model_number) ?? 0) - (order.get(b.model_number) ?? 0));
    for (const w of wanted) { const m = canon.get(w); if (m && !have.has(m)) missing.push(w); }
    return { groups, missing };
  }
  throw httpError(400, 'mode must be "models" or "batch".');
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const user = await requireSignedIn(req);
    const body = await req.json().catch(() => ({}));
    const files = Array.isArray(body.files) ? body.files : [];
    if (body.action === "check") {
      if (!files.length || files.length > MAX_FILES_PER_CALL) throw httpError(400, `Send 1-${MAX_FILES_PER_CALL} files per call.`);
      const mp = requireMarketplace(body.marketplace);
      return json({ results: await checkFiles(files.map((f: Record<string, unknown>) => ({ path: String(f.path ?? ""), size: Number(f.size) })), mp.root) });
    }
    if (body.action === "done") {
      if (!files.length || files.length > MAX_FILES_PER_CALL) throw httpError(400, `Send 1-${MAX_FILES_PER_CALL} files per call.`);
      const mp = requireMarketplace(body.marketplace);
      const batchId = Number.isInteger(body.batch_id) && (body.batch_id as number) > 0 ? (body.batch_id as number) : null;
      return json({ results: await confirmUploads(user.id, String(body.marketplace), mp.root, batchId, files) });
    }
    if (body.action === "list") return json(await listFiles());
    if (body.action === "start") { requireMarketplace(body.marketplace); return json({ batch_id: await startBatch(user, String(body.marketplace)) }); }
    if (body.action === "batches") return json({ batches: await recentBatches() });
    if (body.action === "export") return json(await exportLinks(body));
    throw httpError(400, 'action must be "check", "done", "list", "start", "batches" or "export".');
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    return json({ error: String((e as Error).message ?? e) }, status);
  }
});
