// =============================================================
// r2-upload · folder upload of product photos straight to Cloudflare R2
//
// The browser never sends file bytes through this function. Flow:
//   1. "check": the page sends the relative path + size of every file in the
//      dropped folder (3-4 levels deep). Each path is validated here — it must
//      be a .jpg/.jpeg, and a folder name or the file's own name must be a
//      model_number that exists in product_info_master — and every file that
//      passes gets a presigned PUT URL (1 hour). Failing files come back with
//      a reason and are NOT uploaded.
//   2. The browser PUTs each file to its URL, directly to R2. The object key is
//      the path the user dropped, so the folder structure carries over as-is,
//      and an existing key is simply overwritten.
//   3. "done": the page reports the keys it uploaded. Each is confirmed with a
//      presigned HEAD against R2 (exists, same size) and written to
//      r2_media_files (sql/100), so a bad report can't create a row for a
//      file that isn't there.
//   4. "list": latest rows, optional model-number search, with public URLs.
//   5. Batches (sql/102): "start" opens a batch for one folder upload (its id is
//      the batch number) and "done" stamps every recorded row with it; "batches"
//      lists the latest ones; "export" returns the links grouped per model
//      number, either for pasted model numbers or for one batch — the page
//      turns that into a CSV.
//
// Path rule: the page picks a marketplace (only "walmart" for now) and the first
// folder must be exactly that lowercase name ("walmart/…") — nothing else may
// sit at the bucket's root. It is never matched against model numbers; middle folders = anything; the model number is the deepest
// folder name that is a model_number, or the one the file name starts with
// ("9515_1.jpg", "9515-A_front.jpg" -> candidates "9515_1", "9515", ...).
// If the folders and the file name point to different model numbers the file
// is rejected as ambiguous.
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
const MARKETPLACES: Record<string, { root: string }> = {
  walmart: { root: "walmart" },
};
function requireMarketplace(v: unknown): { root: string } {
  const m = MARKETPLACES[String(v ?? "")];
  if (!m) throw httpError(400, `Pick a marketplace: ${Object.keys(MARKETPLACES).join(", ")}.`);
  return m;
}

const MAX_FILES_PER_CALL = 300;
const MAX_FILE_BYTES = 50 * 1024 * 1024; // photos are ~10 MB; this only catches mistakes
const PRESIGN_SECONDS = 3600;
const IMAGE_EXT = new Set(["jpg", "jpeg"]);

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
  const path = `/${R2_BUCKET}/${encodeKey(key)}`;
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
type Reject = { code: "ext" | "depth" | "path" | "toolarge" | "nomodel" | "conflict" | "root"; detail?: string };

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

// Candidates a file name could mean as a model number, most specific first:
// the whole stem, the stem without its last "_xxx", the part before the first "_".
function fileCandidates(stem: string): string[] {
  const out = [stem];
  const last = stem.lastIndexOf("_");
  if (last > 0) out.push(stem.slice(0, last));
  const first = stem.indexOf("_");
  if (first > 0) out.push(stem.slice(0, first));
  return [...new Set(out)];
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
  type Pending = { path: string; parts: string[]; folderCands: string[]; fileCands: string[] };
  const out: (CheckedFile | Pending)[] = files.map((f) => {
    const parts = cleanPath(f.path);
    if (!parts) return { path: f.path, ok: false, reason: { code: "path" } as Reject };
    const name = parts[parts.length - 1];
    if (!IMAGE_EXT.has(extOf(name))) return { path: f.path, ok: false, reason: { code: "ext", detail: extOf(name) || name } };
    if (parts.length < 2) return { path: f.path, ok: false, reason: { code: "depth" } };
    if (parts[0] !== root) return { path: f.path, ok: false, reason: { code: "root", detail: root } };
    if (!(f.size > 0) || f.size > MAX_FILE_BYTES) return { path: f.path, ok: false, reason: { code: "toolarge" } };
    // parts[0] is the marketplace root; folders between it and the file are matched deepest-first.
    const folderCands = parts.slice(1, -1).reverse();
    return { path: f.path, parts, folderCands, fileCands: fileCandidates(stemOf(name)) };
  });

  const toResolve = out.flatMap((o) => ("parts" in o ? [...o.folderCands, ...o.fileCands] : []));
  const found = await resolveModelNumbers(toResolve);
  const hit = (c: string) => found.get(c) ?? found.get(c.toUpperCase());

  const results: CheckedFile[] = [];
  for (const o of out) {
    if (!("parts" in o)) { results.push(o); continue; }
    const fromFolder = o.folderCands.map(hit).find(Boolean);
    const fromFile = o.fileCands.map(hit).find(Boolean);
    if (fromFolder && fromFile && fromFolder !== fromFile) {
      results.push({ path: o.path, ok: false, reason: { code: "conflict", detail: `${fromFolder} / ${fromFile}` } });
      continue;
    }
    const model = fromFile ?? fromFolder;
    if (!model) { results.push({ path: o.path, ok: false, reason: { code: "nomodel" } }); continue; }
    const key = o.parts.join("/");
    results.push({ path: o.path, ok: true, key, model_number: model, url: await presign("PUT", key) });
  }
  return results;
}

// ---------- done / list ----------
async function confirmUploads(userId: string, marketplace: string, root: string, batchId: number | null, files: { key: string; model_number: string; size: number }[]) {
  requireR2Configured();
  const results: { key: string; ok: boolean; error?: string }[] = [];
  const good: Record<string, unknown>[] = [];
  const models = await resolveModelNumbers(files.map((f) => String(f.model_number ?? "")));
  let next = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (next < files.length) {
      const f = files[next++];
      const key = String(f.key ?? "");
      const parts = cleanPath(key);
      const model = models.get(String(f.model_number ?? ""));
      if (!parts || parts.join("/") !== key || parts[0] !== root || !model || !IMAGE_EXT.has(extOf(parts[parts.length - 1]))) {
        results.push({ key, ok: false, error: "invalid key or model number" });
        continue;
      }
      try {
        const head = await fetch(await presign("HEAD", key), { method: "HEAD" });
        if (!head.ok) { results.push({ key, ok: false, error: `not found in R2 (${head.status})` }); continue; }
        const size = Number(head.headers.get("content-length") ?? NaN);
        good.push({
          r2_key: key, marketplace, batch_id: batchId, model_number: model, file_name: parts[parts.length - 1], size_bytes: size,
          content_type: head.headers.get("content-type") || "image/jpeg", uploaded_by: userId, uploaded_at: new Date().toISOString(),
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

async function listFiles(body: Record<string, unknown>) {
  const limit = Math.min(Math.max(Number.isInteger(body.limit) ? (body.limit as number) : 200, 1), 1000);
  const q = String(body.q ?? "").trim().replace(/[*,()]/g, "");
  const mk = MARKETPLACES[String(body.marketplace ?? "")] ? `&marketplace=eq.${encodeURIComponent(String(body.marketplace))}` : "";
  const filter = (q ? `&model_number=ilike.*${encodeURIComponent(q)}*` : "") + mk;
  const r = await fetch(
    `${SB_URL}/rest/v1/r2_media_files?select=r2_key,marketplace,batch_id,model_number,file_name,size_bytes,uploaded_at&order=uploaded_at.desc&limit=${limit}${filter}`,
    { headers: { apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` } },
  );
  if (!r.ok) throw httpError(502, `Reading upload records failed: ${r.status}`);
  const rows = await r.json();
  return rows.map((x: Record<string, string>) => ({ ...x, url: R2_PUBLIC_BASE ? `${R2_PUBLIC_BASE}/${encodeKey(x.r2_key)}` : null }));
}


// ---------- batches + export ----------
const sbHeaders = () => ({ apikey: SB_SERVICE_ROLE_KEY, Authorization: `Bearer ${SB_SERVICE_ROLE_KEY}` });
const urlFor = (key: string) => `${R2_PUBLIC_BASE}/${encodeKey(key)}`;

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
  const byModel = new Map<string, { key: string; file_name: string; url: string }[]>();
  for (const x of rows) {
    const list = byModel.get(x.model_number) ?? [];
    list.push({ key: x.r2_key, file_name: x.file_name, url: urlFor(x.r2_key) });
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
    const wanted = [...new Set((Array.isArray(body.models) ? body.models : []).map((m: unknown) => String(m ?? "").trim()).filter(Boolean))] as string[];
    if (!wanted.length) throw httpError(400, "models is required (at least one model number).");
    if (wanted.length > 2000) throw httpError(400, "At most 2000 model numbers at once.");
    // Pasted text may differ in case from the stored model number; resolve each to the real one.
    const resolved = await resolveModelNumbers(wanted);
    const canon = new Map<string, string>();
    const missing: string[] = [];
    for (const w of wanted) {
      const m = resolved.get(w) ?? resolved.get(w.toUpperCase());
      if (m) canon.set(w, m); else missing.push(w);
    }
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
    if (body.action === "list") return json({ rows: await listFiles(body) });
    if (body.action === "start") { requireMarketplace(body.marketplace); return json({ batch_id: await startBatch(user, String(body.marketplace)) }); }
    if (body.action === "batches") return json({ batches: await recentBatches() });
    if (body.action === "export") return json(await exportLinks(body));
    throw httpError(400, 'action must be "check", "done", "list", "start", "batches" or "export".');
  } catch (e) {
    const status = (e as { status?: number }).status ?? 500;
    return json({ error: String((e as Error).message ?? e) }, status);
  }
});
