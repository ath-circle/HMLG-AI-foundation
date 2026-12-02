// =============================================================
// listing-api  ·  the only endpoint the web form talks to
//
// Three actions on one function, so the browser has one URL and the project
// has one deploy command:
//
//   start    { marketplace, model_numbers[] }   -> creates the batch, returns
//                                                  immediately, work continues
//                                                  in the background
//   status   { batch_id }                       -> progress for the UI to poll
//   process  { batch_id, chain }                -> internal worker round; the
//                                                  function calls this on itself
//
// Why "start" does not wait for the whole batch:
//   Generating 30 models takes minutes. A browser request that waits would
//   time out and the user would have no idea whether the work happened.
//   Instead "start" returns a batch_id in well under a second and the page
//   polls "status".
//
// Why batch_id is explicit rather than "find whatever is marked Generating":
//   Two people submitting at the same time would otherwise both pick up each
//   other's work. Every background round is bound to one batch_id.
//
// Trust boundary — this matters:
//   The browser only ever holds the Supabase publishable key, which grants nothing on
//   its own. The OpenAI key and the service role key exist only in this function's
//   server-side environment and never reach the client.
//
// Env vars: OPENAI_API_KEY (and optionally APP_PASSCODE, PHOTO_REQUIRED, WORD_VALIDATION, R2_IMAGE_BASE)
//           SB_URL, SB_SERVICE_ROLE_KEY injected by the platform.
// =============================================================

import { Image } from "https://deno.land/x/imagescript@1.2.17/mod.ts";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";
import { MARKETPLACE_CODE, PERMANENT_MARKETPLACES, resolveMarketplaceCode, batchCodePrefix, canonMarketplace } from "../_shared/marketplaces.ts";

const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// Compares two secrets without stopping at the first character that differs.
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Shared passcode for the web form. Checked here rather than in the page, so
// it never appears in the HTML source — someone who finds the URL and reads
// the source still cannot start a run or spend OpenAI credits.
//
// What this does not do: it is one shared secret, not per-person login. Anyone
// who has legitimately used the form can read it from their own browser, and
// there is no way to revoke access for one person. For an internal tool that
// is usually the right trade; if you ever need real accounts, put Cloudflare
// Access in front of the page instead.
//
// Leaving APP_PASSCODE unset keeps the endpoint open, so adding the secret is
// what switches protection on.
const APP_PASSCODE = Deno.env.get("APP_PASSCODE") ?? "";

const MAX_MODELS_PER_BATCH = 150;
const ROUND_BUDGET_MS = 25_000;
// Models of one round are written at the same time, ITEM_CONCURRENCY at once (each model's own
// Call 1 -> Call 2 stays in order). One at a time was ~30 s a model, 2 a minute.
const ITEMS_PER_ROUND = 3;
const ITEM_CONCURRENCY = 3;
const MAX_CHAIN = 200;
// A round that throws (a database call that timed out, a dropped connection) is retried by
// starting the next round; after this many rounds in a row that failed, the chain stops and
// says why (batches.summary.last_error). A person, or the page's stall check, can restart it.
const MAX_ROUND_ERRORS = 5;
// How long a chain keeps the batch to itself without renewing it (see sql/116). Longer than a
// round (ROUND_BUDGET_MS plus the last model's two AI calls).
const LEASE_SECONDS = 180;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });

// -------------------------------------------------------------
async function rpc(fn: string, args: Record<string, unknown>) {
  const resp = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    throw new Error(`${fn}: ${msg}`);
  }
  return text ? JSON.parse(text) : null;
}

// Direct PostgREST access for the Collection Names feature's two tables
// (collection_marketplace_names, collection_name_prompt) and simple lookups
// against existing tables (product_info_master, marketplaces, app_users).
// Always the service role key — same trust boundary as rpc() above; there's
// no SQL function to write for what's just "look this row up, insert or
// update it" (see sql/77's own comment on why).
async function sbTable(
  path: string,
  init: RequestInit & { prefer?: string } = {},
): Promise<unknown> {
  const { prefer, ...rest } = init;
  const resp = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...rest,
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
      ...(rest.headers as Record<string, string> | undefined),
    },
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`${path}: ${text}`);
  return text ? JSON.parse(text) : null;
}

// Real per-person permissions, layered on top of the passcode every action
// here already requires. Only save_reviewed (Export Template's "Save
// reviewed record" button) uses this today — every other action stays
// passcode-only, unchanged, since Listing Generator itself doesn't require
// login yet. Resolves the caller's own Supabase Auth access token (sent as
// Authorization by a signed-in export-template.html) to their app_users
// role, and throws unless they're an active editor or admin — a reviewer
// can generate and review copy but not move it into the export pipeline.
const EXPORT_ROLES = ["editor", "admin"];

// Resolves the caller's own Supabase Auth access token (sent as Authorization
// by a signed-in page, not the shared anon key every other action here
// accepts) to their app_users role. Null if there's no token, it doesn't
// belong to a real user, or they have no app_users row.
async function callerRole(req: Request): Promise<{ role: string; active: boolean; user_id: string; display_name: string } | null> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;

  const userResp = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
  });
  const user = userResp.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) return null;

  const roleResp = await fetch(
    `${SB_URL}/rest/v1/app_users?user_id=eq.${user.id}&select=user_id,display_name,role,active`,
    { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } },
  );
  const rows = roleResp.ok ? await roleResp.json().catch(() => []) : [];
  return rows?.[0] ?? null;
}

// The signed-in caller's email, if there is one — for the Collection Names
// tab, which records who generated/confirmed a name for real accountability
// (the free-text "Your Name" field elsewhere in this app can say anything).
// Unlike callerRole(), this never requires an app_users row: someone signed
// in but not yet granted a role still has a real email worth recording.
// Null for a signed-out caller (the shared anon key), same as every other
// action here — Collection Names doesn't require login, this just captures
// identity when it's there.
async function callerEmail(req: Request): Promise<string | null> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  try {
    const userResp = await fetch(`${SB_URL}/auth/v1/user`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
    });
    const user = userResp.ok ? await userResp.json().catch(() => null) : null;
    return user?.email ?? null;
  } catch {
    return null;
  }
}

// Export Template's "Save reviewed record" button — a reviewer can generate
// and review copy but not move it into the export pipeline.
async function requireExportRole(req: Request): Promise<void> {
  const row = await callerRole(req);
  if (!row?.active || !EXPORT_ROLES.includes(row.role)) {
    throw new Error("Your account doesn't have permission to export — ask an admin for editor access.");
  }
}

// The Collection Names tab's shared prompt editor. Everyone can generate and
// confirm collection names; only admin can change the prompt every
// marketplace's generation uses. Returns the resolved row (user_id,
// display_name included) so a caller that needs the admin's own identity doesn't have to look it up again.
async function requireAdminRole(req: Request): Promise<{ role: string; active: boolean; user_id: string; display_name: string }> {
  const row = await callerRole(req);
  if (!row?.active || row.role !== "admin") {
    throw new Error("Your account doesn't have permission to edit this — ask an admin.");
  }
  return row;
}

// The Wholesale Generator (web/wholesale-generator.html) is for editor and
// admin only — a reviewer's account is refused here, not just hidden in the
// page. Applies to whatever touches this marketplace by name (start,
// list_batches); status/cancel/item_detail work off a batch_id the caller
// can only have got through one of those.
const WHOLESALE_MARKETPLACE = "wholesale";
async function requireEditorUp(req: Request): Promise<void> {
  const row = await callerRole(req);
  if (!row?.active || !EXPORT_ROLES.includes(row.role)) {
    throw new Error("The Wholesale Generator is for editor and admin accounts — ask an admin for access.");
  }
}

// Listing Generator's baseline gate: a real signed-in account, any role
// (reviewer/editor/admin) — the page used to work fully anonymously, but now
// that access is split by role there is no such thing as "the generic
// caller" any more. Returns the row so a stricter check (editor/admin, or
// admin-only) can reuse it without a second round-trip to app_users.
async function requireAnyRole(req: Request): Promise<{ role: string; active: boolean }> {
  const row = await callerRole(req);
  if (!row?.active) {
    throw new Error("Sign in with an active account to use this.");
  }
  return row;
}

// The product photos live on a single un-accelerated origin server and run
// 2-7 MB apiece. Handing OpenAI the bare URL means OpenAI's own fetcher has
// to pull that multi-megabyte file from that one server, and it regularly
// missed OpenAI's fetch timeout — failing otherwise-fine SELECT/WRITE calls
// for a reason that has nothing to do with the product or the prompt. So we
// fetch and shrink the image ourselves and send the bytes inline instead.
const IMAGE_FETCH_TIMEOUT_MS = 8_000;
const IMAGE_MAX_DIMENSION = 1024;
const IMAGE_JPEG_QUALITY = 70;

// A round-trip past this almost certainly means OpenAI itself has stalled,
// not that the model is just slow to think — normal completions land well
// under a minute even with an image attached. Bounding it lets a stuck call
// fail as a normal error instead of eventually taking the whole invocation
// down with it (see the fetch call below).
const OPENAI_FETCH_TIMEOUT_MS = 120_000;

// Product photos come from R2 through Cloudflare image resizing (long side 1024, JPEG), see
// r2ResizeUrl() below. Those need no resizing here: the bytes go to OpenAI as they are.
const R2_IMAGE_BASE = (Deno.env.get("R2_IMAGE_BASE") ?? "https://images.homelegance.work").replace(/\/+$/, "");
const PHOTO_REQUIRED = Deno.env.get("PHOTO_REQUIRED") !== "0";
function r2ResizeUrl(key: string): string {
  return `${R2_IMAGE_BASE}/cdn-cgi/image/width=1024,height=1024,fit=scale-down,format=jpeg/${key.split("/").map(encodeURIComponent).join("/")}`;
}

async function fetchCompactImageDataUrl(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS) });
    if (!resp.ok) return null;
    if (url.startsWith(R2_IMAGE_BASE)) {
      const bytes = new Uint8Array(await resp.arrayBuffer());
      if (bytes.length > 0 && bytes.length < 4_000_000) return `data:image/jpeg;base64,${encodeBase64(bytes)}`;
      const big = await Image.decode(bytes);
      const sc = IMAGE_MAX_DIMENSION / Math.max(big.width, big.height);
      if (sc < 1) big.resize(Math.round(big.width * sc), Math.round(big.height * sc));
      return `data:image/jpeg;base64,${encodeBase64(await big.encodeJPEG(IMAGE_JPEG_QUALITY))}`;
    }
    const image = await Image.decode(new Uint8Array(await resp.arrayBuffer()));
    const scale = IMAGE_MAX_DIMENSION / Math.max(image.width, image.height);
    if (scale < 1) image.resize(Math.round(image.width * scale), Math.round(image.height * scale));
    const encoded = await image.encodeJPEG(IMAGE_JPEG_QUALITY);
    return `data:image/jpeg;base64,${encodeBase64(encoded)}`;
  } catch (err) {
    // A slow/broken source image is not worth failing the item over — the
    // caller just proceeds without a photo.
    console.error(`[image] could not fetch/shrink ${url}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

// -------------------------------------------------------------
// Models of a round now call OpenAI at the same time, so a rate limit (429) or a brief server
// error (5xx) is expected now and then. Wait and try again (the longer of OpenAI's own
// retry-after and 1.5 s, 3 s, 6 s, plus up to a second of jitter, never more than 20 s) instead of
// failing the model. Timeouts are not retried here: callLLMWithRetries already tries twice.
const OPENAI_RETRIES = 3;
async function openAiFetch(init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const resp = await fetch("https://api.openai.com/v1/chat/completions", {
      ...init,
      signal: AbortSignal.timeout(OPENAI_FETCH_TIMEOUT_MS),
    });
    if (![429, 500, 502, 503, 504].includes(resp.status) || attempt >= OPENAI_RETRIES) return resp;
    const asked = Number(resp.headers.get("retry-after-ms")) / 1000 || Number(resp.headers.get("retry-after")) || 0;
    const waitS = Math.min(Math.max(asked, 1.5 * 2 ** attempt) + Math.random(), 20);
    await resp.body?.cancel().catch(() => {});
    console.warn(`[openai] ${resp.status}, waiting ${waitS.toFixed(1)}s before try ${attempt + 2}`);
    await new Promise((r) => setTimeout(r, waitS * 1000));
  }
}

async function callLLM(
  system: string, user: string, cfg: PromptModelConfig, outputSchema: unknown,
  imageUrl?: string | string[] | null,
  // Targeted retry (see targetedRetry() below) asks for one rewritten
  // field as plain prose, not a full structured object — strict json_schema
  // mode would force it to invent the *other* fields too. Every existing
  // call site omits this and gets today's behavior unchanged.
  plainText = false,
  // "Call 1 Photo = Always attach": a photo that cannot be downloaded is an error, not a silent text-only call.
  strictImage = false,
): Promise<string> {
  // Vision input: the photo is a genuine additional fact source (see the
  // "PRODUCT TRUTH" / "SOURCE PRECEDENCE" sections of the system prompts),
  // not just a sanity check — so it's attached whenever one is available,
  // not gated behind a separate opt-in.
  const urls = (Array.isArray(imageUrl) ? imageUrl : imageUrl ? [imageUrl] : []).filter(Boolean);
  const fetched = await Promise.all(urls.map((u) => fetchCompactImageDataUrl(u)));
  if (strictImage && urls.length > 0 && fetched.some((d) => !d)) {
    throw new Error(`PHOTO_ERROR: could not download the product photo (${urls[fetched.findIndex((d) => !d)]})`);
  }
  const imageDataUrls = fetched.filter((d): d is string => !!d);
  const userContent = imageDataUrls.length
    ? [
        { type: "text", text: user },
        ...imageDataUrls.map((u) => ({ type: "image_url", image_url: { url: u, detail: "low" } })),
      ]
    : user;
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: userContent },
    ],
  };

  // Strict structured outputs. Plain json_object mode only guarantees valid
  // JSON; in testing it still produced type drift and duplicate keys, which
  // corrupt results without raising an error anywhere.
  if (plainText) {
    // no response_format at all — a plain chat completion, free-form text.
  } else if (cfg.response_format === "json_schema") {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: cfg.schema_name ?? "output", strict: true, schema: outputSchema },
    };
  } else {
    body.response_format = { type: "json_object" };
  }
  if (cfg.max_completion_tokens) body.max_completion_tokens = cfg.max_completion_tokens;
  if (typeof cfg.temperature === "number") body.temperature = cfg.temperature;

  // Without a bound, a stalled OpenAI request hangs until the platform's own
  // wall-clock limit kills the whole invocation — not a catchable error, so
  // the item never gets written (success or failure), spawnRound() never
  // runs again, and the batch just sits there forever with no trace of what
  // happened. This turns that into an ordinary thrown error, which the
  // existing per-item retry loop already knows how to handle.
  const resp = await openAiFetch({
    method: "POST",
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`OpenAI: ${await resp.text()}`);
  const data = await resp.json();
  return data.choices?.[0]?.message?.content ?? "";
}

function extractJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (esc) { esc = false; continue; }
    if (c === "\\") { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

// imageAttempts caps how many of the (up to 2) loop attempts still include
// the photo before it gets dropped — default 2 (both) keeps every existing
// caller's behavior unchanged; SELECT passes 1 so only the very first try
// carries the photo and any retry after that goes text-only. Either way, a
// persistently bad image (still fails to fetch, or the model chokes on it)
// would otherwise poison every attempt identically; dropping it trades
// visual grounding for at least getting a result instead of failing the
// item outright.
// Runs fn over items, at most `size` at once. Waits for every worker to finish before it
// reports a failure: a round that threw while other models were still being written would let the
// next round pick those models up a second time.
async function runPool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const errors: unknown[] = [];
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      try { await fn(item); } catch (err) { errors.push(err); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(size, 1), items.length) }, worker));
  if (errors.length) throw errors[0];
}

async function callLLMWithRetries(
  system: string, user: string, cfg: PromptModelConfig, outputSchema: unknown,
  imageUrl?: string | string[] | null, imageAttempts = 2, strictImage = false,
): Promise<{ raw: string; parsed: Record<string, unknown> | null }> {
  const hasImage = Array.isArray(imageUrl) ? imageUrl.length > 0 : !!imageUrl;
  let raw = "", parsed: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 2 && parsed === null; attempt++) {
    const useImage = hasImage && attempt < imageAttempts;
    try {
      raw = await callLLM(system, user, cfg, outputSchema, useImage ? imageUrl : null, false, strictImage && !!useImage);
      parsed = extractJson(raw);
    } catch (err) {
      raw = String(err);
      parsed = null;
    }
  }
  // Only relevant when every loop attempt above still had the photo
  // (imageAttempts >= 2) — otherwise the loop's second attempt already ran
  // without it, so there's nothing left to drop for a third try.
  if (parsed === null && hasImage && imageAttempts >= 2 && !strictImage) {
    try {
      raw = await callLLM(system, user, cfg, outputSchema, null);
      parsed = extractJson(raw);
    } catch (err) {
      raw = String(err);
      parsed = null;
    }
  }
  return { raw, parsed };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function renderTemplate(
  tpl: string,
  facts: Record<string, unknown>,
  attributes: Record<string, { v?: string; n?: number; u?: string }>,
  contentPlan?: unknown,
): string {
  const attrText = Object.entries(attributes)
    .map(([k, a]) => `${k}: ${a.v ?? a.n ?? ""}${a.u ? " " + a.u : ""}`)
    .join("; ");
  // Mirrors {attributes} above: every whitelisted fact except bullet_points/
  // long_description (those two keep their own named slot — prompts give
  // them field-specific instructions a packed line can't carry) packed
  // into one line, so a new Fact for AI never requires a template edit.
  const packedFacts = Object.entries(facts)
    .filter(([k, v]) => k !== "bullet_points" && k !== "features" && k !== "long_description" && v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.map((x) => (isPlainObject(x) ? JSON.stringify(x) : x)).join("; ") : isPlainObject(v) ? JSON.stringify(v) : v}`)
    .join("; ");
  // System Prompts across all four marketplaces call these "Existing
  // Features" / "Existing Long Description" throughout, so templates
  // written by hand naturally reach for these names instead
  // of the real fact_whitelist keys — resolved the same way prompt_publish()
  // resolves them for the whitelist check (sql/50).
  // The Fact for AI that holds the ERP bullet points is called bullet_points (it was "features" until sql/185). The old
  // placeholder names and a rules document saved under the old name keep working.
  const FIELD_ALIASES: Record<string, string> = {
    existing_features: "bullet_points",
    features: "bullet_points",
    existing_long_description: "long_description",
  };
  return tpl.replace(/\{(\w+)\}/g, (_m, rawKey: string) => {
    if (rawKey === "attributes") return attrText || "(none)";
    if (rawKey === "additional_verified_facts") return packedFacts || "(none)";
    // WRITE-stage slot: the Stage 1 (SELECT) Content Plan, rendered as
    // readable JSON. In the two-stage path this is what WRITE is driven
    // by instead of raw facts/attributes (see the SELECT/WRITE split in
    // handleProcess) - a WRITE template using this slot is declaring
    // itself two-stage, which is exactly how the fallback guard below
    // detects a misconfigured WRITE-without-SELECT scope.
    if (rawKey === "content_plan") {
      return contentPlan !== undefined && contentPlan !== null
        ? JSON.stringify(contentPlan, null, 2)
        : "(none)";
    }
    const key = FIELD_ALIASES[rawKey] ?? rawKey;
    const v = key === "bullet_points" ? (facts.bullet_points ?? facts.features) : facts[key];
    if (v === undefined || v === null) return "(not provided)";
    if (Array.isArray(v)) return "\n" + v.map((x) => `  - ${x}`).join("\n");
    // a set's per-piece facts and set_pieces (sql/174, 175) are {piece model number: value} objects
    if (isPlainObject(v)) return "\n" + JSON.stringify(v, null, 2);
    return String(v);
  });
}

// -------------------------------------------------------------
// Deterministic content validation for a WRITE response (sql/55).
//
// output_schema (OpenAI strict json_schema) already guarantees the shape —
// right keys, right types, an array's item count when minItems/maxItems is
// set. It cannot express "13-25 words": that was living entirely in System
// Prompt prose ("REQUIRED LENGTH: ... revise until satisfied"), enforced
// only by the model's own claim to have checked. validation_config is a
// second, code-side check of the same word-count rules the prompts already
// describe — see prompt_versions.validation_config for the exact shape.
//
// Deliberately generic: reads whichever field names validation_config
// happens to name, so the same function works for every marketplace's
// WRITE output without a code change — only the validation config differs.
function countWords(value: unknown): number {
  if (typeof value !== "string") return 0;
  const m = value.trim().match(/\S+/g);
  return m ? m.length : 0;
}

// An array item's length in characters (what a schema's maxLength counts too,
// give or take astral characters). Non-strings count as empty, like countWords.
function charLen(value: unknown): number {
  return typeof value === "string" ? value.length : 0;
}
const hasItemCharRules = (r: { item_min_chars?: number; item_max_chars?: number; total_min_chars?: number; total_max_chars?: number }) =>
  r.item_min_chars !== undefined || r.item_max_chars !== undefined || r.total_min_chars !== undefined || r.total_max_chars !== undefined;

interface FieldValidationRule {
  min_words?: number; max_words?: number;
  target_min_words?: number; target_max_words?: number;
  // Character-length check on a scalar field — separate from the word-count
  // rules above (a field can have either or both), for marketplace fields
  // with a hard character cap rather than a word-count contract (e.g.
  // Amazon's Item Highlight, capped at 125 characters).
  min_chars?: number; max_chars?: number;
  exact_items?: number;
  item_min_words?: number; item_max_words?: number;
  target_item_min_words?: number; target_item_max_words?: number;
  total_min_words?: number; total_max_words?: number;
  // The same three array rules in characters, for a prompt whose length
  // requirement is written in characters (an item's string length; the total
  // is the sum over the items). Words and characters can both be given: each
  // is checked on its own.
  item_min_chars?: number; item_max_chars?: number;
  total_min_chars?: number; total_max_chars?: number;
}
// Every key is a field name -> FieldValidationRule; there's no reserved
// non-field key any more (max_retries used to live here — see MAX_RETRIES
// below).
interface ValidationConfig {
  [field: string]: FieldValidationRule | undefined;
}

function fieldRules(config: ValidationConfig | undefined | null): [string, FieldValidationRule][] {
  if (!config) return [];
  return Object.entries(config) as [string, FieldValidationRule][];
}

// Bounds the retry loop — the one thing standing between "targeted retry"
// and an accidental infinite loop if a rule is simply unreachable (e.g. a
// total_min_words higher than item_max_words * exact_items can ever sum
// to). Used to be configurable per prompt via a "max_retries" key in
// the validation rules JSON; fixed at 1 for every prompt now
// instead, so it's no longer something to set (or explain) per row.
const MAX_RETRIES = 1;

interface ValidationError {
  field: string; index?: number; rule: string; expected: number; actual: number;
}
interface ValidationResult { valid: boolean; errors: ValidationError[] }

function validateListingOutput(
  parsed: Record<string, unknown>, config: ValidationConfig | undefined | null,
): ValidationResult {
  const errors: ValidationError[] = [];
  if (!config) return { valid: true, errors };

  for (const [field, rule] of fieldRules(config)) {
    const value = parsed[field];
    const isArrayRule = rule.exact_items !== undefined || rule.item_min_words !== undefined
      || rule.item_max_words !== undefined || rule.total_min_words !== undefined
      || rule.total_max_words !== undefined || hasItemCharRules(rule);

    if (isArrayRule) {
      const arr = Array.isArray(value) ? value : [];
      if (rule.exact_items !== undefined && arr.length !== rule.exact_items) {
        errors.push({ field, rule: "exact_items", expected: rule.exact_items, actual: arr.length });
      }
      let total = 0, totalChars = 0;
      arr.forEach((item, index) => {
        const n = countWords(item);
        total += n;
        if (rule.item_min_words !== undefined && n < rule.item_min_words) {
          errors.push({ field, index, rule: "item_min_words", expected: rule.item_min_words, actual: n });
        }
        if (rule.item_max_words !== undefined && n > rule.item_max_words) {
          errors.push({ field, index, rule: "item_max_words", expected: rule.item_max_words, actual: n });
        }
        const len = charLen(item);
        totalChars += len;
        if (rule.item_min_chars !== undefined && len < rule.item_min_chars) {
          errors.push({ field, index, rule: "item_min_chars", expected: rule.item_min_chars, actual: len });
        }
        if (rule.item_max_chars !== undefined && len > rule.item_max_chars) {
          errors.push({ field, index, rule: "item_max_chars", expected: rule.item_max_chars, actual: len });
        }
      });
      if (rule.total_min_words !== undefined && total < rule.total_min_words) {
        errors.push({ field, rule: "total_min_words", expected: rule.total_min_words, actual: total });
      }
      if (rule.total_max_words !== undefined && total > rule.total_max_words) {
        errors.push({ field, rule: "total_max_words", expected: rule.total_max_words, actual: total });
      }
      if (rule.total_min_chars !== undefined && totalChars < rule.total_min_chars) {
        errors.push({ field, rule: "total_min_chars", expected: rule.total_min_chars, actual: totalChars });
      }
      if (rule.total_max_chars !== undefined && totalChars > rule.total_max_chars) {
        errors.push({ field, rule: "total_max_chars", expected: rule.total_max_chars, actual: totalChars });
      }
    } else {
      if (rule.min_chars !== undefined || rule.max_chars !== undefined) {
        const len = typeof value === "string" ? value.length : String(value ?? "").length;
        if (rule.min_chars !== undefined && len < rule.min_chars) {
          errors.push({ field, rule: "min_chars", expected: rule.min_chars, actual: len });
        }
        if (rule.max_chars !== undefined && len > rule.max_chars) {
          errors.push({ field, rule: "max_chars", expected: rule.max_chars, actual: len });
        }
      }
      const n = countWords(value);
      if (rule.min_words !== undefined && n < rule.min_words) {
        errors.push({ field, rule: "min_words", expected: rule.min_words, actual: n });
      }
      if (rule.max_words !== undefined && n > rule.max_words) {
        errors.push({ field, rule: "max_words", expected: rule.max_words, actual: n });
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

// A validation failure never re-runs SELECT or the whole WRITE call — only
// the specific field (or, for an array, the specific item) that actually
// failed, so a good Title never gets rewritten because a Bullet ran short.
// Every retry message carries the same five things: the original Content
// Plan/context (via writeUserMsg, prepended), the previous failed value
// verbatim (so the model has something concrete to expand/trim rather than
// free-associating a new draft from scratch), the actual measured count,
// the hard required range, and — when configured — the target range with
// an explicit instruction to land inside it. A rewrite that only repeats
// "the previous one was short" without showing the previous text tends to
// produce another short one: the model has no anchor for how much more is
// needed, or where it's safe to add without duplicating what's already
// there — see docs/SCHEMA.md's validation_config entry for the live
// example this fixed (a 111-word product_description retried into 123, still
// short, because the first version of this function never showed the
// model its own previous draft).
async function targetedRetry(
  writePrompt: PromptCtx, writeUserMsg: string, parsed: Record<string, unknown>,
  errors: ValidationError[], config: ValidationConfig,
): Promise<Record<string, unknown>> {
  const merged: Record<string, unknown> = { ...parsed };
  const byField = new Map<string, ValidationError[]>();
  for (const e of errors) {
    if (!byField.has(e.field)) byField.set(e.field, []);
    byField.get(e.field)!.push(e);
  }

  const rangeBlock = (
    n: number, min?: number, max?: number, target?: [number | undefined, number | undefined],
    unit: "words" | "characters" = "words",
  ) => {
    const direction = min !== undefined && n < min ? "too short" : max !== undefined && n > max ? "too long" : "out of range";
    const lines = [`Currently ${n} ${unit} (${direction}).`, `Required range: ${min ?? "-"}–${max ?? "-"} ${unit}.`];
    const hasTarget = target?.[0] !== undefined || target?.[1] !== undefined;
    if (hasTarget) {
      lines.push(`Target range: ${target![0] ?? "-"}–${target![1] ?? "-"} ${unit} — aim for this range, not just the legal minimum/maximum.`);
    }
    return lines.join("\n");
  };

  const EXPAND_GUIDANCE =
    "Stay strictly within the same approved Content Plan/context above — do not introduce new facts, benefits, " +
    "use cases, or product claims. To change the length, elaborate on (or trim back) the facts already used — " +
    "what a feature is, why it matters, how it benefits the shopper, how it relates to other features — rather " +
    "than adding or removing which facts are covered.";

  for (const [field, fieldErrors] of byField) {
    const rule = config[field] as FieldValidationRule | undefined ?? {};
    const currentValue = merged[field];
    const isArrayField = Array.isArray(currentValue);
    const indices = [...new Set(fieldErrors.filter((e) => e.index !== undefined).map((e) => e.index!))];
    const hasAggregateError = fieldErrors.some((e) => e.index === undefined);

    if (isArrayField && indices.length > 0 && !hasAggregateError) {
      // Localized: rewrite only the flagged item(s), one call per item, and
      // merge each one back into its own array slot.
      const arr = [...(currentValue as unknown[])];
      for (const idx of indices) {
        const current = String(arr[idx] ?? "");
        const n = countWords(current);
        const itemChars = rule.item_min_chars !== undefined || rule.item_max_chars !== undefined;
        const itemWords = rule.item_min_words !== undefined || rule.item_max_words !== undefined
          || rule.target_item_min_words !== undefined || rule.target_item_max_words !== undefined;
        // the unit(s) the prompt's rule is written in; with no rule at all it stays the words block it always was
        const ranges = [
          ...(itemChars ? [rangeBlock(current.length, rule.item_min_chars, rule.item_max_chars, undefined, "characters")] : []),
          ...(itemWords || !itemChars ? [rangeBlock(n, rule.item_min_words, rule.item_max_words, [rule.target_item_min_words, rule.target_item_max_words])] : []),
        ].join("\n");
        const retryMsg = `${writeUserMsg}\n\n---\nVALIDATION RETRY — only ${field}[${idx + 1}] needs revision; every other item is unchanged.\n\n` +
          `Previous ${field}[${idx + 1}]:\n"${current}"\n\n` +
          `${ranges}\n\n` +
          `${EXPAND_GUIDANCE}\n\n` +
          `Return only the revised text for this one item — no labels, no quotation marks, no commentary.`;
        try {
          const text = await callLLM(writePrompt.system_prompt, retryMsg, writePrompt.model_config ?? {}, null, undefined, true);
          const cleaned = text.trim().replace(/^"|"$/g, "");
          if (cleaned) arr[idx] = cleaned;
          else console.error(`[validation-retry] ${field}[${idx}]: empty response, keeping original`);
        } catch (err) {
          console.error(`[validation-retry] ${field}[${idx}] call failed, keeping original:`, err instanceof Error ? err.message : err);
        }
      }
      merged[field] = arr;
    } else if (isArrayField) {
      // Not localizable to one item (wrong item count, or a total-words
      // rule that spans the whole array) — regenerate the whole array
      // together, still without re-running SELECT or the rest of WRITE.
      // The current items are shown so the model edits/expands what's
      // there instead of inventing a fresh set of five.
      const currentArr = currentValue as unknown[];
      const exact = rule.exact_items ?? currentArr.length;
      const total = currentArr.reduce((sum, item) => sum + countWords(item), 0);
      const totalChars = currentArr.reduce((sum, item) => sum + charLen(item), 0);
      const usesChars = hasItemCharRules(rule);
      const usesWords = rule.item_min_words !== undefined || rule.item_max_words !== undefined
        || rule.total_min_words !== undefined || rule.total_max_words !== undefined;
      const schema = {
        type: "object",
        properties: { [field]: { type: "array", items: { type: "string" }, minItems: exact, maxItems: exact } },
        required: [field],
        additionalProperties: false,
      };
      const errSummary = fieldErrors.map((e) => `${e.rule}: expected ${e.expected}, got ${e.actual}`).join("; ");
      const currentList = currentArr.map((item, i) => `${i + 1}. "${String(item)}"`).join("\n");
      const totalTarget = rule.target_item_min_words !== undefined || rule.target_item_max_words !== undefined
        ? `Target per item: ${rule.target_item_min_words ?? "-"}–${rule.target_item_max_words ?? "-"} words.`
        : "";
      const retryMsg = `${writeUserMsg}\n\n---\nVALIDATION RETRY — ${field} did not meet requirements (${errSummary}).\n\n` +
        `Previous ${field} (${usesChars ? `${totalChars} characters / ` : ""}${total} words total across ${currentArr.length} item(s)):\n${currentList}\n\n` +
        `Required: ${[
          `exactly ${exact} items`,
          ...(usesChars ? [`${rule.item_min_chars ?? "-"}–${rule.item_max_chars ?? "-"} characters each`, `${rule.total_min_chars ?? "-"}–${rule.total_max_chars ?? "-"} characters total`] : []),
          ...(usesWords || !usesChars ? [`${rule.item_min_words ?? "-"}–${rule.item_max_words ?? "-"} words each`, `${rule.total_min_words ?? "-"}–${rule.total_max_words ?? "-"} words total`] : []),
        ].join(", ")}. ${totalTarget}\n\n` +
        `${EXPAND_GUIDANCE}\n\n` +
        `Rewrite the full ${field} array. Return only JSON matching the schema.`;
      try {
        const raw = await callLLM(
          writePrompt.system_prompt, retryMsg,
          { ...(writePrompt.model_config ?? {}), response_format: "json_schema", schema_name: `${field}_retry` },
          schema,
        );
        const result = extractJson(raw);
        if (result && Array.isArray(result[field])) merged[field] = result[field];
        else console.error(`[validation-retry] ${field}: response did not parse to an array, keeping original`, raw.slice(0, 500));
      } catch (err) {
        console.error(`[validation-retry] ${field} call failed, keeping original:`, err instanceof Error ? err.message : err);
      }
    } else {
      // Scalar field — rewrite it whole, as plain text.
      const current = String(currentValue ?? "");
      const usesChars = rule.min_chars !== undefined || rule.max_chars !== undefined;
      const n = usesChars ? current.length : countWords(current);
      const retryMsg = `${writeUserMsg}\n\n---\nVALIDATION RETRY — only ${field} needs revision; every other field is unchanged.\n\n` +
        `Previous ${field}:\n"${current}"\n\n` +
        (usesChars
          ? `${rangeBlock(n, rule.min_chars, rule.max_chars, undefined, "characters")}\n\n`
          : `${rangeBlock(n, rule.min_words, rule.max_words, [rule.target_min_words, rule.target_max_words])}\n\n`) +
        `${EXPAND_GUIDANCE}\n\n` +
        `Return only the revised ${field} as plain text — no labels, no quotation marks, no commentary.`;
      try {
        const text = await callLLM(writePrompt.system_prompt, retryMsg, writePrompt.model_config ?? {}, null, undefined, true);
        const cleaned = text.trim().replace(/^"|"$/g, "");
        if (cleaned) merged[field] = cleaned;
        else console.error(`[validation-retry] ${field}: empty response, keeping original`);
      } catch (err) {
        console.error(`[validation-retry] ${field} call failed, keeping original:`, err instanceof Error ? err.message : err);
      }
    }
  }
  return merged;
}

// Trace shape saved to ai_responses.last_validation — retries makes "did
// this actually get a second attempt" answerable without re-deriving it
// from anything else.
interface ValidationTrace {
  valid: boolean; errors: ValidationError[]; retries: number;
}

// The one loop that can call targetedRetry more than once. Bounded by the
// fixed MAX_RETRIES above, not anything per-prompt — there is no path that
// re-checks without incrementing retries first, so this always terminates
// in at most MAX_RETRIES+1 validation passes regardless of how the model
// responds.
// Secret WORD_VALIDATION=0 switches the word/character-count check (and its retries) off for every
// prompt; anything else (or unset) leaves it on.
const WORD_VALIDATION = Deno.env.get("WORD_VALIDATION") !== "0";

async function runValidationWithRetries(
  writePrompt: PromptCtx, writeUserMsg: string, parsed: Record<string, unknown>,
): Promise<{ parsed: Record<string, unknown>; trace: ValidationTrace }> {
  if (!WORD_VALIDATION) return { parsed, trace: { valid: true, errors: [], retries: 0 } };
  const config = writePrompt.validation_config ?? {};
  let current = parsed;
  let validation = validateListingOutput(current, config);
  let retries = 0;
  while (!validation.valid && retries < MAX_RETRIES) {
    current = await targetedRetry(writePrompt, writeUserMsg, current, validation.errors, config);
    retries++;
    validation = validateListingOutput(current, config);
  }
  return { parsed: current, trace: { valid: validation.valid, errors: validation.errors, retries } };
}

// -------------------------------------------------------------
// Kick off (or continue) background work for one batch.
// waitUntil keeps the instance alive long enough for the request to leave;
// the response is deliberately not awaited so "start" can return at once.
// -------------------------------------------------------------
function spawnRound(
  batchId: string, marketplace: string, chain: number, createdBy: string,
  extra: { lease?: string | null; errs?: number; delayMs?: number } = {},
) {
  if (chain >= MAX_CHAIN) return;
  const send = () => fetch(`${SB_URL}/functions/v1/listing-api`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "process",
      batch_id: batchId,
      marketplace,
      chain: chain + 1,
      created_by: createdBy,
      // The chain's lease token (sql/116) and how many rounds in a row have failed.
      lease: extra.lease ?? null,
      errs: extra.errs ?? 0,
      // Read from this function's own environment, never from the browser.
      passcode: APP_PASSCODE,
    }),
  }).catch(() => {
    // A dropped chain is not data loss. The batch is still PENDING in
    // Supabase; the page's stall check (action "resume_chain") or pressing
    // Generate again resumes exactly where it stopped.
  });
  const req = extra.delayMs ? new Promise((r) => setTimeout(r, extra.delayMs)).then(send) : send();
  // @ts-ignore EdgeRuntime is provided by the Supabase runtime
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(req);
}

// -------------------------------------------------------------
// action: start
// -------------------------------------------------------------
async function handleStart(payload: StartPayload) {
  const marketplace = String(payload.marketplace ?? "").trim();
  const createdBy = String(payload.created_by ?? "").trim();
  if (!marketplace) {
    return json({ error: "Marketplace is required." }, 400);
  }

  // No test marketplaces: a batch runs under one of the known marketplaces (the fixed ones plus Wholesale), nothing typed freely.
  if (!(marketplace in MARKETPLACE_CODE) && !PERMANENT_MARKETPLACES.includes(marketplace)) {
    return json({
      error: `"${marketplace}" is not a marketplace. Choose one of: ${[...Object.keys(MARKETPLACE_CODE), ...PERMANENT_MARKETPLACES].join(", ")}.`,
    }, 400);
  }

  const mpCode = resolveMarketplaceCode(marketplace);
  if (!(marketplace in MARKETPLACE_CODE)) {
    // A permanent custom marketplace (Wholesale): make sure its row exists in Supabase.
    await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace });
  }

  // Normalise here rather than trusting the browser: split on any common
  // separator, trim, drop blanks, de-duplicate.
  const raw = Array.isArray(payload.model_numbers)
    ? payload.model_numbers.join("\n")
    : String(payload.model_numbers ?? "");
  const models = [...new Set(raw.split(/[\n,;\t]/).map((s) => s.trim()).filter(Boolean))];

  if (models.length === 0) {
    return json({ error: "No model numbers provided. Enter one per line." }, 400);
  }
  if (models.length > MAX_MODELS_PER_BATCH) {
    return json({
      error: `${models.length} model numbers is over the ${MAX_MODELS_PER_BATCH} limit for one batch. Split them into smaller batches.`,
    }, 400);
  }

  const batchCode = `${batchCodePrefix(marketplace)}-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${
    Math.random().toString(36).slice(2, 6)
  }`;

  // Supabase owns the batch. This also snapshots the model list, so nothing
  // downstream depends on the browser staying unchanged.
  const batchId: string = await rpc("wf2_prepare_batch", {
    p_batch_code: batchCode,
    p_marketplace_code: mpCode,
    p_model_numbers: models,
  });
  // Who started it (sql/148): the review table filters batches by this. A failure here never blocks the batch.
  if (createdBy) {
    try {
      await sbTable(`batches?id=eq.${batchId}`, { method: "PATCH", body: JSON.stringify({ created_by_name: createdBy }), prefer: "return=minimal" });
    } catch (err) { console.warn("could not record the batch creator:", err); }
  }

  // Models that are the same product in different colors share one generated copy
  // (sql/114): the first is generated normally, the rest are adapted from it. On by
  // default; the form can switch it off. A failure here only means everything is
  // generated one by one, as before.
  let colorFollowers: unknown = null;
  if (payload.color_followers !== false) {
    try {
      colorFollowers = await rpc("wf2_link_color_followers", { p_batch_id: batchId });
    } catch (err) {
      console.error("[color-followers] linking failed:", err instanceof Error ? err.message : err);
    }
  }

  spawnRound(batchId, marketplace, 0, createdBy);

  return json({
    batch_id: batchId,
    batch_code: batchCode,
    accepted: models.length,
    color_followers: colorFollowers,
    status: "queued",
  });
}

// -------------------------------------------------------------
// Color-variant followers (sql/114)
//
// A follower is the same product as an already generated model, in another color. It
// does not run Call 1 / Call 2. One call takes the approved copy of that model plus
// this model's own facts and returns the same copy with only the color-dependent
// wording changed. The copy goes through the same length validation as any other
// result. If the call fails the follower goes back to the normal path.
// -------------------------------------------------------------
const COLOR_ADAPT_SYSTEM = `You adapt an approved product listing to a color variant of the same product.

You receive (1) the approved listing for model A and (2) the facts for model B, the same product in a different color. Return the listing for model B as JSON in exactly the same structure as the approved listing.

Rules:
- Keep everything that does not depend on color exactly as it is: sentence structure, order, tone, length, product type, features, dimensions and claims. Do not rewrite for variety.
- Change only wording that names or implies model A's color, finish or tone: color names, finish names, color-based descriptions (for example "warm walnut tones", "a dark frame") and any style claim that holds only for that color. Replace it with model B's color, using the color wording in model B's facts.
- Do not add finish details, textures or style claims that model B's facts do not support. If a sentence is built around model A's color and cannot be reworded for model B without inventing detail, restate it around a fact that model B's facts do support.
- If model B's facts differ from the approved listing in anything other than color (material, size, features), follow model B's facts.
- Never mention model A, its color, or that this is a variant. Keep the number of items and the length of each text close to the approved listing.`;

function followerFactsText(item: ItemCtx): string {
  const facts = item.select_prompt ? item.select_facts : item.facts;
  const attrs = item.select_prompt ? item.select_attributes : item.attributes;
  const lines: string[] = [];
  for (const [k, v] of Object.entries(facts ?? {})) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      lines.push(`${k}:\n${v.map((x) => `  - ${x}`).join("\n")}`);
    } else {
      lines.push(`${k}: ${v}`);
    }
  }
  const attrText = Object.entries(attrs ?? {}).map(([k, a]) => `${k}: ${a.v ?? a.n ?? ""}${a.u ? " " + a.u : ""}`).join("; ");
  if (attrText) lines.push(`attributes: ${attrText}`);
  return lines.join("\n");
}

// The picked "color" attribute (Wholesale) names the product's color, so a follower needs
// its own. Same allowed values as Call 1's schema; anything else in the plan is kept.
async function adaptPlanColor(item: ItemCtx, plan: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out = JSON.parse(JSON.stringify(plan)) as Record<string, unknown>;
  const attrs = out.attributes as Record<string, unknown> | undefined;
  const sel = item.select_prompt;
  if (!attrs || !Array.isArray(attrs.color) || !sel) return out;
  // deno-lint-ignore no-explicit-any
  const colorSchema = (sel.output_schema as any)?.properties?.attributes?.properties?.color;
  if (!colorSchema) return out;
  const own = item.follows?.own_color ?? "";
  const schema = { type: "object", properties: { color: colorSchema }, required: ["color"], additionalProperties: false };
  const from = item.follows?.color ?? "";
  const msg = `The same product in color "${from}" was tagged with these color filter values: ${JSON.stringify(attrs.color)}.\n` +
    `Tag this product, which comes in color "${own}", the same way: replace the value that came from the "${from}" color with the value for "${own}", ` +
    `and keep values that come from parts whose color does not change (for example legs or hardware).\n` +
    `Choose only from the allowed values; if the new color has no matching value, leave that value out.`;
  try {
    const raw = await callLLM(
      "You choose product color filter values from a fixed list.", msg,
      { ...(sel.model_config ?? {}), response_format: "json_schema", schema_name: "color_pick" }, schema,
    );
    const r = extractJson(raw);
    if (r && Array.isArray(r.color)) attrs.color = r.color;
  } catch (err) {
    console.error("[color-followers] color attribute pick failed, keeping the primary's:", err instanceof Error ? err.message : err);
  }
  return out;
}

// A strict JSON schema with the keys and shapes of an approved listing (strings, lists of strings, nested objects): what a
// color-variant follower of a field-by-field scope must return.
function schemaFromCopy(copy: unknown): Record<string, unknown> {
  const of = (v: unknown): Record<string, unknown> => {
    if (Array.isArray(v)) return { type: "array", items: v.length && typeof v[0] === "object" && v[0] !== null ? of(v[0]) : { type: "string" } };
    if (v && typeof v === "object") {
      const keys = Object.keys(v as Record<string, unknown>);
      return {
        type: "object", additionalProperties: false, required: keys,
        properties: Object.fromEntries(keys.map((k) => [k, of((v as Record<string, unknown>)[k])])),
      };
    }
    return { type: "string" };
  };
  return of(copy && typeof copy === "object" ? copy : {});
}

async function processFollower(
  item: ItemCtx,
): Promise<"generated" | "failed" | "released"> {
  const f = item.follows!;
  const release = async (why: string) => {
    await rpc("wf2_unlink_follower", { p_batch_item_id: item.batch_item_id, p_reason: why });
    return "released" as const;
  };
  const hasFacts = item.select_prompt ? item.select_has_required_facts !== false : item.has_required_facts;
  if (!f.copy || !f.color || !f.own_color || !hasFacts) return await release("missing source data");

  const userMsg =
    `APPROVED LISTING (model A: ${f.model_number}, color: ${f.color}):\n${JSON.stringify(f.copy, null, 2)}\n\n` +
    `MODEL B (${item.model_number}), color: ${f.own_color}\nFacts for model B:\n${followerFactsText(item)}\n\n` +
    `Return the listing for model B.`;

  // An item written field by field has no Prompt Manager prompt (write_prompt is null, sql/177): its call is built from the
  // approved copy itself - same keys, same shapes.
  const wp = item.write_prompt ?? null;
  const callConfig = wp ? (wp.model_config ?? {}) : fieldModelConfig("gpt-6-luna", 10000, "color_variant");
  const outcome = await callLLMWithRetries(
    COLOR_ADAPT_SYSTEM, userMsg, callConfig, wp ? wp.output_schema : schemaFromCopy(f.copy),
  );
  let parsed = outcome.parsed;
  if (!parsed) return await release("adaptation call failed");

  const outcome2 = wp ? await runValidationWithRetries(wp, userMsg, parsed) : { parsed, trace: { valid: true, errors: [], retries: 0 } as ValidationTrace };
  parsed = outcome2.parsed;
  const validation = outcome2.trace;

  const plan = f.plan ? await adaptPlanColor(item, f.plan) : null;
  await rpc("wf2_write_result", {
    p_batch_item_id: item.batch_item_id,
    p_raw_text: outcome.raw,
    p_parsed: parsed,
    p_sent_system: COLOR_ADAPT_SYSTEM,
    p_sent_user: userMsg,
    p_prompt_version_id: wp?.prompt_version_id ?? null,
    ...(plan && item.select_prompt ? {
      p_selection_prompt_version_id: item.select_prompt.prompt_version_id,
      p_selection_raw: `(copied from ${f.model_number}; color attribute re-picked for ${f.own_color})`,
      p_selection_parsed: plan,
    } : {}),
    p_validation: validation,
    p_model_config: wp ? (wp.model_config ?? {}) : { mode: "fields", color_variant: true, model: callConfig.model },
  });
  await rpc("wf2_note_follower", {
    p_batch_item_id: item.batch_item_id,
    p_info: { model_number: f.model_number, from_color: f.color, to_color: f.own_color },
  });

  return "generated";
}

// -------------------------------------------------------------
// One round, with the chain's safety net around it.
//   * Lease (sql/116): only one chain works a batch at a time, so a restart can never make
//     two chains write the same model twice. A round that finds another chain alive stops
//     quietly. If sql/116 is not applied yet the round just runs, as it always did.
//   * A round that throws is retried by starting the next one (after a short wait); the error
//     is written to batches.summary. After MAX_ROUND_ERRORS in a row the chain stops, the
//     batch stays PENDING and can be restarted.
// -------------------------------------------------------------
async function guardedProcess(payload: ProcessPayload): Promise<Response> {
  const batchId = String(payload.batch_id);
  const chain = Number(payload.chain ?? 0);
  const errs = Number(payload.errs ?? 0);
  const token = payload.lease || crypto.randomUUID();
  let leased = true;
  try {
    leased = Boolean(await rpc("wf2_acquire_lease", { p_batch_id: batchId, p_token: token, p_seconds: LEASE_SECONDS }));
  } catch { /* sql/116 not applied: no lease, same behavior as before */ }
  if (!leased) return json({ batch_id: batchId, chain, skipped: "another chain is already working this batch" });
  payload.lease = token;

  const note = (message: string, streak: number, gaveUp: boolean) =>
    rpc("wf2_note_chain_error", { p_batch_id: batchId, p_message: message, p_streak: streak, p_gave_up: gaveUp })
      .catch(() => { /* recording the error must never be what stops the chain */ });
  const marketplace = String(payload.marketplace ?? "Wayfair");
  const createdBy = String(payload.created_by ?? "").trim();

  try {
    const res = await handleProcess(payload);
    if (errs > 0) await rpc("wf2_clear_chain_error", { p_batch_id: batchId }).catch(() => {});
    // Finished: give the batch back. (A round that spawned a successor keeps the lease for it.)
    const body = await res.clone().json().catch(() => null);
    if (body?.done) await rpc("wf2_release_lease", { p_batch_id: batchId, p_token: token }).catch(() => {});
    return res;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const streak = errs + 1;
    const giveUp = streak >= MAX_ROUND_ERRORS || chain >= MAX_CHAIN;
    await note(message, streak, giveUp);
    if (giveUp) {
      await rpc("wf2_release_lease", { p_batch_id: batchId, p_token: token }).catch(() => {});
    } else {
      spawnRound(batchId, marketplace, chain, createdBy,
        { lease: token, errs: streak, delayMs: Math.min(streak * 4000, 20000) });
    }
    return json({ batch_id: batchId, chain, error: message, retrying: !giveUp, errors_in_a_row: streak }, 500);
  }
}

// -------------------------------------------------------------
// action: resume_chain  (the page found a batch that stopped moving)
// Starts a fresh chain, but only if nothing is pending-and-running: the lease refuses it
// while a live chain holds the batch, so pressing it on a healthy batch does nothing.
// -------------------------------------------------------------
async function handleResumeChain(payload: Record<string, unknown>) {
  const batchId = String(payload.batch_id);
  const st = await rpc("wf2_batch_status", { p_batch_id: batchId });
  if (!st) return json({ resumed: false, reason: "No such batch." }, 404);
  if (Number(st.pending) === 0) return json({ resumed: false, reason: "Nothing is waiting in this batch." });
  const rows = await sbTable(`batches?id=eq.${batchId}&select=marketplace_id`) as { marketplace_id: string }[];
  const mp = rows?.[0]?.marketplace_id
    ? await sbTable(`marketplaces?id=eq.${rows[0].marketplace_id}&select=marketplace_name`) as { marketplace_name: string }[]
    : [];
  const marketplace = mp?.[0]?.marketplace_name;
  if (!marketplace) return json({ resumed: false, reason: "The batch's marketplace could not be found." }, 404);
  const token = crypto.randomUUID();
  let leased: boolean;
  try {
    leased = Boolean(await rpc("wf2_acquire_lease", { p_batch_id: batchId, p_token: token, p_seconds: LEASE_SECONDS }));
  } catch {
    return json({ resumed: false, reason: "Restarting needs sql/116 (batch lease) applied first." }, 409);
  }
  if (!leased) return json({ resumed: false, reason: "A chain is still working this batch." });
  await rpc("wf2_clear_chain_error", { p_batch_id: batchId }).catch(() => {});
  spawnRound(batchId, marketplace, 0, String(payload.created_by ?? ""), { lease: token });
  return json({ resumed: true, pending: Number(st.pending) });
}

// Photos come from R2 (see sql/119): the model's own photo, one per model. A set that has its own photo sends only that;
// a set without one sends its pieces' photos instead (wf2_next_items returns them), at most MAX_PIECE_PHOTOS.
const MAX_PIECE_PHOTOS = 4;
function attachPhotos(item: ItemCtx): ItemCtx {
  const urls: string[] = [], labels: string[] = [];
  if (item.photo_key) { urls.push(r2ResizeUrl(item.photo_key)); labels.push(`${item.model_number} (the product itself)`); }
  else {
    for (const c of (item.component_photos ?? []).slice(0, MAX_PIECE_PHOTOS)) {
      urls.push(r2ResizeUrl(c.key));
      const name = String(c.description ?? "").replace(/^\s*\(\d+(?:\/\d+)?\)\s*/, "").trim();
      labels.push(`${c.model_number}${name ? " " + name : ""} (one piece of the set${c.quantity && c.quantity > 1 ? ", x" + c.quantity : ""})`);
    }
  }
  item.image_url = urls[0] ?? null;
  item.image_urls = urls;
  item.photo_labels = labels;
  return item;
}
async function nextItems(args: Record<string, unknown>, marketplace = ""): Promise<ItemCtx[]> {
  const items = await rpc("wf2_next_items", args) as ItemCtx[];
  return (items ?? []).map(attachPhotos);
}
// With more than one photo the model needs to know which is which.
function withPhotoLabels(msg: string, item: ItemCtx): string {
  const labels = item.photo_labels ?? [];
  if (labels.length < 2) return msg;
  return `${msg}\n\nAttached product photos, in order:\n${labels.map((l, i) => `${i + 1}. ${l}`).join("\n")}`;
}

// -------------------------------------------------------------
// Per-field prompts (sql/137, 141, 142): Marketplace → Category → Item type → Field.
// A scope switched on with use_field_prompts writes every output field on its own. Each field picks:
//   mode 'plan'    2 calls: its OWN Call 1 (plan_* settings) makes a content plan, then Call 2 writes from it
//   mode 'direct'  1 call: writes straight from the product facts
// No plan is shared between fields. Fields run in parallel; a field's two calls run in order.
// Every call is built from modules: selection rules (marketplace) lead each call that reads the facts, brand
// voice (marketplace) each writing call, the category preference JSON goes into every call's input. '*' holds
// what every field of a cell shares (system_prompt / plan_system_prompt: the set rules on set cells) and
// defaults for any other key.
// A field with plan_record = true (Wholesale's attributes + review flags) is not copy: its JSON goes into
// the stored plan record (last_selection_parsed) at the top level, where the exports already read it.
// The copy is merged into the same parsed object the one-call path writes, so everything downstream
// stays the same.
// -------------------------------------------------------------
// deno-lint-ignore no-explicit-any
type FieldSettings = Record<string, any>;
interface FieldCtx {
  category: string | null;
  item_type: string | null;
  config: { fields: Record<string, FieldSettings>; sources: Record<string, Record<string, string>> };
  facts: Record<string, unknown>;
  attributes: Record<string, { v?: string; n?: number; u?: string }>;
  brand_voice?: string | null;                              // sql/138, 142: first in each writing call's system prompt
  selection_rules?: string | null;                          // sql/142: first in each call that reads the facts
  taxonomy_preference?: Record<string, unknown> | null;     // sql/138, 142: attached to every call's input
  rules_version?: Record<string, number>;                   // sql/145: published version per scope this round used
}

// The category preference JSON as the last block of a call's system prompt (empty when there is none).
function categoryPreferenceText(fc: FieldCtx): string {
  if (!fc.taxonomy_preference) return "";
  return `## Category preferences\n\nUse a point or keyword only when the product info confirms it.\n\n\`\`\`json\n${JSON.stringify(fc.taxonomy_preference, null, 2)}\n\`\`\``;
}

// Bullet count from the `items` setting: 5 = exactly 5, "4-6" = a range, empty = the model decides.
function parseItemRange(v: unknown): { min?: number; max?: number } {
  if (typeof v === "number" && v > 0) return { min: v, max: v };
  const t = String(v ?? "").trim();
  let m = t.match(/^(\d+)$/);
  if (m && Number(m[1]) > 0) return { min: Number(m[1]), max: Number(m[1]) };
  m = t.match(/^(\d*)\s*[-–~]\s*(\d*)$/);
  if (m && (m[1] || m[2])) return { min: m[1] ? Number(m[1]) : undefined, max: m[2] ? Number(m[2]) : undefined };
  return {};
}

async function loadFieldContext(batchId: string, items: ItemCtx[]): Promise<Map<string, FieldCtx>> {
  if (!items.length) return new Map();
  const r = await rpc("wf2_field_context", { p_batch_id: batchId, p_item_ids: items.map((i) => i.batch_item_id) });
  const map = new Map(Object.entries((r ?? {}) as Record<string, FieldCtx>));
  if (map.size) {
    // sql/145: the published version of every scope (each marketplace and 'shared') this round used
    const rulesVersions = (await rpc("field_rules_versions", {})) as Record<string, number>;
    for (const fc of map.values()) fc.rules_version = rulesVersions;
  }
  return map;
}

const FIELD_ORDER = ["product_name", "item_highlight", "product_description", "feature_bullets"];
const STAR_ONLY = ["system_prompt", "plan_system_prompt", "use_field_prompts", "brand_voice", "selection_rules", "rules_from"];
const joinText = (...xs: unknown[]) => xs.map((x) => String(x ?? "").trim()).filter(Boolean).join("\n\n");

// Every enabled field after inheritance with the '*' defaults applied. The texts each call is built from
// (see runField):
//   Call 1        '*'.plan_system_prompt (set rules) + the field's plan_system_prompt + selection rules + category preference
//   Call 2        '*'.system_prompt (set copy rules) + the field's system_prompt + brand voice + category preference
//   direct call   same as Call 2 (no selection rules)
// use_shared_rules = false leaves out the brand voice and the '*' texts (the selection rules stay).
function fieldList(cfg: FieldCtx["config"]): [string, FieldSettings][] {
  const all = cfg.fields ?? {};
  const star = all["*"] ?? {};
  const starDefaults = Object.fromEntries(Object.entries(star).filter(([k]) => !STAR_ONLY.includes(k)));
  const out: [string, FieldSettings][] = [];
  for (const [name, s] of Object.entries(all)) {
    if (name === "*" || name === "plan") continue;
    const eff: FieldSettings = { ...starDefaults, ...s };
    if (eff.enabled === false) continue;
    eff.star_system_prompt = star.system_prompt ?? "";
    eff.star_plan_system_prompt = star.plan_system_prompt ?? "";
    out.push([name, eff]);
  }
  const rank = (n: string) => (FIELD_ORDER.indexOf(n) + 1 || 99);
  return out.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

const isFilled = (v: unknown) =>
  v !== null && v !== undefined && v !== "" &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
// "features" was renamed "bullet_points" (sql/185): a list that still says either name finds the value under either.
const FACT_ALT: Record<string, string> = { features: "bullet_points", bullet_points: "features" };
function factKey<T>(src: Record<string, T>, k: string): string | null {
  if (isFilled(src[k])) return k;
  return FACT_ALT[k] && isFilled(src[FACT_ALT[k]]) ? FACT_ALT[k] : null;
}
function pickKeys<T>(src: Record<string, T>, keys: unknown): Record<string, T> {
  const list = Array.isArray(keys) ? keys.map(String) : [];
  const out: Record<string, T> = {};
  for (const k of list) {
    const from = factKey(src, k);
    if (from) out[k === "features" ? "bullet_points" : k] = src[from];
  }
  return out;
}
function hasAnyRequired(fc: FieldCtx, keys: unknown): boolean {
  const list = Array.isArray(keys) ? keys.map(String) : [];
  return list.length === 0 || list.some((k) => factKey(fc.facts, k) !== null || isFilled(fc.attributes[k]));
}
function fieldModelConfig(model: unknown, maxTokens: unknown, schemaName: string): PromptModelConfig {
  return {
    provider: "openai",
    model: String(model || "gpt-6-luna"),
    max_completion_tokens: Number(maxTokens) || 10000,
    response_format: "json_schema",
    schema_name: schemaName,
  };
}

// The tiny template language of a field's `assembly` (e.g. the description's HTML):
//   {{path}}                          value at path (value, plan.x.y, plans.<field>.x, fields.name, facts.name), HTML-escaped
//   {{path|label}} / {{path|after_label}}   the part before / after the first ":" of a "Benefit: fact" line
//   {{path|lookup:name}}              lookups[name][value]
//   {{#each path}}...{{.}}...{{/each}}   once per list item ({{.}} = the item, filters work on it too)
//   {{#if path}}...{{/if}}            only when the value is filled
// Blocks do not nest inside a block of the same kind.
function fieldAssemble(tpl: string, ctx: Record<string, unknown>, lookups: Record<string, Record<string, string>>): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const get = (path: string, item: unknown): unknown => {
    if (path === ".") return item;
    return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), ctx);
  };
  const filter = (v: unknown, f: string | undefined): string => {
    const s = v === null || v === undefined ? "" : Array.isArray(v) ? v.join("; ") : String(v);
    if (!f) return s;
    const colon = s.indexOf(":");
    if (f === "label") return colon >= 0 ? s.slice(0, colon).trim() : s;
    if (f === "after_label") return colon >= 0 ? s.slice(colon + 1).trim() : s;
    if (f.startsWith("lookup:")) return lookups[f.slice(7)]?.[s] ?? s;
    return s;
  };
  const vars = (text: string, item?: unknown) =>
    text.replace(/\{\{\s*([\w.]+|\.)\s*(?:\|\s*([\w:]+)\s*)?\}\}/g, (_m, p: string, f?: string) => esc(filter(get(p, item), f)));
  let out = tpl.replace(/\{\{#each\s+([\w.]+)\s*\}\}([\s\S]*?)\{\{\/each\}\}/g, (_m, p: string, body: string) => {
    const list = get(p, undefined);
    return Array.isArray(list) ? list.map((it) => vars(body, it)).join("") : "";
  });
  out = out.replace(/\{\{#if\s+([\w.]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_m, p: string, body: string) => (isFilled(get(p, undefined)) ? body : ""));
  return vars(out);
}

interface FieldResult {
  name: string; s: FieldSettings; value?: unknown; trace?: ValidationTrace; error?: string;
  raw: string; system: string; user: string; model: string;
  plan?: Record<string, unknown> | null; planRaw?: string; planSystem?: string; planUser?: string; planModel?: string;
}

// The JSON schema of what a writing call returns: { <field>: text | list | object }.
function fieldOutputSchema(name: string, s: FieldSettings): Record<string, unknown> {
  if (s.output === "object" && s.output_schema && typeof s.output_schema === "object") return s.output_schema;
  const r = parseItemRange(s.items);
  return {
    type: "object",
    properties: { [name]: s.output === "list" ? { type: "array", items: { type: "string" }, ...(r.min ? { minItems: r.min } : {}), ...(r.max ? { maxItems: r.max } : {}) } : { type: "string" } },
    required: [name], additionalProperties: false,
  };
}

// The user message of a field's calls is not a template any more (the old plan_user_template / user_template settings are
// ignored). Call 1 and a 1-call field are sent exactly the Facts and Attributes ticked under "which data to read", as
// "name: value" lines and nothing else; Call 2 of a 2-call field is sent exactly its plan. null = nothing to send.
function dataMessage(facts: Record<string, unknown>, attrs: Record<string, { v?: string; n?: number; u?: string }>): string | null {
  const one = (k: string, v: unknown): string => {
    if (Array.isArray(v)) return `${k}:\n` + v.map((x) => `- ${isPlainObject(x) ? JSON.stringify(x) : x}`).join("\n");
    if (isPlainObject(v)) return `${k}:\n${JSON.stringify(v, null, 2)}`;
    const str = String(v);
    return str.includes("\n") ? `${k}:\n${str}` : `${k}: ${str}`;
  };
  const f = Object.entries(facts).filter(([, v]) => isFilled(v)).map(([k, v]) => one(k, v));
  const a = Object.entries(attrs).map(([k, x]) => `${k}: ${x.v ?? x.n ?? ""}${x.u ? " " + x.u : ""}`);
  if (!f.length && !a.length) return null;
  return [f.join("\n"), a.join("\n")].filter(Boolean).join("\n\n");
}
const NO_DATA = "no Facts / Attributes ticked under \"which data to read\" (or this product has none of them), so nothing would be sent";

// One field: its own Call 1 (mode 'plan'), then the call that writes it.
// hint (review table, Regenerate): what a reviewer asked to change; goes at the end of every call's input.
async function runField(item: ItemCtx, fc: FieldCtx, name: string, s: FieldSettings, hint = ""): Promise<FieldResult> {
  const base = { name, s, raw: "", system: "", user: "", model: "" };
  const withHint = (msg: string) => hint.trim()
    ? `${msg}\n\n## Reviewer notes\n\nApply these changes. Keep every rule above and use only facts the product info confirms.\n\n${hint.trim()}`
    : msg;
  const prefs = s.taxonomy_preference !== false;
  const shared = s.use_shared_rules !== false;
  const label = String(s.label ?? name.replace(/_/g, " "));
  const twoCalls = (s.mode ?? "plan") === "plan";
  // Order of every system prompt: this field's instruction, selection rules (Call 1 of a 2-call field only),
  // brand voice (writing calls), category preference. Each call says which part it is for.
  const planLine = `Plan only the ${label}.`;
  const writeLine = s.plan_record === true ? "" : `Write only the ${label}.`;
  const prefText = prefs ? categoryPreferenceText(fc) : "";
  const planSystem = joinText(shared ? s.star_plan_system_prompt : "", s.plan_system_prompt, planLine, fc.selection_rules, prefText);
  const system = joinText(shared ? s.star_system_prompt : "", s.system_prompt, writeLine, shared ? fc.brand_voice : "", prefText);
  let plan: Record<string, unknown> | null = null;
  let planInfo: Partial<FieldResult> = {};

  if (twoCalls) {
    if (!String(s.plan_system_prompt ?? "").trim()) return { ...base, error: "2-call mode but no Call 1 prompt for this field" };
    if (!hasAnyRequired(fc, s.plan_required_any_of)) return { ...base, error: "required facts for Call 1 are empty" };
    const attempts = Number(s.plan_image_attempts ?? 1);
    const alwaysPhoto = PHOTO_REQUIRED && attempts >= 2;
    if (alwaysPhoto && (item.image_urls ?? []).length === 0) return { ...base, error: "no product photo in R2 and Call 1 photo is Always attach" };
    const planUserBase = dataMessage(pickKeys(fc.facts, s.plan_facts), pickKeys(fc.attributes, s.plan_attributes));
    if (!planUserBase) return { ...base, error: `Call 1: ${NO_DATA}` };
    const planUser = withHint(withPhotoLabels(planUserBase, item));
    const mc = fieldModelConfig(s.plan_model || "gpt-6.1-terra", s.plan_max_completion_tokens, `${name}_plan`);
    const out = await callLLMWithRetries(planSystem, planUser, mc, s.plan_output_schema ?? {},
      attempts > 0 ? item.image_urls ?? [] : [], attempts, alwaysPhoto);
    plan = out.parsed;
    planInfo = { planRaw: out.raw, planSystem, planUser, planModel: mc.model, plan };
    if (!plan) return { ...base, ...planInfo, error: "Call 1 response could not be read as JSON" };
  }

  const mc = fieldModelConfig(s.model, s.max_completion_tokens, name);
  let user: string, images: string[] = [], attempts = 0;
  if (plan) {
    const keys = Array.isArray(s.plan_keys) && s.plan_keys.length ? s.plan_keys.map(String) : null;
    const slice = keys ? Object.fromEntries(keys.filter((k: string) => k in plan!).map((k: string) => [k, plan![k]])) : plan;
    user = withHint(JSON.stringify(slice, null, 2));
  } else {
    if (!hasAnyRequired(fc, s.required_any_of)) return { ...base, error: "required facts are empty" };
    const own = dataMessage(pickKeys(fc.facts, s.facts), pickKeys(fc.attributes, s.attributes));
    if (!own) return { ...base, error: `1-call field: ${NO_DATA}` };
    user = withHint(withPhotoLabels(own, item));
    attempts = Number(s.image_attempts ?? 0);
    images = attempts > 0 ? item.image_urls ?? [] : [];
  }
  const out = await callLLMWithRetries(system, user, mc, fieldOutputSchema(name, s), images, attempts);
  const info = { ...base, ...planInfo, raw: out.raw, system, user, model: mc.model! };
  if (!out.parsed) return { ...info, error: "response could not be read" };
  if (s.output === "object") {
    // "writes": one call that writes several cells (e.g. product_description and feature_bullets); `validation` is then
    // {cell: rule}. The word / character rules and the one targeted retry apply to each of them.
    if (Array.isArray(s.writes) && s.validation && typeof s.validation === "object") {
      const pseudoObj = { system_prompt: system, model_config: mc, validation_config: s.validation } as unknown as PromptCtx;
      const v = await runValidationWithRetries(pseudoObj, user, out.parsed);
      return { ...info, value: v.parsed, trace: v.trace };
    }
    return { ...info, value: out.parsed };
  }
  const value = out.parsed[name];
  if (value === undefined) return { ...info, error: "response could not be read" };
  const pseudo = { system_prompt: system, model_config: mc, validation_config: s.validation ? { [name]: s.validation } : {} } as unknown as PromptCtx;
  const v = await runValidationWithRetries(pseudo, user, { [name]: value });
  return { ...info, value: v.parsed[name], trace: v.trace };
}

// The cell values of the written fields. A field with "writes" returned one object; each key it lists is its own cell
// (and the field's own name is not a cell then).
function fieldValues(rs: FieldResult[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const r of rs) {
    const w = Array.isArray(r.s.writes) ? r.s.writes.map(String) : null;
    if (w && isPlainObject(r.value)) for (const k of w) out[k] = (r.value as Record<string, unknown>)[k];
    else out[r.name] = r.value;
  }
  return out;
}

async function processFieldItem(
  item: ItemCtx, fc: FieldCtx,
): Promise<"generated" | "failed"> {
  const fields = fieldList(fc.config);
  const results = await Promise.all(fields.map(([name, s]) => runField(item, fc, name, s)));

  const failed = results.filter((r) => r.error);
  const copy = results.filter((r) => !r.error && r.s.plan_record !== true);
  const records = results.filter((r) => !r.error && r.s.plan_record === true);
  const values: Record<string, unknown> = fieldValues(copy);
  const plans: Record<string, unknown> = Object.fromEntries(results.filter((r) => r.plan).map((r) => [r.name, r.plan]));

  let parsed: Record<string, unknown> | null = null;
  if (!failed.length) {
    parsed = { ...values };
    for (const r of copy) {
      if (r.s.assembly) {
        parsed[r.name] = fieldAssemble(String(r.s.assembly),
          { value: values[r.name], plan: r.plan ?? null, plans, fields: values, facts: fc.facts }, r.s.lookups ?? {});
      }
    }
  }
  // The stored plan record: every field's own plan under "plans", plus plan_record fields at the top level
  // (Wholesale's status / review_flags / attributes, where the exports and color followers read them).
  const planRecord: Record<string, unknown> | null = (Object.keys(plans).length || records.length)
    ? Object.assign({ plans }, ...records.map((r) => r.value as Record<string, unknown>))
    : null;

  const traces = results.map((r) => r.trace).filter((t): t is ValidationTrace => !!t);
  const validation: ValidationTrace = {
    valid: traces.every((t) => t.valid), errors: traces.flatMap((t) => t.errors), retries: traces.reduce((n, t) => n + t.retries, 0),
  };
  const section = (rs: FieldResult[], pick: (r: FieldResult) => string | undefined) =>
    rs.filter((r) => pick(r) !== undefined).map((r) => `### ${r.name}\n${pick(r)}`).join("\n\n");
  const rawText = section(results, (r) => r.error ? `ERROR: ${r.error}\n${r.raw}` : r.raw);
  const withPlan = results.filter((r) => r.planUser !== undefined);

  await rpc("wf2_write_result", {
    p_batch_item_id: item.batch_item_id,
    p_raw_text: rawText,
    p_parsed: parsed,
    p_sent_system: section(results, (r) => r.system),
    p_sent_user: section(results, (r) => r.user),
    p_selection_raw: withPlan.length ? section(withPlan, (r) => r.planRaw) : null,
    p_selection_parsed: planRecord,
    p_selection_sent_system: withPlan.length ? section(withPlan, (r) => r.planSystem) : null,
    p_selection_sent_user: withPlan.length ? section(withPlan, (r) => r.planUser) : null,
    p_validation: validation,
    p_model_config: { mode: "fields", version: fc.rules_version ?? null, fields: Object.fromEntries(results.map((r) => [r.name, r.model])) },
    p_selection_model_config: withPlan.length ? { mode: "fields", fields: Object.fromEntries(withPlan.map((r) => [r.name, r.planModel])) } : null,
  });

  return parsed ? "generated" : "failed";
}

// -------------------------------------------------------------
// action: field_test — the Field Prompt Manager's "Save & test": run the DRAFT rules (sql/144) on one model for one
// marketplace and return what each field would write. Nothing is stored, no batch. The category and item
// type are the product's own; only its own R2 photo is used (a set's piece photos are not).
// -------------------------------------------------------------
async function handleFieldTest(payload: Record<string, unknown>) {
  const mp = String(payload.marketplace_code ?? "").trim();
  const model = String(payload.model_number ?? "").trim();
  if (!mp || !model) return json({ error: "Pick a marketplace and enter a model number." }, 400);
  // sql/145: the draft plus the page's unsaved edits (never stored), or the published rules
  const source = payload.source === "live" ? "live" : "draft";
  const changes = payload.changes && typeof payload.changes === "object" ? payload.changes : null;
  const ctx = await rpc("field_test_context_run", { p_marketplace_code: mp, p_model_number: model, p_changes: changes, p_source: source }) as
    (FieldCtx & { photo_key?: string | null }) | null;
  if (!ctx) return json({ error: `There is no product ${model} or no marketplace ${mp}.` }, 404);
  const item = attachPhotos({
    batch_item_id: "test", model_number: model, photo_key: ctx.photo_key ?? null, component_photos: [], image_url: null,
  } as unknown as ItemCtx);
  const fields = fieldList(ctx.config);
  if (!fields.length) return json({ error: `No field is written for ${mp} / ${ctx.category ?? "-"} / ${ctx.item_type ?? "-"} in the draft.` }, 400);
  const results = await Promise.all(fields.map(([name, s]) => runField(item, ctx, name, s)));
  const copy = results.filter((r) => !r.error && r.s.plan_record !== true);
  const values: Record<string, unknown> = fieldValues(copy);
  const plans: Record<string, unknown> = Object.fromEntries(results.filter((r) => r.plan).map((r) => [r.name, r.plan]));
  const final: Record<string, unknown> = { ...values };
  for (const r of copy) {
    if (r.s.assembly) {
      final[r.name] = fieldAssemble(String(r.s.assembly),
        { value: values[r.name], plan: r.plan ?? null, plans, fields: values, facts: ctx.facts }, r.s.lookups ?? {});
    }
  }
  return json({
    model_number: model, marketplace_code: mp, category: ctx.category, item_type: ctx.item_type, photo: !!item.image_url,
    fields: results.map((r) => ({
      name: r.name, error: r.error ?? null, record: r.s.plan_record === true,
      value: r.error ? null : (r.s.plan_record === true || Array.isArray(r.s.writes) ? r.value : final[r.name]),
      plan: r.plan ?? null, model: r.model || null, plan_model: r.planModel ?? null,
      plan_system: r.planSystem ?? null, plan_user: r.planUser ?? null, system: r.system || null, user: r.user || null,
    })),
  });
}

// -------------------------------------------------------------
// actions review_*: the in-app review table (sql/145). Any active account can read, edit and annotate; Regenerate calls
// the model, so it is for editor and admin only. The AI's own output is never changed: edits and regenerations are new
// versions of the cell (review_cell_versions) and the newest one is what the table shows.
// -------------------------------------------------------------
async function handleReview(req: Request, action: string, payload: Record<string, unknown>) {
  const me = await callerRole(req);
  if (!me?.active) throw new Error("Sign in with an active account to use this.");
  const who = me.display_name || "unknown";
  const item = String(payload.batch_item_id ?? "");
  const field = String(payload.field ?? "");
  const needCell = () => { if (!UUID_ANY.test(item) || !field) throw new Error("batch_item_id and field are required"); };

  if (action === "review_me") return json({ me: { name: who, can_regen: EXPORT_ROLES.includes(me.role), is_admin: me.role === "admin" } });
  if (action === "review_load") {
    if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
    const rows = await rpc("review_rows", { p_batch_id: payload.batch_id }) as Record<string, unknown>[];
    // the model's R2 photo: a small thumbnail for the table and a larger one for the viewer
    for (const r of rows) {
      const key = r.photo_key ? String(r.photo_key) : "";
      delete r.photo_key;
      if (key) {
        const path = key.split("/").map(encodeURIComponent).join("/");
        r.photo_url = `${R2_IMAGE_BASE}/cdn-cgi/image/width=160,height=160,fit=cover,format=auto/${path}`;
        r.photo_big = `${R2_IMAGE_BASE}/cdn-cgi/image/width=1200,height=1200,fit=scale-down,format=auto/${path}`;
      }
    }
    const b = await sbTable(`batches?id=eq.${encodeURIComponent(String(payload.batch_id))}&select=batch_code`) as { batch_code: string }[];
    return json({ batch_code: b?.[0]?.batch_code ?? "", rows, me: { name: who, can_regen: EXPORT_ROLES.includes(me.role), is_admin: me.role === "admin" } });
  }
  if (action === "review_save_cell") {
    needCell();
    return json(await rpc("review_save_cell", {
      p_item: item, p_field: field, p_value: payload.value ?? null, p_base: Number(payload.base ?? 0), p_user: who,
    }));
  }
  if (action === "review_status") {
    // approve / return / reset one or many items. Approving puts the copy into the export pipeline, so it (and touching an
    // approved item) is for editor and admin; a reviewer can return an item that is not approved yet.
    const status = String(payload.status ?? "");
    const ids = (Array.isArray(payload.batch_item_ids) ? payload.batch_item_ids : []).map(String);
    if (!["approved", "returned", "pending"].includes(status)) return json({ error: "status must be approved, returned or pending" }, 400);
    if (!ids.length || ids.length > 500 || !ids.every((x) => UUID_ANY.test(x))) return json({ error: "Pick between 1 and 500 items." }, 400);
    if (!EXPORT_ROLES.includes(me.role)) {
      if (status === "approved") throw new Error("Approving is for editor and admin accounts — ask an admin for access.");
      const locked = await sbTable(`review_item_status?batch_item_id=in.(${ids.join(",")})&status=eq.approved&select=batch_item_id`) as unknown[];
      if (locked.length) throw new Error("Some of these items are already approved — only editor and admin can change them.");
    }
    return json(await rpc("review_set_status", { p_items: ids, p_status: status, p_user: who, p_reason: String(payload.reason ?? "") || null }));
  }
  if (action === "review_trace") {
    // editor and admin: exactly what was sent to the model for one field of one item (read back from what generation stored)
    needCell();
    if (!EXPORT_ROLES.includes(me.role)) throw new Error("Only editor and admin accounts can see what was sent to the model.");
    const r = await sbTable(`batch_items?id=eq.${item}&select=model_number,ai_responses`) as { model_number: string; ai_responses: Record<string, any> | null }[];
    if (!r.length) return json({ error: "That item does not exist." }, 404);
    const ai = r[0].ai_responses ?? {};
    const fieldsCfg = (ai.last_model_config?.fields ?? {}) as Record<string, unknown>;
    const planCfg = (ai.last_selection_model_config?.fields ?? {}) as Record<string, unknown>;
    // The call texts are stored as one text per call kind, one "### <field>" section per field (see processFieldItem).
    const names = [...new Set([...Object.keys(fieldsCfg), ...Object.keys(planCfg)])];
    const part = (text: unknown): string | null => {
      const t = typeof text === "string" ? text : "";
      if (!t) return null;
      if (!names.length) return t;
      // field names are plain identifiers, so they need no escaping in the pattern
      const ids = names.filter((n) => /^[A-Za-z0-9_]+$/.test(n));
      const marks = [...t.matchAll(new RegExp("^### (" + ids.join("|") + ")$", "gm"))];
      const hit = marks.find((m) => m[1] === field);
      if (!hit) return names.includes(field) ? null : t;
      const start = (hit.index ?? 0) + hit[0].length + 1;
      const next = marks.find((m) => (m.index ?? 0) > (hit.index ?? 0));
      return t.slice(start, next ? next.index : undefined).trimEnd();
    };
    return json({
      model_number: r[0].model_number, field,
      mode: ai.last_model_config?.mode ?? null, rules_version: ai.last_model_config?.version ?? null,
      model: fieldsCfg[field] ?? null, plan_model: planCfg[field] ?? null,
      plan_system: part(ai.last_selection_sent_system), plan_user: part(ai.last_selection_sent_user),
      system: part(ai.sent_system_prompt), user: part(ai.sent_user_message),
      config: ai.last_model_config ?? null, plan_config: ai.last_selection_model_config ?? null,
      validation: ai.last_validation ?? null, called_at: ai.last_called_at ?? null,
    });
  }
  if (action === "review_prompts") {
    // editor and admin: for every item of a batch, what was sent to the model (Call 1 plan prompt, Call 2 write prompt) and what came back,
    // for the table's hidden prompt columns. One text per item and kind, with the "### <field>" sections as stored. Loaded only when such a
    // column is shown, because the texts are long.
    if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
    if (!EXPORT_ROLES.includes(me.role)) throw new Error("Only editor and admin accounts can see what was sent to the model.");
    const rows = await sbTable(
      `batch_items?batch_id=eq.${encodeURIComponent(String(payload.batch_id))}` +
      `&select=id,plan_system:ai_responses->>last_selection_sent_system,plan_user:ai_responses->>last_selection_sent_user,` +
      `system:ai_responses->>sent_system_prompt,user:ai_responses->>sent_user_message,raw:ai_responses->>last_raw`,
    ) as { id: string; plan_system: string | null; plan_user: string | null; system: string | null; user: string | null; raw: string | null }[];
    const join = (a: string | null, b: string | null) => [a ? `[system]\n${a}` : "", b ? `[user]\n${b}` : ""].filter(Boolean).join("\n\n") || null;
    const out: Record<string, { plan: string | null; write: string | null; raw: string | null }> = {};
    for (const r of rows) out[r.id] = { plan: join(r.plan_system, r.plan_user), write: join(r.system, r.user), raw: r.raw };
    return json({ prompts: out });
  }
  if (action === "review_history") { needCell(); return json(await rpc("review_cell_history", { p_item: item, p_field: field })); }
  if (action === "review_note_add") {
    needCell();
    return json(await rpc("review_note_add", {
      p_item: item, p_field: field, p_kind: String(payload.kind ?? "comment"), p_body: String(payload.body ?? ""), p_user: who,
    }));
  }
  if (action === "review_note_resolve") {
    await rpc("review_note_resolve", { p_id: Number(payload.id), p_resolved: payload.resolved !== false, p_user: who });
    return json({ ok: true });
  }
  if (action === "review_note_delete") { await rpc("review_note_delete", { p_id: Number(payload.id) }); return json({ ok: true }); }

  if (action === "review_regen") {
    needCell();
    if (!EXPORT_ROLES.includes(me.role)) throw new Error("Regenerate is for editor and admin accounts — ask an admin for access.");
    const info = await rpc("review_item_info", { p_item: item }) as {
      model_number: string; marketplace_code: string; parsed: Record<string, unknown>; plans: Record<string, unknown>;
    } | null;
    if (!info) return json({ error: "That item does not exist." }, 404);
    // the published rules, the same context "Save & test" builds (own R2 photo only)
    const ctx = await rpc("field_test_context", { p_marketplace_code: info.marketplace_code, p_model_number: info.model_number }) as
      (FieldCtx & { photo_key?: string | null }) | null;
    if (!ctx) return json({ error: `There is no product ${info.model_number}.` }, 404);
    const fl = fieldList(ctx.config);
    // a field with "writes" owns exactly those cells (its own name is not one of them); any other field owns the cell of its name
    const entry = fl.find(([n, st]) => Array.isArray(st.writes) ? st.writes.map(String).includes(field) : n === field);
    if (!entry) return json({ error: `The published rules do not write "${field}" for this product's category.` }, 400);
    const [fname, s] = entry;
    if (s.plan_record === true) return json({ error: `"${field}" is not copy, it cannot be regenerated on its own.` }, 400);

    // what the reviewer asked for: the note typed in the box plus every open note on the cell
    const open = await sbTable(`review_cell_notes?batch_item_id=eq.${item}&field=eq.${encodeURIComponent(field)}&resolved=eq.false&select=id,body&order=id`) as { id: number; body: string }[];
    const typed = String(payload.note ?? "").trim();
    const hint = [typed, ...open.map((n) => n.body)].filter(Boolean).map((t) => `- ${t}`).join("\n");

    const it = attachPhotos({ batch_item_id: item, model_number: info.model_number, photo_key: ctx.photo_key ?? null, component_photos: [], image_url: null } as unknown as ItemCtx);
    const r = await runField(it, ctx, fname, s, hint);
    if (r.error) return json({ error: `Could not regenerate: ${r.error}` }, 422);
    const plans = { ...(info.plans ?? {}), ...(r.plan ? { [fname]: r.plan } : {}) };
    const multi = Array.isArray(s.writes) && isPlainObject(r.value) ? r.value as Record<string, unknown> : null;
    const value = multi ? multi[field] : s.assembly
      ? fieldAssemble(String(s.assembly), { value: r.value, plan: r.plan ?? null, plans, fields: { ...(info.parsed ?? {}), [field]: r.value }, facts: ctx.facts }, s.lookups ?? {})
      : r.value;
    const saved = await rpc("review_save_cell", {
      p_item: item, p_field: field, p_value: value ?? null, p_base: null, p_user: who, p_source: "regen",
      p_note: hint || null, p_meta: { model: r.model, plan: r.plan ?? null, retries: r.trace?.retries ?? 0 },
    }) as { version_id: number };
    // the other cells the same call wrote are new versions too
    if (multi) {
      for (const k of (s.writes as unknown[]).map(String)) {
        if (k === field || multi[k] === undefined) continue;
        await rpc("review_save_cell", { p_item: item, p_field: k, p_value: multi[k] ?? null, p_base: null, p_user: who, p_source: "regen",
          p_note: hint || null, p_meta: { model: r.model, retries: r.trace?.retries ?? 0, with: field } });
      }
    }
    for (const n of open) await rpc("review_note_resolve", { p_id: n.id, p_resolved: true, p_user: "regenerate" });
    return json({ value, version_id: saved.version_id, model: r.model, resolved_notes: open.map((n) => n.id) });
  }
  return json({ error: `Unknown action: ${action}` }, 400);
}
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// -------------------------------------------------------------
// action: process  (internal — one round of work on one batch)
// -------------------------------------------------------------
async function handleProcess(payload: ProcessPayload) {
  const marketplace = String(payload.marketplace ?? "Wayfair");
  // No prompt, no OpenAI call — Website just copies product_info_master's
  // own long_description/features across. Everything below this branch
  // (wf2_apply_selection/wf2_flag_unprocessable/wf2_next_items) exists to
  // resolve and run a prompt, none of which Website needs.
  if (marketplace === "Website") return await handleProcessWebsite(payload);
  if (marketplace === EXTRACT_MARKETPLACE) return await handleProcessExtract(payload);

  const startedAt = Date.now();
  const batchId = String(payload.batch_id);
  const chain = Number(payload.chain ?? 0);
  const createdBy = String(payload.created_by ?? "").trim();

  let generated = 0, failed = 0;

  // Record what the Selection Guide says about each product. This does not
  // stop generation: pasting a model number is an explicit request, and the
  // rule is there to inform the reviewer rather than to overrule them.
  await rpc("wf2_apply_selection", { p_batch_id: batchId });

  // Fail anything that can never be generated before entering the loop.
  // Without this an item in a category with no rules stays PENDING forever:
  // wf2_next_items skips it, the batch never reports done, and the chain
  // spins through its whole budget with the progress bar frozen.
  await rpc("wf2_flag_unprocessable", { p_batch_id: batchId });

  // Call 0 (Wholesale only): the batch's collection names and copy are written before
  // any model, a few groups per round. If time runs out first, the models wait for the
  // next round. Any error inside is swallowed there (the stage never blocks the models).
  const stageDone = marketplace === WHOLESALE_MARKETPLACE ? await runCollectionStage(batchId, startedAt) : true;

  while (stageDone && Date.now() - startedAt < ROUND_BUDGET_MS) {
    let items = await nextItems({
      p_batch_id: batchId, p_limit: ITEMS_PER_ROUND,
    }, marketplace) as ItemCtx[];
    let followerPass = false;
    if (!items || items.length === 0) {
      // Everything that does not wait on another model is done. Color-variant followers
      // whose primary failed (or needs review) go back to the normal path first; then
      // the followers whose primary is generated are adapted from it.
      const released = Number(await rpc("wf2_release_followers", { p_batch_id: batchId }));
      if (released > 0) continue;
      items = await nextItems({
        p_batch_id: batchId, p_limit: ITEMS_PER_ROUND, p_followers: true,
      }, marketplace) as ItemCtx[];
      if (!items || items.length === 0) break;
      followerPass = true;
    }
    // Scopes switched to per-field prompts (sql/137). Followers keep adapting from their primary's copy.
    const fieldCtx = followerPass ? new Map<string, FieldCtx>() : await loadFieldContext(batchId, items);

    const handleItem = async (item: ItemCtx): Promise<void> => {
      if (Date.now() - startedAt > ROUND_BUDGET_MS) return;

      if (followerPass) {
        const outcome = await processFollower(item);
        if (outcome === "generated") generated++;
        else if (outcome === "failed") failed++;
        return;
      }

      const fc = fieldCtx.get(item.batch_item_id);
      if (fc) {
        (await processFieldItem(item, fc)) === "generated" ? generated++ : failed++;
        return;
      }

      // A WRITE template that references {content_plan} is declaring
      // itself two-stage. If no SELECT prompt covers this scope, silently
      // rendering "(none)" there would produce a plausible-looking but
      // content-free listing — fail loudly and specifically instead of
      // guessing.
      const writeNeedsPlan = /\{content_plan\}/.test(item.write_prompt.user_template);

      // -----------------------------------------------------------
      // Two-stage path: a SELECT prompt is configured for this scope.
      // -----------------------------------------------------------
      if (item.select_prompt) {
        if (!item.select_has_required_facts) {
          await rpc("wf2_write_result", {
            p_batch_item_id: item.batch_item_id,
            p_raw_text: "SKIPPED: required product facts for content planning are empty",
            p_parsed: null,
          });
          failed++;
          return;
        }

        // Call 1 Photo = "Always attach" (image_attempts >= 2): no photo for this model is an error,
        // nothing is sent to the AI.
        // Secret PHOTO_REQUIRED=0 switches the error off (then a missing photo just means a text-only call).
        const alwaysPhoto = PHOTO_REQUIRED && (item.select_prompt.model_config?.image_attempts ?? 1) >= 2;
        if (alwaysPhoto && (item.image_urls ?? []).length === 0) {
          await rpc("wf2_write_result", {
            p_batch_item_id: item.batch_item_id,
            p_raw_text: "SKIPPED: no product photo in R2 and this prompt's Call 1 Photo is Always attach",
            p_parsed: null,
          });
          failed++;
          return;
        }

        const selUserMsg = withPhotoLabels(renderTemplate(item.select_prompt.user_template, item.select_facts, item.select_attributes), item);
        // How many attempts still carry the photo is configurable per prompt (image_attempts) —
        // defaults to 1: the first attempt only, then a text-only retry.
        const { raw: selRaw, parsed: selParsed } = await callLLMWithRetries(
          item.select_prompt.system_prompt, selUserMsg,
          item.select_prompt.model_config ?? {}, item.select_prompt.output_schema,
          item.image_urls ?? [], item.select_prompt.model_config?.image_attempts ?? 1, alwaysPhoto,
        );

        if (selParsed === null) {
          // Can't write without a plan. Record the SELECT attempt and stop
          // — WRITE never runs.
          await rpc("wf2_write_result", {
            p_batch_item_id: item.batch_item_id,
            p_raw_text: "SKIPPED: the SELECT stage failed to produce a valid content plan",
            p_parsed: null,
            p_selection_prompt_version_id: item.select_prompt.prompt_version_id,
            p_selection_raw: selRaw,
            p_selection_parsed: null,
            p_selection_sent_system: item.select_prompt.system_prompt,
            p_selection_sent_user: selUserMsg,
            p_selection_model_config: item.select_prompt.model_config ?? {},
          });
          failed++;
          return;
        }

        // Two-stage WRITE is driven by the Content Plan, not raw facts —
        // empty facts/attributes here is deliberate, not an oversight.
        // No photo either: SELECT already did the visual grounding: this
        // call is prose-from-a-plan, not prose-from-a-product.
        const writeUserMsg = renderTemplate(item.write_prompt.user_template, {}, {}, selParsed);
        let raw = "", parsed: Record<string, unknown> | null = null;

        for (let attempt = 0; attempt < 2 && parsed === null; attempt++) {
          try {
            raw = await callLLM(
              item.write_prompt.system_prompt, writeUserMsg,
              item.write_prompt.model_config ?? {}, item.write_prompt.output_schema,
            );
            parsed = extractJson(raw);
          } catch (err) {
            raw = String(err);
            parsed = null;
          }
        }

        // Deterministic content validation + a bounded number of targeted
        // retries (sql/55, fixed at MAX_RETRIES) — see
        // runValidationWithRetries()/targetedRetry() above. Never re-runs
        // SELECT or the whole WRITE call; only the field(s) that actually
        // failed. A validation config the row has none of
        // (validation_config === {}) always reports valid, so this is a
        // no-op for any prompt that hasn't opted in yet.
        let validation: ValidationTrace | null = null;
        if (parsed) {
          const outcome = await runValidationWithRetries(item.write_prompt, writeUserMsg, parsed);
          parsed = outcome.parsed;
          validation = outcome.trace;
        }

        await rpc("wf2_write_result", {
          p_batch_item_id: item.batch_item_id,
          p_raw_text: raw,
          p_parsed: parsed,
          p_sent_system: item.write_prompt.system_prompt,
          p_sent_user: writeUserMsg,
          p_prompt_version_id: item.write_prompt.prompt_version_id,
          p_selection_prompt_version_id: item.select_prompt.prompt_version_id,
          p_selection_raw: selRaw,
          p_selection_parsed: selParsed,
          p_selection_sent_system: item.select_prompt.system_prompt,
          p_selection_sent_user: selUserMsg,
          p_validation: validation,
          p_model_config: item.write_prompt.model_config ?? {},
          p_selection_model_config: item.select_prompt.model_config ?? {},
        });

        parsed ? generated++ : failed++;
        return;
      }

      // -----------------------------------------------------------
      // No SELECT prompt resolved for this scope.
      // -----------------------------------------------------------
      if (writeNeedsPlan) {
        // Misconfiguration guard: this WRITE prompt requires a content
        // plan but no SELECT prompt is published for this scope yet.
        await rpc("wf2_write_result", {
          p_batch_item_id: item.batch_item_id,
          p_raw_text: "SKIPPED: write_prompt requires {content_plan} but no SELECT prompt is configured for this scope",
          p_parsed: null,
          p_prompt_version_id: item.write_prompt.prompt_version_id,
        });
        failed++;
        return;
      }

      // -----------------------------------------------------------
      // Legacy single-stage path — unchanged from before two-stage
      // generation existed.
      // -----------------------------------------------------------
      if (!item.has_required_facts) {
        await rpc("wf2_write_result", {
          p_batch_item_id: item.batch_item_id,
          p_raw_text: "SKIPPED: required product facts are empty",
          p_parsed: null,
        });
        failed++;
        return;
      }

      const userMsg = withPhotoLabels(renderTemplate(item.write_prompt.user_template, item.facts, item.attributes), item);
      // One retry with the photo, then (see callLLMWithRetries) one more
      // without it if that still fails. Strict mode makes a parse failure
      // unlikely, but the call itself can still time out or be rate limited.
      const writeOutcome = await callLLMWithRetries(
        item.write_prompt.system_prompt, userMsg,
        item.write_prompt.model_config ?? {}, item.write_prompt.output_schema,
        item.image_urls ?? [],
      );
      const raw = writeOutcome.raw;
      let parsed = writeOutcome.parsed;

      // Same deterministic content validation + bounded targeted retries as
      // the two-stage path (sql/55) — see runValidationWithRetries()/
      // targetedRetry() above.
      let legacyValidation: ValidationTrace | null = null;
      if (parsed) {
        const outcome = await runValidationWithRetries(item.write_prompt, userMsg, parsed);
        parsed = outcome.parsed;
        legacyValidation = outcome.trace;
      }

      await rpc("wf2_write_result", {
        p_batch_item_id: item.batch_item_id,
        p_raw_text: raw,
        p_parsed: parsed,
        p_sent_system: item.write_prompt.system_prompt,
        p_sent_user: userMsg,
        p_prompt_version_id: item.write_prompt.prompt_version_id,
        p_validation: legacyValidation,
        p_model_config: item.write_prompt.model_config ?? {},
      });

      parsed ? generated++ : failed++;
    };
    await runPool(items, ITEM_CONCURRENCY, handleItem);
  }

  // Models that never enter generation (not in the catalog) still need to be
  // visible. Without this the user submits three and sees two, with the third
  // silently gone.
  await rpc("wf2_log_missing_models", { p_batch_id: batchId });
  const failedItems = await rpc("wf2_claim_failed_items", { p_batch_id: batchId }) as FailedItem[];
  for (const fi of failedItems ?? []) {
    failed++;
  }

  const st = await rpc("wf2_batch_status", { p_batch_id: batchId });
  const done = Number(st.pending) === 0;

  // Progress is not written round by round; the web page reads it from Supabase (wf2_batch_status).
  if (!done) spawnRound(batchId, marketplace, chain, createdBy, { lease: payload.lease });

  return json({ batch_id: batchId, chain, generated, failed, done });
}

// -------------------------------------------------------------
// action: process — Extract Data branch
//
// No prompt, no OpenAI call. For each model the facts / attributes the admin picked on the
// "Extract Data" tab (extract_data_config, sql/134) and, if switched on, the model's R2 photo as the same
// resized link the AI is shown, come back as ONE compact JSON text in Product Description:
//   {"facts":{...},"attributes":{...},"image_link":"https://..."}
// so the batch's "Download results" CSV carries it in a single cell. image_link is null when the model
// has no uploaded photo.
// -------------------------------------------------------------
const EXTRACT_MARKETPLACE = "Extract Data";

interface ExtractItem {
  batch_item_id: string; model_number: string;
  facts: Record<string, unknown>; attributes: Record<string, unknown>;
  collection_names: Record<string, string | null> | null;
  photo_key: string | null; include_image_link: boolean;
}

async function handleProcessExtract(payload: ProcessPayload) {
  const batchId = String(payload.batch_id);
  const items = await rpc("wf2_extract_data", { p_batch_id: batchId }) as ExtractItem[];

  let generated = 0, failed = 0;
  for (const item of items ?? []) {
    const out: Record<string, unknown> = { facts: item.facts ?? {}, attributes: item.attributes ?? {} };
    if (item.collection_names) out.collection_names = item.collection_names;
    if (item.include_image_link) out.image_link = item.photo_key ? r2ResizeUrl(item.photo_key) : null;
    await rpc("wf2_write_result", {
      p_batch_item_id: item.batch_item_id,
      p_raw_text: "No AI call - the product's own data, picked by the Extract Data setting.",
      p_parsed: { product_name: "", product_description: JSON.stringify(out), feature_bullets: [] },
      p_model_config: { provider: "none", model: "extract-data" },
    });
    generated++;
  }

  // Models that are not in the catalog never get a row above: record them as failed, like the other branches.
  await rpc("wf2_log_missing_models", { p_batch_id: batchId });
  await rpc("wf2_claim_failed_items", { p_batch_id: batchId });
  const st = await rpc("wf2_batch_status", { p_batch_id: batchId });
  failed = Number(st.failed ?? 0);
  const done = Number(st.pending) === 0;
  if (!done) spawnRound(batchId, EXTRACT_MARKETPLACE, Number(payload.chain ?? 0), String(payload.created_by ?? "").trim(), { lease: payload.lease });
  return json({ batch_id: batchId, chain: Number(payload.chain ?? 0), generated, failed, done });
}

// -------------------------------------------------------------
// action: process — Website branch
//
// No prompt, no OpenAI call. Product Description carries the whole page as HTML —
// title placeholder, description, then Highlights / Product Dimension /
// Care Instruction / Buyer disclaimer as their own <ul> sections, matching
// the live website's own layout (see buildWebsiteProductDescription). Product
// Name and Feature Bullets are left blank; everything lives in that one
// field now.
//
// wf2_next_website_items (sql/71) has no round budget to respect - a whole
// batch (capped at MAX_MODELS_PER_BATCH) is plain product-table reads, not
// throttled by LLM latency like the AI path above, so one call covers it
// and there is normally nothing left to self-chain on.
// -------------------------------------------------------------
function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));
}

// Fabric Cleaning Code line varies per product (fabric_cleaning_code stores
// e.g. "Upholstery (S)" - the letter in parens is what varies); everything
// else in Care Instruction/Buyer disclaimer is fixed website boilerplate.
const FABRIC_CLEANING_BULLET: Record<string, string> = {
  S: "Fabric Cleaning Code (S): Clean with dry cleaning solvent only",
  P: "Fabric Cleaning Code (P): Professional dry cleaning is recommended",
  X: "Fabric Cleaning Code (X): Use vacuuming or light brushing only",
};
// Unmapped (e.g. "W", or unparseable strings) is left out entirely rather
// than guessing - only fill in a sentence for a code that's actually known.
function fabricCleaningBullet(raw: string | null): string | null {
  const code = raw?.match(/\(([SPX])\)/i)?.[1]?.toUpperCase();
  return code ? FABRIC_CLEANING_BULLET[code] ?? null : null;
}

// Display label + preferred order for the measurement canonical_fields
// sql/71 fetches. Weight capacity is handled separately (see
// dimensionAttributeLine) since the "from Features" variant of that
// attribute has no ready-made "Label: value" source_raw_value to reuse.
const DIMENSION_LABELS: Record<string, string> = {
  overall_width: "Overall Width", overall_depth: "Overall Depth", overall_height: "Overall Height",
  seat_width: "Seat Width", seat_depth: "Seat Depth", seat_height: "Seat Height",
  arm_width: "Arm width", arm_height: "Arm height", leg_height: "Leg height",
  distance_between_legs: "Distance between legs",
  required_back_clearance: "Required back clearance to recline",
  inside_back_height: "Inside back height",
  highest_height: "Highest height", lowest_height: "Lowest height",
  fully_reclined_length: "Fully reclined length", fully_reclined_height: "Fully reclined height",
  headboard_height: "Headboard height", headboard_width: "Headboard width",
  footboard_height: "Footboard height", footboard_width: "Footboard width",
  rail_to_floor: "Rail to floor", length_of_leaf: "Length of leaf",
  pillow_dimension: "Pillow dimension",
  drawer_interior: "Drawer interior", shelf_interior: "Shelf interior",
  doorway_width: "Doorway width", weight_capacity: "Weight Capacity",
};
const DIMENSION_ORDER = Object.keys(DIMENSION_LABELS);

interface DimensionAttr {
  field_code: string; source_raw_value: string | null; value_number: number | null; unit: string | null;
}
function dimensionAttributeLine(attr: DimensionAttr, features: string[]): string | null {
  if (attr.field_code === "weight_capacity") {
    // source_raw_value here is just "Weight capacity (from Features)", not
    // a value line (sql/38's regex-from-Features path never had one) - the
    // raw Features text is the only place a "per seat" qualifier survives.
    // Reformats rather than reusing the matched text verbatim, so "300lbs"
    // reads "300.0 lbs" the same way the site's own copy does.
    for (const f of features) {
      const m = f.match(/weight capacity[:\s]*([\d.]+)\s*lbs?(\s*per\s*seat)?/i);
      if (m) {
        const num = Number(m[1]);
        return `Weight Capacity: ${Number.isInteger(num) ? num.toFixed(1) : num} lbs${m[2] ? " per seat" : ""}`;
      }
    }
    return attr.value_number != null ? `Weight Capacity: ${attr.value_number}.0 lbs` : null;
  }
  if (attr.source_raw_value?.includes(":")) return attr.source_raw_value;
  if (attr.value_number == null) return null;
  const suffix = attr.unit === "in" ? `"` : attr.unit === "lb" ? " lbs" : attr.unit ? ` ${attr.unit}` : "";
  return `${DIMENSION_LABELS[attr.field_code] ?? attr.field_code}: ${attr.value_number}${suffix}`;
}

// sql/38's catch-all for unrecognized Additional Dimension labels
// (component_dimensions) stores keys already lowercased/snake_cased
// ("lsf_seater") - the original casing (e.g. "LSF seater") is gone, so
// this is a best-effort reconstruction: a short (<=3 char) word is treated
// as an acronym and upper-cased, anything longer just gets its first
// letter capitalized.
function humanizeDimensionKey(key: string): string {
  return key.split("_").map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(" ");
}

// Weight capacity now belongs in Product Dimension (dimensionAttributeLine
// pulls the "per seat"-qualified phrasing straight from this same raw
// features text) - drop it from Highlights instead of showing it twice.
// A few rows have it comma-glued onto another feature in the same array
// element (a known data-quality quirk from the original import), so this
// strips just that clause rather than dropping the whole line.
function stripWeightCapacity(line: string): string | null {
  const cleaned = line
    .replace(/,?\s*weight capacity[:\s]*[\d.]+\s*lbs?(?:\s*per\s*seat)?/i, "")
    .replace(/^,\s*/, "")
    .trim();
  return cleaned === "" ? null : cleaned;
}

function buildWebsiteProductDescription(item: WebsiteItemCtx): string {
  const bullets = Array.isArray(item.features) ? item.features : [];
  const highlightBullets = bullets.map(stripWeightCapacity).filter((b): b is string => b !== null);
  const parts: string[] = [`<p><strong>|| Fremont &amp; Park &ndash;  【Collection】 ||</strong></p>`];

  // When Highlights follows right after, the description's own </p> is
  // dropped and the two <br/>s run straight on from the text instead - a
  // deliberate quirk match for this marketplace's existing template, not a
  // typo. Only when there's no Highlights section does the description
  // stay a normal, closed <p> (nothing to run on into).
  const hasHighlights = highlightBullets.length > 0;
  if (item.long_description) {
    parts.push(hasHighlights
      ? `<p>${escapeHtml(item.long_description)}<br/>\n<br/>`
      : `<p>${escapeHtml(item.long_description)}</p>`);
  }

  if (hasHighlights) {
    if (!item.long_description) parts.push(`<br/>\n<br/>`);
    parts.push(`<p><strong>Highlights</strong></p>`);
    parts.push(`<ul>\n${highlightBullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("\n")}\n</ul>`);
  }

  const dimLines: string[] = [];
  if (item.gross_weight != null) dimLines.push(`Overall Gross Weight: ${item.gross_weight} lbs`);
  if (item.net_weight != null) dimLines.push(`Overall Net Weight: ${item.net_weight} lbs`);
  if (item.setup_size_raw) dimLines.push(`Overall Dimension: ${item.setup_size_raw}`);
  for (const [key, value] of Object.entries(item.component_dimensions ?? {})) {
    dimLines.push(`${humanizeDimensionKey(key)}: ${value}`);
  }
  const attrsByCode = new Map((item.dimension_attributes ?? []).map((a) => [a.field_code, a]));
  for (const code of DIMENSION_ORDER) {
    const attr = attrsByCode.get(code);
    const line = attr && dimensionAttributeLine(attr, bullets);
    if (line) dimLines.push(line);
  }
  if (dimLines.length > 0) {
    parts.push(`<p><strong>Product Dimension</strong></p>`);
    parts.push(`<ul>\n${dimLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("\n")}\n</ul>`);
  }

  const careLines = [fabricCleaningBullet(item.fabric_cleaning_code),
    "Always do a spot test before cleaning your furniture",
    "Avoid exposing furniture directly to sunlight, heating, or air conditioning outlets"]
    .filter((l): l is string => Boolean(l));
  parts.push(`<p><strong>Care Instruction</strong></p>`);
  parts.push(`<ul>\n${careLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("\n")}\n</ul>`);

  const disclaimerLines = [
    "Color may vary due to photographic lighting sources or your monitor settings",
    "Due to manual measurement, please allow 0.5~1.0 inch difference",
    "“Left” and “Right” describe the front orientation when facing the product",
  ];
  parts.push(`<p><strong>Buyer disclaimer</strong></p>`);
  parts.push(`<ul>\n${disclaimerLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("\n")}\n</ul>`);

  return parts.join("\n");
}

async function handleProcessWebsite(payload: ProcessPayload) {
  const batchId = String(payload.batch_id);
  const marketplace = "Website";
  const chain = Number(payload.chain ?? 0);
  const createdBy = String(payload.created_by ?? "").trim();

  let generated = 0, failed = 0;
  // wf2_claim_failed_items (below) sweeps up every FAILED item of the batch, including the Missing Info
  // ones this loop already counted - those are skipped there so each is counted once.
  const handledItemIds = new Set<string>();

  const items = await rpc("wf2_next_website_items", { p_batch_id: batchId }) as WebsiteItemCtx[];

  for (const item of items) {
    handledItemIds.add(item.batch_item_id);
    const ownBullets = Array.isArray(item.features) ? item.features : [];
    const hasContent = (item.long_description ?? "").trim() !== "" || ownBullets.length > 0;
    const productDescription = hasContent ? buildWebsiteProductDescription(item) : "";
    const parsed = hasContent ? { product_name: "", product_description: productDescription, feature_bullets: [] } : null;

    await rpc("wf2_write_result", {
      p_batch_item_id: item.batch_item_id,
      p_raw_text: "No AI call — copied directly from the website's own product data.",
      p_parsed: parsed,
      p_model_config: { provider: "none", model: "website-passthrough" },
    });

    hasContent ? generated++ : failed++;
  }

  // Same as the AI path: catch models that never entered generation at all
  // (not in the catalog) - both functions key off product_info_status, not
  // a resolved prompt, so they work identically here.
  await rpc("wf2_log_missing_models", { p_batch_id: batchId });
  const failedItems = await rpc("wf2_claim_failed_items", { p_batch_id: batchId }) as FailedItem[];
  for (const fi of failedItems ?? []) {
    if (handledItemIds.has(fi.batch_item_id)) continue; // already reported above, don't duplicate
    failed++;
  }

  const st = await rpc("wf2_batch_status", { p_batch_id: batchId });
  const done = Number(st.pending) === 0;

  // Should not normally fire (one pass covers a whole batch), but kept as
  // a safety net rather than assuming wf2_next_website_items' default
  // limit always exceeds whatever MAX_MODELS_PER_BATCH is set to later.
  if (!done) spawnRound(batchId, marketplace, chain, createdBy, { lease: payload.lease });

  return json({ batch_id: batchId, chain, generated, failed, done });
}

// -------------------------------------------------------------
// action: cancel
//
// The chain (spawnRound, above) never checks for a "stop" signal - it just
// keeps re-invoking itself while wf2_batch_status() reports pending items.
// So cancelling doesn't interrupt anything in flight (whatever round is
// currently running finishes, up to ROUND_BUDGET_MS): it flips every
// still-PENDING item to FAILED so the *next* round finds nothing to do and
// the chain stops itself. Items already GENERATED are kept.
// -------------------------------------------------------------
async function handleCancel(payload: CancelPayload) {
  const batchId = String(payload.batch_id);
  const result = await rpc("wf2_cancel_batch", { p_batch_id: batchId }) as
    { cancelled: number; generated: number; total: number };
  return json({ batch_id: batchId, ...result });
}

// -------------------------------------------------------------
// Collection Names tab — resolve/generate/confirm
//
// Paste model numbers -> look up their internal collection_name in
// product_info_master (set by a Website Export catalog upload, see
// sql/74/import-catalog) -> for each ticked marketplace, ask the AI what
// that collection should be called there -> user reviews/edits -> confirm
// writes the final value to collection_marketplace_names.
//
// One shared prompt for every marketplace (collection_name_prompt, a single
// row) rather than a Prompt Manager row per marketplace — confirmed with
// the person who asked for this: marketplace is just a template variable,
// there's no per-marketplace tone/rule difference worth the extra
// configuration surface today. If that changes, this is the one place that
// would grow a marketplace-scoped lookup instead of a single row.
// -------------------------------------------------------------

interface ResolvedModel { model_number: string; collection_name: string | null }

interface CollectionNameRow {
  id: string;
  collection_name: string;
  marketplace_id: string;
  final_name: string | null;
  status: string;
}

// Fixed, not configurable from the admin panel — asked for explicitly:
// always gpt-6-luna, and the output shape is one field, so there's
// nothing here worth exposing as an editable setting. The admin panel only
// edits system_prompt/user_template (see handleSaveCollectionPrompt).
const COLLECTION_MODEL_CONFIG: PromptModelConfig = {
  provider: "openai", model: "gpt-6-luna",
  response_format: "json_schema", schema_name: "collection_name",
  max_completion_tokens: 300,
};
const COLLECTION_OUTPUT_SCHEMA = {
  type: "object",
  properties: { collection_name: { type: "string" } },
  required: ["collection_name"],
  additionalProperties: false,
};
// How many times to ask the AI for a different name before giving up and
// asking a person to type one — see the uniqueness check in
// handleGenerateCollectionNames below.
const MAX_NAME_ATTEMPTS = 4;

// Upload Catalog tab's "Create a Set" box. Creates a bundle/master row that
// doesn't exist in the catalog at all yet, from the fixed root*2/*3/*2PW/
// *3PW naming rule (sql/89) - not the same gap as Upload Catalog's own
// Bundle-sheet import, which links an *existing* master to its components;
// this one also creates the master row itself. Same editor/admin gate as
// the rest of Upload Catalog (see requireExportRole below) since it writes
// new catalog rows the same way that does.
async function handleCreateBundleMasters(payload: { model_numbers?: string[] }) {
  const models = [...new Set(
    (Array.isArray(payload.model_numbers) ? payload.model_numbers : [])
      .map((m) => String(m ?? "").trim()).filter(Boolean),
  )];
  if (!models.length) return json({ error: "model_numbers is required" }, 400);
  return json(await rpc("wf0_create_bundle_master", { p_master_model_numbers: models }));
}

// After a catalog upload: build the sets the export does not carry (Seating *3, Bedroom *3, sql/120).
// A call builds at most a few dozen so it stays well inside the request time; the page calls again while
// "remaining" is above 0 and something was created.
async function handleCreateMissingSets() {
  // sets that already exist as empty shells (nothing linked): link their components (plain, else "*"), sql/131
  const linked = await rpc("wf0_link_empty_set_masters", {}) as { linked?: { model_number: string }[] };
  const list = await rpc("wf0_missing_set_masters", {}) as { master_model: string; kind: string }[];
  const todo = (list ?? []).slice(0, 40);
  const created: string[] = [];
  const notCreated: { model_number: string; status: string; detail?: unknown }[] = [];
  for (let i = 0; i < todo.length; i += 10) {
    const chunk = todo.slice(i, i + 10).map((x) => x.master_model);
    const out = await rpc("wf0_create_bundle_master", { p_master_model_numbers: chunk }) as { results: Record<string, unknown>[] };
    for (const r of out?.results ?? []) {
      if (r.status === "created") created.push(String(r.model_number));
      else notCreated.push({ model_number: String(r.model_number), status: String(r.status), detail: r.missing ?? r.detail });
    }
  }
  return json({ found: (list ?? []).length, linked_empty: (linked?.linked ?? []).length, created: created.length, created_models: created, not_created: notCreated, remaining: Math.max(0, (list ?? []).length - todo.length) });
}

async function handleResolveCollections(payload: { model_numbers?: string[]; marketplace?: string }) {
  const models = [...new Set(
    (Array.isArray(payload.model_numbers) ? payload.model_numbers : [])
      .map((m) => String(m ?? "").trim()).filter(Boolean),
  )];
  const marketplace = String(payload.marketplace ?? "").trim();
  if (!models.length) return json({ error: "model_numbers is required" }, 400);
  if (!marketplace) return json({ error: "marketplace is required" }, 400);

  const inList = `(${models.map((m) => `"${m.replace(/"/g, '\\"')}"`).join(",")})`;
  const rows = await sbTable(
    `product_info_master?model_number=in.${encodeURIComponent(inList)}&select=model_number,collection_name`,
  ) as { model_number: string; collection_name: string | null }[];

  const byModel = new Map(rows.map((r) => [r.model_number, r.collection_name]));
  const resolved: ResolvedModel[] = models.map((m) => ({
    model_number: m,
    collection_name: byModel.get(m) ? String(byModel.get(m)).trim() || null : null,
  }));

  const collectionNames = [...new Set(
    resolved.map((r) => r.collection_name).filter((c): c is string => !!c),
  )].sort((a, b) => a.localeCompare(b));
  const unresolved = resolved.filter((r) => !r.collection_name).map((r) => r.model_number);

  const mpCode = resolveMarketplaceCode(marketplace);
  const marketplaceId = await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace }) as string;

  // "Existing" means confirmed (final_name set) — a row that only ever got
  // as far as a generated, never-confirmed suggestion doesn't count as
  // "already has one" any more than it counts toward uniqueness (see
  // sql/83): nobody signed off on it, so the checklist should still offer
  // to generate a real one.
  let existingByCollection = new Map<string, CollectionNameRow>();
  if (collectionNames.length) {
    const inList2 = `(${collectionNames.map((c) => `"${c.replace(/"/g, '\\"')}"`).join(",")})`;
    const existingRows = await sbTable(
      `collection_marketplace_names?marketplace_id=eq.${marketplaceId}` +
      `&collection_name=in.${encodeURIComponent(inList2)}&final_name=not.is.null&select=*`,
    ) as CollectionNameRow[];
    existingByCollection = new Map(existingRows.map((r) => [r.collection_name, r]));
  }

  // Ticked by default only when there's nothing confirmed yet for this
  // marketplace — "已经有了的默认不用" (already have one, so leave it
  // unticked by default; the person can still tick it to force a
  // regenerate).
  const collections = collectionNames.map((c) => ({
    collection_name: c,
    existing: existingByCollection.get(c) ?? null,
  }));

  return json({ resolved, collections, unresolved, marketplace, marketplace_id: marketplaceId });
}

function renderCollectionTemplate(tpl: string, collectionName: string, marketplace: string): string {
  return tpl
    .replace(/\{collection_name\}/g, collectionName)
    .replace(/\{marketplace\}/g, marketplace);
}

// Uniqueness is global, not per-marketplace: a marketplace name must never
// equal its own internal collection name, a *different* collection's
// internal name, or a different collection's name on ANY marketplace
// (same one being generated for, or a different one) - confirmed after
// seeing the AI hand back the internal name unchanged, and after noticing
// nothing stopped the same name landing on two unrelated collections
// across marketplaces.

// Every internal collection_name in the catalog, lowercased -> itself
// (case-preserved). Goes through collection_names_distinct() (sql/81)
// rather than a plain PostgREST table query on product_info_master: a
// table query has no server-side DISTINCT, so getting every name means
// pulling one row per product - and this project's PostgREST caps an
// unfiltered query at 1000 rows by default, silently truncating a 5000+
// row catalog. That truncation is exactly what let a real collision slip
// through once already (see sql/81's own comment).
async function allInternalCollectionNames(): Promise<Map<string, string>> {
  const names = await rpc("collection_names_distinct", {}) as string[];
  const map = new Map<string, string>();
  for (const raw of names) {
    const name = (raw ?? "").trim();
    if (name) map.set(name.toLowerCase(), name);
  }
  return map;
}

// Every collection's CONFIRMED name across every marketplace, lowercased ->
// which collection holds it. Only final_name counts (sql/83) — a name the
// AI merely suggested but nobody confirmed isn't "taken": two different
// collections can freely land on the same unconfirmed suggestion, only a
// collision between two *confirmed* names is a real problem. Used by
// confirm (re-checked against a person's own edit, updated in memory as
// items are actually confirmed so two colliding edits in the same batch
// also catch each other).
// Only the given marketplace's names count: the same name on a different marketplace is allowed (sql/130).
async function allMarketplaceNames(marketplaceId: string): Promise<Map<string, string>> {
  const rows = await rpc("collection_marketplace_names_for", { p_marketplace_id: marketplaceId }) as
    { collection_name: string; final_name: string | null }[];
  const owner = new Map<string, string>();
  for (const r of rows) {
    const name = (r.final_name ?? "").trim();
    if (name) owner.set(name.toLowerCase(), r.collection_name);
  }
  return owner;
}

// The one place both call sites decide "does this candidate collide with
// something it shouldn't". A collection's own internal name is always
// rejected outright (that's the "give me something actually different"
// complaint); a match belonging to any *other* collection - internal name
// or a name on the SAME marketplace - is rejected too (a name on a different
// marketplace is fine, sql/130). A match that belongs to this same collection (its own
// already-picked name on another marketplace, e.g.) is fine.
// "Frances" -> "Frances Collection" passed the exact-match self-check
// above (it isn't identical) but is exactly the trivial non-answer that
// check exists to catch - asked for explicitly: no genuinely different
// word means it doesn't count, and "Collection"/"Collections" specifically
// must never appear in the output at all (checked ahead of everything
// else in the retry loop, alongside collisionReason).
const BANNED_WORD_RE = /\bcollections?\b/i;
function bannedWordReason(candidate: string): string | null {
  return BANNED_WORD_RE.test(candidate)
    ? `contains the word "Collection", which is not allowed in this field`
    : null;
}

function collisionReason(
  candidate: string, collectionName: string,
  internalNames: Map<string, string>, marketplaceNames: Map<string, string>,
): string | null {
  const lower = candidate.toLowerCase();
  const self = collectionName.trim().toLowerCase();
  if (lower === self) return `same as the internal collection name ("${collectionName}")`;
  const internalOwner = internalNames.get(lower);
  if (internalOwner && internalOwner.toLowerCase() !== self) {
    return `already the internal name of a different collection ("${internalOwner}")`;
  }
  const mpOwner = marketplaceNames.get(lower);
  if (mpOwner && mpOwner.toLowerCase() !== self) {
    return `already used by a different collection ("${mpOwner}")`;
  }
  return null;
}

// Same check as collisionReason(), but when the name is taken the message says where: which marketplace
// and which collection (with its model master, the first 4 digits of its model numbers) holds it (sql/127).
async function collisionDetail(
  candidate: string, collectionName: string,
  internalNames: Map<string, string>, marketplaceNames: Map<string, string>, marketplaceId: string,
): Promise<string | null> {
  const generic = collisionReason(candidate, collectionName, internalNames, marketplaceNames);
  if (!generic || generic.startsWith("same as the internal")) return generic;
  try {
    const h = await rpc("collection_name_holders", { p_name: candidate, p_marketplace_id: marketplaceId }) as {
      internal: { collection: string; masters: string[] }[];
      marketplace: { marketplace: string; collection: string; masters: string[] }[];
    };
    const self = collectionName.trim().toLowerCase();
    const masters = (m: string[]) => (m?.length ? ` (model master ${m.join(", ")})` : "");
    const parts: string[] = [];
    for (const x of h.internal ?? []) {
      if (x.collection.trim().toLowerCase() !== self) parts.push(`the internal collection name of "${x.collection}"${masters(x.masters)}`);
    }
    for (const x of h.marketplace ?? []) {
      if (x.collection.trim().toLowerCase() !== self) parts.push(`used on ${x.marketplace} by collection "${x.collection}"${masters(x.masters)}`);
    }
    return parts.length ? `already ${parts.join("; and ")}` : generic;
  } catch {
    return generic;
  }
}

async function handleGenerateCollectionNames(
  payload: { collection_names?: string[]; marketplace?: string; created_by?: string },
  req: Request,
) {
  const collectionNames = [...new Set(
    (Array.isArray(payload.collection_names) ? payload.collection_names : [])
      .map((c) => String(c ?? "").trim()).filter(Boolean),
  )];
  const marketplace = String(payload.marketplace ?? "").trim();
  if (!collectionNames.length) return json({ error: "collection_names is required" }, 400);
  if (!marketplace) return json({ error: "marketplace is required" }, 400);
  const createdBy = String(payload.created_by ?? "").trim();
  const createdByEmail = await callerEmail(req);

  const mpCode = resolveMarketplaceCode(marketplace);
  const marketplaceId = await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace }) as string;

  const promptRows = await sbTable(
    `collection_name_prompt?id=eq.1&select=system_prompt,user_template`,
  ) as Pick<CollectionPromptRow, "system_prompt" | "user_template">[];
  const prompt = promptRows[0];
  if (!prompt) return json({ error: "collection_name_prompt row is missing — this should never happen." }, 500);

  const [internalNames, marketplaceNames] = await Promise.all([
    allInternalCollectionNames(),
    allMarketplaceNames(marketplaceId),
  ]);

  // Ticking a collection that already has a row (per the checklist the
  // front end builds from resolve_collections) means "regenerate it" —
  // fetch what's there so this becomes an update, not a duplicate insert.
  const inList = `(${collectionNames.map((c) => `"${c.replace(/"/g, '\\"')}"`).join(",")})`;
  const existingRows = await sbTable(
    `collection_marketplace_names?marketplace_id=eq.${marketplaceId}&collection_name=in.${encodeURIComponent(inList)}&select=*`,
  ) as CollectionNameRow[];
  const existingByCollection = new Map(existingRows.map((r) => [r.collection_name, r]));

  const results: Array<{
    collection_name: string; marketplace: string; marketplace_id: string;
    id: string; generated_name: string | null; final_name: string | null;
    status: string; reused: boolean; duplicate?: boolean; error?: string;
  }> = [];

  // Sequential, not Promise.all: one fresh OpenAI call per collection (more
  // with a name collision - see below), and there's no batch endpoint to
  // spread that load across — same reasoning as runFullImport() sending its
  // stages one at a time rather than firing every request at once.
  for (const collectionName of collectionNames) {
    const existing = existingByCollection.get(collectionName) ?? null;
    let generatedName: string | null = null;
    let raw = "", systemMsg = "", userMsg = "";
    let duplicate = false;

    try {
      // Each failed attempt's name is added to the next attempt's prompt as
      // something to avoid, rather than just blindly retrying — telling the
      // model what's taken converges much faster than hoping for variation.
      const avoid: string[] = [];
      let lastReason: string | null = null;
      for (let attempt = 0; attempt < MAX_NAME_ATTEMPTS; attempt++) {
        systemMsg = renderCollectionTemplate(prompt.system_prompt, collectionName, marketplace);
        userMsg = renderCollectionTemplate(prompt.user_template, collectionName, marketplace) +
          (avoid.length
            ? `\n\nDo not use any of these names — do not repeat the internal collection name either: ${avoid.join(", ")}.`
            : "");
        const out = await callLLMWithRetries(systemMsg, userMsg, COLLECTION_MODEL_CONFIG, COLLECTION_OUTPUT_SCHEMA);
        raw = out.raw;
        const candidate = typeof out.parsed?.["collection_name"] === "string"
          ? (out.parsed["collection_name"] as string).trim() : null;
        if (!candidate) continue;
        const reason = bannedWordReason(candidate) ?? collisionReason(candidate, collectionName, internalNames, marketplaceNames);
        if (reason) { avoid.push(candidate); lastReason = reason; continue; }
        generatedName = candidate;
        break;
      }

      if (!generatedName) duplicate = true;

      // generated_name is never written (sql/83) — it's not "taken" until
      // confirmed, so persisting it would only invite something to read it
      // back as if it were. The raw AI response already has it if anyone
      // needs to see what was suggested before a person edited/confirmed
      // it; the response below carries it back to the browser for the
      // editable box, same as always.
      const fields = {
        collection_name: collectionName, marketplace_id: marketplaceId,
        final_name: null, status: "PENDING",
        raw_response: raw, sent_system_prompt: systemMsg, sent_user_message: userMsg,
        model_config: COLLECTION_MODEL_CONFIG, created_by: createdBy || null, created_by_email: createdByEmail,
      };
      const row = existing
        ? (await sbTable(`collection_marketplace_names?id=eq.${existing.id}`, {
            method: "PATCH", prefer: "return=representation", body: JSON.stringify(fields),
          }) as CollectionNameRow[])[0]
        : (await sbTable("collection_marketplace_names", {
            method: "POST", prefer: "return=representation", body: JSON.stringify(fields),
          }) as CollectionNameRow[])[0];

      results.push({
        collection_name: collectionName, marketplace, marketplace_id: marketplaceId,
        id: row.id, generated_name: generatedName, final_name: row.final_name,
        status: row.status, reused: false, duplicate,
        ...(duplicate ? { error: `The AI couldn't find a free name (last try was ${lastReason ?? "rejected"}) — enter one manually.` } : {}),
      });
    } catch (err) {
      results.push({
        collection_name: collectionName, marketplace, marketplace_id: marketplaceId,
        id: existing?.id ?? "", generated_name: null, final_name: null, status: "ERROR", reused: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return json({ results });
}

// Excel upload path for Collection Names: the browser has already parsed the
// sheet and picked out (internal collection name, this marketplace's name)
// pairs; this stages them as PENDING rows - the same shape generate returns,
// so the same editable table and confirm flow handle both - without calling
// the AI. Nothing becomes "taken" until confirm (sql/83), so nothing here
// writes a final_name. An uploaded name that collides is still staged (with
// rejectedReason) so the person can edit it in the table instead of losing
// the row.
async function handleStageCollectionUpload(
  payload: { items?: Array<{ collection_name?: string; name?: string }>; marketplace?: string; created_by?: string; key_kind?: string },
  req: Request,
) {
  const marketplace = String(payload.marketplace ?? "").trim();
  if (!marketplace) return json({ error: "marketplace is required" }, 400);
  let rawItems = Array.isArray(payload.items) ? payload.items : [];
  // key_kind "master": the first column holds the model master (first 4 digits of the model number)
  // instead of the collection name. Turn each prefix into its collection name first (sql/121); after that
  // everything is the same as a normal upload. Prefixes the catalog does not know are reported back.
  const unmatchedMasters: string[] = [];
  if (payload.key_kind === "master") {
    const prefixes = [...new Set(rawItems.map((it) => String(it.collection_name ?? "").trim().slice(0, 4)).filter((p) => /^[0-9]{4}$/.test(p)))];
    const found = new Map<string, string>();
    for (let i = 0; i < prefixes.length; i += 300) {
      const rows = await rpc("wf_collections_for_prefixes", { p_prefixes: prefixes.slice(i, i + 300) }) as { prefix: string; collection_name: string }[];
      for (const r of rows ?? []) found.set(r.prefix, r.collection_name);
    }
    const mapped: { collection_name?: string; name?: string }[] = [];
    for (const it of rawItems) {
      const key = String(it.collection_name ?? "").trim().slice(0, 4);
      const coll = found.get(key);
      if (coll) mapped.push({ collection_name: coll, name: it.name });
      else if (key && !unmatchedMasters.includes(key)) unmatchedMasters.push(key);
    }
    rawItems = mapped;
  }
  const seen = new Set<string>();
  const items: { collection_name: string; name: string }[] = [];
  for (const it of rawItems) {
    const collection_name = String(it.collection_name ?? "").trim();
    const name = String(it.name ?? "").replace(/ /g, " ").trim();
    if (!collection_name || !name || seen.has(collection_name)) continue;
    seen.add(collection_name);
    items.push({ collection_name, name });
  }
  if (!items.length) {
    return json({
      error: unmatchedMasters.length
        ? `None of the model masters (${unmatchedMasters.slice(0, 8).join(", ")}) is in the catalog yet, so there is no collection to attach a name to.`
        : "items (collection_name + name) is required",
    }, 400);
  }
  const createdBy = String(payload.created_by ?? "").trim();
  const createdByEmail = await callerEmail(req);

  const mpCode = resolveMarketplaceCode(marketplace);
  const marketplaceId = await rpc("wf0_ensure_marketplace", { p_marketplace_code: mpCode, p_marketplace_name: marketplace }) as string;

  const [internalNames, marketplaceNames] = await Promise.all([
    allInternalCollectionNames(),
    allMarketplaceNames(marketplaceId),
  ]);

  // Chunked: 800+ names in one `in.(...)` URL would blow past URL limits.
  const existingByCollection = new Map<string, CollectionNameRow>();
  for (let i = 0; i < items.length; i += 100) {
    const inList = `(${items.slice(i, i + 100).map((x) => `"${x.collection_name.replace(/"/g, '\\"')}"`).join(",")})`;
    const rows = await sbTable(
      `collection_marketplace_names?marketplace_id=eq.${marketplaceId}&collection_name=in.${encodeURIComponent(inList)}&select=*`,
    ) as CollectionNameRow[];
    for (const r of rows) existingByCollection.set(r.collection_name, r);
  }

  const toInsert = items.filter((x) => !existingByCollection.has(x.collection_name));
  const inserted = new Map<string, CollectionNameRow>();
  for (let i = 0; i < toInsert.length; i += 200) {
    const created = await sbTable("collection_marketplace_names", {
      method: "POST", prefer: "return=representation",
      body: JSON.stringify(toInsert.slice(i, i + 200).map((x) => ({
        collection_name: x.collection_name, marketplace_id: marketplaceId,
        final_name: null, status: "PENDING",
        model_config: { source: "excel_upload" }, created_by: createdBy || null, created_by_email: createdByEmail,
      }))),
    }) as CollectionNameRow[];
    for (const r of created) inserted.set(r.collection_name, r);
  }

  const collisions = await Promise.all(items.map((x) => collisionDetail(x.name, x.collection_name, internalNames, marketplaceNames, marketplaceId)));
  const results = items.map((x, i) => {
    const row = existingByCollection.get(x.collection_name) ?? inserted.get(x.collection_name);
    const banned = bannedWordReason(x.name);
    const collision = collisions[i];
    const rejectedReason = banned ? `"${x.name}" ${banned}.` : collision ? `"${x.name}" is ${collision}.` : null;
    const unchanged = row?.status === "CONFIRMED" && (row.final_name ?? "").trim().toLowerCase() === x.name.toLowerCase();
    return {
      collection_name: x.collection_name, marketplace, marketplace_id: marketplaceId,
      id: row?.id ?? "", generated_name: x.name,
      // An already-confirmed, unchanged name just shows as confirmed; a
      // different uploaded name is shown as the proposed (editable) value
      // while the confirmed one stays in place until the person saves.
      final_name: unchanged ? row!.final_name : x.name,
      status: unchanged ? "CONFIRMED" : "PENDING",
      reused: existingByCollection.get(x.collection_name)?.status === "CONFIRMED",
      previous_name: row?.status === "CONFIRMED" && !unchanged ? row.final_name : null,
      not_in_catalog: !internalNames.has(x.collection_name.toLowerCase()),
      ...(!unchanged && rejectedReason ? { rejectedReason } : {}),
    };
  });
  return json({ results, unmatched_masters: unmatchedMasters });
}

async function handleConfirmCollectionNames(
  payload: {
    items?: Array<{ id?: string; final_name?: string; marketplace_id?: string; collection_name?: string }>;
    confirmed_by?: string;
  },
  req: Request,
) {
  const items = (Array.isArray(payload.items) ? payload.items : [])
    .map((it) => ({
      id: String(it.id ?? "").trim(), final_name: String(it.final_name ?? "").trim(),
      marketplace_id: String(it.marketplace_id ?? "").trim(), collection_name: String(it.collection_name ?? "").trim(),
    }))
    .filter((it) => it.id && it.final_name && it.marketplace_id && it.collection_name);
  if (!items.length) {
    return json({ error: "items (with id, final_name, marketplace_id, collection_name) is required" }, 400);
  }
  const confirmedBy = String(payload.confirmed_by ?? "").trim() || null;
  const confirmedByEmail = await callerEmail(req);
  const confirmedAt = new Date().toISOString();

  // Same global uniqueness rule as generation, re-checked here because a
  // person's own edit is exactly as capable of colliding with another
  // collection (or with the internal name) as an AI suggestion is. Fetched
  // once and updated as items are actually confirmed, so two colliding
  // edits submitted together also catch each other.
  const internalNames = await allInternalCollectionNames();
  const namesByMarketplace = new Map<string, Map<string, string>>();
  const namesFor = async (mpId: string) => {
    let m = namesByMarketplace.get(mpId);
    if (!m) { m = await allMarketplaceNames(mpId); namesByMarketplace.set(mpId, m); }
    return m;
  };

  let confirmed = 0;
  const rejected: Array<{ id: string; collection_name: string; reason: string }> = [];

  for (const item of items) {
    const marketplaceNames = await namesFor(item.marketplace_id);
    const reason = await collisionDetail(item.final_name, item.collection_name, internalNames, marketplaceNames, item.marketplace_id);
    if (reason) {
      rejected.push({ id: item.id, collection_name: item.collection_name, reason: `"${item.final_name}" is ${reason}.` });
      continue;
    }

    const updated = await sbTable(`collection_marketplace_names?id=eq.${item.id}`, {
      method: "PATCH",
      prefer: "return=representation",
      body: JSON.stringify({
        final_name: item.final_name, status: "CONFIRMED",
        confirmed_by: confirmedBy, confirmed_by_email: confirmedByEmail, confirmed_at: confirmedAt,
      }),
    }) as CollectionNameRow[];
    const row = updated[0];
    if (!row) continue;
    confirmed++;
    (await namesFor(item.marketplace_id)).set(item.final_name.toLowerCase(), item.collection_name);

  }

  return json({ confirmed, rejected });
}

interface CollectionPromptRow {
  system_prompt: string; user_template: string;
  updated_by: string | null; updated_at: string;
}

async function handleGetCollectionPrompt() {
  const rows = await sbTable(
    `collection_name_prompt?id=eq.1&select=system_prompt,user_template,updated_by,updated_at`,
  ) as CollectionPromptRow[];
  return json(rows[0] ?? {});
}

// Model and output shape are fixed (COLLECTION_MODEL_CONFIG /
// COLLECTION_OUTPUT_SCHEMA above) — only these two fields are ever writable
// from the admin panel.
async function handleSaveCollectionPrompt(payload: {
  system_prompt?: string; user_template?: string; updated_by?: string;
}) {
  const systemPrompt = String(payload.system_prompt ?? "").trim();
  const userTemplate = String(payload.user_template ?? "").trim();
  if (!systemPrompt) return json({ error: "System Prompt cannot be empty." }, 400);
  if (!userTemplate.includes("{collection_name}") || !userTemplate.includes("{marketplace}")) {
    return json({ error: "User Template must include both {collection_name} and {marketplace}." }, 400);
  }
  await sbTable(`collection_name_prompt?id=eq.1`, {
    method: "PATCH",
    body: JSON.stringify({
      system_prompt: systemPrompt,
      user_template: userTemplate,
      updated_by: String(payload.updated_by ?? "").trim() || null,
      updated_at: new Date().toISOString(),
    }),
  });
  return json({ saved: true });
}

// -------------------------------------------------------------
// Call 0 — Wholesale collection stage (sql/110)
//
// Before any model goes through Call 1 / Call 2, a wholesale batch's models are
// grouped by their catalog collection_name (a model with none is a group of its own) and
// each group is written once: the collection's name (only used when the catalog has none)
// and its Collection Marketing Copy. The results stay in batch_collections for Export
// Generated Content; nothing is written to collection_copy or to the products (that table
// is the record of copy that came back through Content Import).
//
// The stage never blocks the models: an error in here is logged and the batch carries on
// with Call 1 / Call 2, and a group that cannot be written after STAGE attempts is left
// FAILED (the export lists it).
// -------------------------------------------------------------
const STAGE_MODEL_CONFIG: PromptModelConfig = {
  provider: "openai", model: "gpt-6-luna",
  response_format: "json_schema", schema_name: "collection_stage",
  max_completion_tokens: 4000,
};
const STAGE_OUTPUT_SCHEMA = {
  type: "object",
  properties: { collection_name: { type: "string" }, collection_copy: { type: "string" } },
  required: ["collection_name", "collection_copy"],
  additionalProperties: false,
};
// The prompt asks for 70-100 words; a little either side is accepted rather than retried.
const STAGE_MIN_WORDS = 50;
const STAGE_MAX_WORDS = 130;
// Another group is only started if at least this much of the round is left.
const STAGE_NEXT_GROUP_MS = 12_000;

interface StageMember {
  model: string; description: string | null; item_type: string | null; features: string[] | null;
  long_description: string | null; fabric_color: string | null; fabric_type: string | null;
}
interface StageGroup {
  id: string; catalog_name: string | null; last_error: string | null; members: StageMember[];
}

function renderStageProducts(members: StageMember[]): string {
  return members.map((m) => {
    const bits = [m.model];
    if (m.description) bits.push(`description: ${m.description}`);
    if (m.item_type) bits.push(`type: ${m.item_type}`);
    const fabric = [m.fabric_type, m.fabric_color].filter(Boolean).join(", ");
    if (fabric) bits.push(`fabric: ${fabric}`);
    if (m.features?.length) bits.push(`features: ${m.features.join("; ")}`);
    if (m.long_description) bits.push(`existing description: ${m.long_description}`);
    return `- ${bits.join(" | ")}`;
  }).join("\n");
}

// Function replacements, not strings: product text can hold "$" patterns.
function renderStageTemplate(tpl: string, g: StageGroup): string {
  const products = renderStageProducts(g.members);
  const name = g.catalog_name ?? "(none)";
  let out = tpl.replace(/\{catalog_collection_name\}/g, () => name).replace(/\{products\}/g, () => products);
  if (g.last_error) out += `\n\nYour previous answer was rejected: ${g.last_error} Fix this and answer again.`;
  return out;
}

// The catalog's own name always wins. The AI's name is only used for a group the catalog
// has no name for, and must be a real new name (not "Collection", not already taken).
function checkStageOutput(
  parsed: Record<string, unknown>, g: StageGroup, takenNames: Set<string> | null,
): { name: string | null; copy: string } | { error: string } {
  const copy = String(parsed.collection_copy ?? "").replace(/\s+/g, " ").trim();
  const words = copy ? copy.split(" ").length : 0;
  if (words < STAGE_MIN_WORDS || words > STAGE_MAX_WORDS) {
    return { error: `the collection copy has ${words} words; write 70 to 100 words.` };
  }
  if (copy.includes("!")) return { error: "the collection copy has an exclamation mark; remove it." };
  if (g.catalog_name) return { name: g.catalog_name, copy };

  const name = String(parsed.collection_name ?? "").replace(/\s+/g, " ").trim();
  if (!name) return { error: "collection_name is empty; the catalog has no name for this collection, so give it one." };
  if (name.length > 40) return { error: `the collection name "${name}" is too long; use one or two words.` };
  const banned = bannedWordReason(name);
  if (banned) return { error: `the collection name "${name}" ${banned}.` };
  if (takenNames?.has(name.toLowerCase())) {
    return { error: `the collection name "${name}" is already in use as a collection name (a catalog or marketplace collection, or one already chosen); choose a different one.` };
  }
  return { name, copy };
}

// Every collection name an AI-invented one must not repeat: catalog names, confirmed marketplace
// names, names saved from imported New Arrival files and AI names from other batches (sql/115).
async function stageTakenNames(): Promise<Set<string>> {
  const names = await rpc("collection_stage_taken_names", {}) as string[];
  return new Set((names ?? []).map((n) => String(n).trim().toLowerCase()).filter(Boolean));
}

// ---- several collections per AI call --------------------------------------------------
// One call per collection took ~9 s each (14 collections: 2 minutes before the first model
// started). Now: the names of every unnamed group come from ONE call (the AI sees them all, so
// it picks names that differ from each other), and the copy is written STAGE_COPY_PER_CALL
// collections per call, STAGE_CALLS_AT_ONCE calls at a time. Each collection is still checked on
// its own; one the batched answer gets wrong is recorded as a failed attempt (with the reason, fed
// back next round) without touching the others. A group whose name could not be settled in the
// batched call is written by the one-at-a-time path below.
const STAGE_COPY_PER_CALL = 4;
const STAGE_CALLS_AT_ONCE = 3;
const STAGE_FETCH = STAGE_COPY_PER_CALL * STAGE_CALLS_AT_ONCE;
const STAGE_BATCH_CONFIG: PromptModelConfig = { ...STAGE_MODEL_CONFIG, schema_name: "collection_stage_batch", max_completion_tokens: 6000 };
const STAGE_NAMES_CONFIG: PromptModelConfig = { ...STAGE_MODEL_CONFIG, schema_name: "collection_stage_names" };
const STAGE_COPY_BATCH_SCHEMA = {
  type: "object",
  properties: {
    collections: {
      type: "array",
      items: {
        type: "object",
        properties: { key: { type: "string" }, collection_copy: { type: "string" } },
        required: ["key", "collection_copy"], additionalProperties: false,
      },
    },
  },
  required: ["collections"], additionalProperties: false,
};
const STAGE_NAMES_SCHEMA = {
  type: "object",
  properties: {
    names: {
      type: "array",
      items: {
        type: "object",
        properties: { key: { type: "string" }, collection_name: { type: "string" } },
        required: ["key", "collection_name"], additionalProperties: false,
      },
    },
  },
  required: ["names"], additionalProperties: false,
};
// Added to the shared (editable) system prompt by the code, so the saved prompt stays a plain
// one-collection prompt. These replace its OUTPUT section for the batched calls.
const STAGE_COPY_BATCH_ADDENDUM = `

# SEVERAL COLLECTIONS IN ONE REQUEST

This request holds several collections, each under its own heading "COLLECTION n". Write each one on its own and follow every rule above for each. Use only the products listed under that heading: a fact about one collection must never appear in another. The collection name is given for each one; do not return it. Return JSON only (this replaces the OUTPUT section above): {"collections": [{"key": "n", "collection_copy": "..."}]} with exactly one object per collection, key being its number as text.`;
const STAGE_NAMES_ADDENDUM = `

# NAMES ONLY

This request lists collections that have no catalog name, each under a heading "COLLECTION n" with its products. Do not write any copy. Give each one a name following the COLLECTION NAME rules above. Every name in your answer must be different from all the others. Return JSON only (this replaces the OUTPUT section above): {"names": [{"key": "n", "collection_name": "..."}]} with exactly one object per collection, key being its number as text.`;

type StagePrompt = { system_prompt: string; user_template: string };

function stageNameProblem(name: string, takenNames: Set<string> | null): string | null {
  if (!name) return "the name is empty";
  if (name.length > 40) return `the collection name "${name}" is too long; use one or two words.`;
  const banned = bannedWordReason(name);
  if (banned) return `the collection name "${name}" ${banned}.`;
  if (takenNames?.has(name.toLowerCase())) return `the collection name "${name}" is already in use`;
  return null;
}

// One call names every group that has no catalog name. Returns the names it could settle
// (valid, unused, different from each other); the rest are written one at a time.
async function nameStageGroups(
  prompt: StagePrompt, groups: StageGroup[], takenNames: Set<string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const user = groups.map((g, i) =>
    `COLLECTION ${i + 1}\n` + renderStageTemplate(prompt.user_template, { ...g, last_error: null })).join("\n\n---\n\n");
  const { parsed } = await callLLMWithRetries(
    prompt.system_prompt + STAGE_NAMES_ADDENDUM, user, STAGE_NAMES_CONFIG, STAGE_NAMES_SCHEMA, null, 0,
  );
  const answers = Array.isArray(parsed?.names) ? parsed.names as Record<string, unknown>[] : [];
  const used = new Set<string>();
  groups.forEach((g, i) => {
    const hit = answers.find((a) => String(a?.key) === String(i + 1));
    const name = String(hit?.collection_name ?? "").replace(/\s+/g, " ").trim();
    if (stageNameProblem(name, takenNames) || used.has(name.toLowerCase())) return;
    used.add(name.toLowerCase());
    out.set(g.id, name);
  });
  return out;
}

// The copy of up to STAGE_COPY_PER_CALL collections (names already settled) in one call.
async function writeStageCopies(prompt: StagePrompt, chunk: { g: StageGroup; name: string }[]): Promise<void> {
  const system = prompt.system_prompt + STAGE_COPY_BATCH_ADDENDUM;
  const user = chunk.map((c, i) =>
    `COLLECTION ${i + 1}\n` + renderStageTemplate(prompt.user_template, { ...c.g, catalog_name: c.name })).join("\n\n---\n\n");
  const { raw, parsed } = await callLLMWithRetries(system, user, STAGE_BATCH_CONFIG, STAGE_COPY_BATCH_SCHEMA, null, 0);
  const answers = Array.isArray(parsed?.collections) ? parsed.collections as Record<string, unknown>[] : [];
  await Promise.all(chunk.map(async (c, i) => {
    const item = answers.find((a) => String(a?.key) === String(i + 1));
    const verdict = !parsed
      ? { error: "the answer was not valid JSON." }
      : !item
        ? { error: "your answer had no entry for this collection; write one for every collection in the request." }
        : checkStageOutput({ collection_name: c.name, collection_copy: item.collection_copy }, { ...c.g, catalog_name: c.name }, null);
    const good = "error" in verdict ? null : verdict;
    await rpc("wf2_write_collection", {
      p_id: c.g.id, p_ok: good !== null,
      p_name: good?.name ?? null, p_copy: good?.copy ?? null,
      p_raw: raw.slice(0, 20_000), p_parsed: item ?? parsed,
      p_sent_system: system, p_sent_user: user,
      p_model_config: STAGE_BATCH_CONFIG, p_error: "error" in verdict ? verdict.error : null,
    });
  }));
}

// The one-at-a-time path: a group whose name the batched call could not settle.
async function writeStageSingle(
  prompt: StagePrompt, g: StageGroup, takenNames: Set<string> | null,
): Promise<Set<string> | null> {
  const userMsg = renderStageTemplate(prompt.user_template, g);
  const { raw, parsed } = await callLLMWithRetries(
    prompt.system_prompt, userMsg, STAGE_MODEL_CONFIG, STAGE_OUTPUT_SCHEMA, null, 0,
  );

  let verdict: { name: string | null; copy: string } | { error: string };
  if (!parsed) {
    verdict = { error: "the answer was not valid JSON." };
  } else {
    if (!g.catalog_name && !takenNames) takenNames = await stageTakenNames();
    verdict = checkStageOutput(parsed, g, takenNames);
    // the next group in this round must not pick the same name
    if (!("error" in verdict) && !g.catalog_name && verdict.name) takenNames?.add(verdict.name.toLowerCase());
  }
  const failure = "error" in verdict ? verdict.error : null;
  const good = "error" in verdict ? null : verdict;
  await rpc("wf2_write_collection", {
    p_id: g.id, p_ok: good !== null,
    p_name: good?.name ?? null, p_copy: good?.copy ?? null,
    p_raw: raw.slice(0, 20_000), p_parsed: parsed,
    p_sent_system: prompt.system_prompt, p_sent_user: userMsg,
    p_model_config: STAGE_MODEL_CONFIG, p_error: failure,
  });
  return takenNames;
}

// True when no group is left to write (or the stage is not available), so the models can
// go ahead; false when the round ran out of time first.
async function runCollectionStage(batchId: string, startedAt: number): Promise<boolean> {
  try {
    await rpc("wf2_prepare_collections", { p_batch_id: batchId });
    const rows = await sbTable("collection_stage_prompt?id=eq.1&select=system_prompt,user_template") as StagePrompt[];
    const prompt = rows[0];
    if (!prompt?.system_prompt?.trim() || !prompt.user_template.includes("{products}")) return true;

    let takenNames: Set<string> | null = null;
    do {
      const groups = await rpc("wf2_next_collections", { p_batch_id: batchId, p_limit: STAGE_FETCH }) as StageGroup[];
      if (!groups?.length) return true;

      // 1) one call names every group the catalog has no name for
      const unnamed = groups.filter((g) => !g.catalog_name);
      const settled = new Map<string, string>();
      if (unnamed.length) {
        takenNames ??= await stageTakenNames();
        try {
          for (const [id, name] of await nameStageGroups(prompt, unnamed, takenNames)) {
            settled.set(id, name);
            takenNames.add(name.toLowerCase());
          }
        } catch (err) {
          console.error("collection stage names:", err); // those groups fall back to the one-at-a-time path
        }
      }

      // 2) the copy, four collections per call, a few calls at once
      const ready = groups.filter((g) => g.catalog_name || settled.has(g.id))
        .map((g) => ({ g, name: g.catalog_name ?? settled.get(g.id)! }));
      const calls: Promise<void>[] = [];
      for (let i = 0; i < ready.length; i += STAGE_COPY_PER_CALL) {
        calls.push(writeStageCopies(prompt, ready.slice(i, i + STAGE_COPY_PER_CALL)).catch((err) => {
          console.error("collection stage copy:", err); // nothing was recorded: those groups stay PENDING for the next round
        }));
      }
      await Promise.all(calls);

      // 3) a group whose name was not settled is written by itself, with the retry feedback
      for (const g of groups) {
        if (g.catalog_name || settled.has(g.id)) continue;
        if (Date.now() - startedAt >= ROUND_BUDGET_MS - STAGE_NEXT_GROUP_MS) break;
        takenNames = await writeStageSingle(prompt, g, takenNames);
      }
    } while (Date.now() - startedAt < ROUND_BUDGET_MS - STAGE_NEXT_GROUP_MS);

    const prog = await rpc("wf2_collection_progress", { p_batch_id: batchId });
    return Number(prog?.pending ?? 0) === 0;
  } catch (err) {
    console.error("collection stage:", err);
    return true;
  }
}

async function handleGetCollectionStagePrompt() {
  const rows = await sbTable(
    `collection_stage_prompt?id=eq.1&select=system_prompt,user_template,updated_by,updated_at`,
  ) as { system_prompt: string; user_template: string }[];
  return json(rows[0] ?? {});
}

// Model and output shape are fixed (STAGE_MODEL_CONFIG / STAGE_OUTPUT_SCHEMA above), same as
// the Collection Names prompt: only the two texts are editable.
async function handleSaveCollectionStagePrompt(payload: {
  system_prompt?: string; user_template?: string; updated_by?: string;
}) {
  const systemPrompt = String(payload.system_prompt ?? "").trim();
  const userTemplate = String(payload.user_template ?? "").trim();
  if (!systemPrompt) return json({ error: "System Prompt cannot be empty." }, 400);
  if (!userTemplate.includes("{products}")) {
    return json({ error: "User Template must include {products} (it is replaced by the collection's products); {catalog_collection_name} is optional." }, 400);
  }
  await sbTable(`collection_stage_prompt?id=eq.1`, {
    method: "PATCH",
    body: JSON.stringify({
      system_prompt: systemPrompt,
      user_template: userTemplate,
      updated_by: String(payload.updated_by ?? "").trim() || null,
      updated_at: new Date().toISOString(),
    }),
  });
  return json({ saved: true });
}

// -------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* empty body */ }
  // Wholesale used to be called "website-wholesale" (sql/193): a cached page or a running chain may still send that.
  for (const k of ["marketplace", "marketplace_code"]) {
    if (typeof payload[k] === "string") payload[k] = canonMarketplace(payload[k] as string);
  }

  const action = String(payload.action ?? "start");

  // Every action is gated, including "process": that one is only ever called
  // by this function on itself, and it passes the passcode through from its
  // own environment, so nothing external can drive the worker either.
  if (APP_PASSCODE && String(payload.passcode ?? "") !== APP_PASSCODE) {
    return json({
      error: "PASSCODE_REQUIRED",
      message: "Wrong or missing passcode.",
    }, 401);
  }

  try {
    // "process" is the one exception below: it's only ever called by this
    // function on itself (see spawnRound()), so there's no browser caller to
    // resolve a role for; it is checked against the service key instead.
    // Every action a browser can reach requires a real signed-in account,
    // at minimum — see requireAnyRole().
    if (action === "start")   {
      await requireAnyRole(req);
      if (String(payload.marketplace ?? "").trim() === WHOLESALE_MARKETPLACE) await requireEditorUp(req);
      return await handleStart(payload as StartPayload);
    }
    if (action === "process") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      // Only this function's own self-call (spawnRound) may drive the worker: it sends the service key in
      // Authorization, which nothing outside the function holds. A browser, or anyone who guessed a batch id, gets 401.
      if (!sameSecret(req.headers.get("authorization") ?? "", `Bearer ${SB_KEY}`)) {
        console.error("process refused: Authorization is not the service key");
        return json({ error: "Not allowed." }, 401);
      }
      return await guardedProcess(payload as unknown as ProcessPayload);
    }
    if (action === "resume_chain") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAnyRole(req);
      return await handleResumeChain(payload);
    }
    if (action === "field_test") {
      await requireAnyRole(req);
      return await handleFieldTest(payload);
    }
    if (action === "status") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAnyRole(req);
      const st = await rpc("wf2_batch_status", { p_batch_id: payload.batch_id });
      // Wholesale batches also report how far the collection stage (Call 0) has got.
      try {
        const col = await rpc("wf2_collection_progress", { p_batch_id: payload.batch_id });
        if (Number(col?.total) > 0) return json({ ...st, collections: col });
      } catch { /* not a Wholesale batch, or sql/110 not applied: plain status */ }
      return json(st);
    }
    if (action === "cancel") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAnyRole(req);
      return await handleCancel(payload as CancelPayload);
    }
    // list_batches is dual-purpose — the Payload Viewer's batch dropdown
    // (admin-only) AND the plain "Resume a batch" box everyone gets on the
    // Generate tab (paste a Batch Code, any role) — so it only needs a real
    // account, not admin. item_detail is Payload-Viewer-only, so that one is
    // admin-gated: it surfaces the raw system prompts and full request/
    // response payloads sent to OpenAI, more than a reviewer or editor needs
    // day-to-day.
    if (action === "list_batches") {
      await requireAnyRole(req);
      // Optional marketplace scope: the Wholesale Generator page passes
      // "wholesale" so it only ever lists its own batches (sql/94).
      const mp = String(payload.marketplace ?? "").trim();
      if (mp === WHOLESALE_MARKETPLACE) await requireEditorUp(req);
      return json(await rpc("wf2_list_batches", {
        p_limit: Number(payload.limit ?? 20),
        p_marketplace_code: mp ? resolveMarketplaceCode(mp) : null,
      }));
    }
    if (action === "item_detail") {
      if (!payload.batch_id || !payload.model_number) {
        return json({ error: "batch_id and model_number are required" }, 400);
      }
      await requireAdminRole(req);
      return json(await rpc("wf2_item_detail", {
        p_batch_id: payload.batch_id,
        p_model_number: payload.model_number,
      }));
    }
    // Removed 2026-11: the old "Save reviewed record" button read reviewed rows from Airtable.
    if (action === "save_reviewed") {
      return json({ error: "Save reviewed record has been removed: it read reviewed rows from Airtable, which is no longer used. Approve rows in Copy Table instead." }, 410);
    }
    // Upload Catalog tab's "Create a Set" box (sql/89) - same bar as the
    // rest of Upload Catalog: creates new product_info_master/
    // product_relations rows, not just a read.
    if (action === "create_bundle_masters") {
      await requireExportRole(req);
      return await handleCreateBundleMasters(payload as { model_numbers?: string[] });
    }
    if (action === "create_missing_sets") {
      await requireExportRole(req);
      return await handleCreateMissingSets();
    }
    // Collection Names tab. resolve/generate/confirm need a real signed-in
    // account (any role — reviewer has full access here), same bar as
    // Generate itself; only the shared prompt editor is admin-gated.
    // Collection Names table: the model master(s) of each internal collection shown (sql/128)
    if (action === "collection_masters") {
      await requireAnyRole(req);
      const names = [...new Set((Array.isArray(payload.collection_names) ? payload.collection_names : []).map((n) => String(n ?? "").trim()).filter(Boolean))].slice(0, 500);
      const rows = names.length ? await rpc("collection_masters", { p_names: names }) as { collection_name: string; masters: string[] }[] : [];
      return json({ masters: Object.fromEntries((rows ?? []).map((r) => [r.collection_name, r.masters ?? []])) });
    }
    if (action === "resolve_collections") {
      await requireAnyRole(req);
      return await handleResolveCollections(payload as { model_numbers?: string[]; marketplace?: string });
    }
    if (action === "generate_collection_names") {
      await requireAnyRole(req);
      return await handleGenerateCollectionNames(
        payload as { collection_names?: string[]; marketplace?: string; created_by?: string },
        req,
      );
    }
    if (action === "stage_collection_upload") {
      await requireAnyRole(req);
      return await handleStageCollectionUpload(
        payload as { items?: Array<{ collection_name?: string; name?: string }>; marketplace?: string; created_by?: string },
        req,
      );
    }
    if (action === "confirm_collection_names") {
      await requireAnyRole(req);
      return await handleConfirmCollectionNames(
        payload as {
          items?: Array<{ id?: string; final_name?: string; marketplace_id?: string; collection_name?: string }>;
          confirmed_by?: string;
        },
        req,
      );
    }
    if (action === "get_collection_prompt") {
      await requireAdminRole(req);
      return await handleGetCollectionPrompt();
    }
    if (action === "save_collection_prompt") {
      await requireAdminRole(req);
      return await handleSaveCollectionPrompt(payload as {
        system_prompt?: string; user_template?: string; updated_by?: string;
      });
    }
    // Call 0 (Wholesale collection stage): its shared prompt, and each batch's groups, are
    // admin-only like the rest of the Payload Viewer (they show full prompts and responses).
    if (action === "get_collection_stage_prompt") {
      await requireAdminRole(req);
      return await handleGetCollectionStagePrompt();
    }
    if (action === "save_collection_stage_prompt") {
      await requireAdminRole(req);
      return await handleSaveCollectionStagePrompt(payload as {
        system_prompt?: string; user_template?: string; updated_by?: string;
      });
    }
    if (action === "batch_collections") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAdminRole(req);
      return json(await rpc("wf2_batch_collections", { p_batch_id: payload.batch_id }));
    }
    // One row per model for the Payload Viewer's "Export batch CSV" (sql/113).
    // Extract Data tab (any signed-in role): which facts / attributes / image link the "Extract Data" marketplace puts in its JSON.
    if (action === "extract_config_get") {
      await requireAnyRole(req);
      return json(await rpc("extract_config_get", {}));
    }
    // Extract Data tab: every option's value for one model, shown in grey next to the option.
    if (action === "extract_lookup") {
      await requireAnyRole(req);
      const model = String(payload.model_number ?? "").trim();
      if (!model) return json({ error: "Enter a model number." }, 400);
      const r = await rpc("extract_lookup", { p_model: model }) as Record<string, unknown>;
      if (r?.photo_key) r.image_link = r2ResizeUrl(String(r.photo_key));
      return json(r);
    }
    if (action === "extract_config_save") {
      const who = await callerRole(req);
      await requireAnyRole(req);
      const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)) : []);
      try {
        return json(await rpc("extract_config_save", {
          p_fact_fields: list(payload.fact_fields),
          p_attribute_fields: list(payload.attribute_fields),
          p_include_image_link: payload.include_image_link !== false,
          p_collection_marketplaces: list(payload.collection_marketplaces),
          p_updated_by: (who as { display_name?: string } | null)?.display_name || "",
        }));
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : String(err) }, 400);
      }
    }
    // "Download results" on the generators: every model's result of one batch, read from Supabase only.
    if (action === "batch_results") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAnyRole(req);
      const rows = await rpc("wf2_batch_results", { p_batch_id: payload.batch_id });
      const b = await sbTable(`batches?id=eq.${encodeURIComponent(String(payload.batch_id))}&select=batch_code`) as { batch_code: string }[];
      return json({ batch_code: b?.[0]?.batch_code ?? "", rows });
    }
    if (action === "batch_payload_rows") {
      if (!payload.batch_id) return json({ error: "batch_id is required" }, 400);
      await requireAdminRole(req);
      return json(await rpc("wf2_batch_payload_rows", { p_batch_id: payload.batch_id }));
    }
    // The review table (sql/145, web/review): read, type over a cell, notes, Regenerate one cell.
    if (action.startsWith("review_")) return await handleReview(req, action, payload);
    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});

// -------------------------------------------------------------
interface StartPayload {
  marketplace?: string; model_numbers?: string[] | string; created_by?: string;
  // false = generate every model on its own (default: color-only variants reuse one copy)
  color_followers?: boolean;
}
interface CancelPayload { batch_id?: string }
interface ProcessPayload {
  batch_id: string; marketplace?: string; chain?: number; created_by?: string;
  lease?: string | null; errs?: number;
}
interface FailedItem {
  batch_item_id: string; model_number: string; reason: string; message: string;
}
interface WebsiteItemCtx {
  batch_item_id: string; model_number: string;
  long_description: string | null; features: string[] | null;
  fabric_cleaning_code: string | null;
  gross_weight: number | null; net_weight: number | null; setup_size_raw: string | null;
  component_dimensions: Record<string, string> | null;
  dimension_attributes: { field_code: string; source_raw_value: string | null; value_number: number | null; unit: string | null }[] | null;
}
interface PromptModelConfig {
  provider?: string; model?: string; max_completion_tokens?: number;
  temperature?: number; response_format?: string; schema_name?: string;
  // SELECT-stage only — how many attempts keep the photo, read by
  // callLLMWithRetries()'s imageAttempts param.
  image_attempts?: number;
}
interface PromptCtx {
  prompt_version_id: string; prompt_code: string; version: number;
  system_prompt: string; user_template: string;
  input_schema?: unknown;
  output_schema: unknown; model_config: PromptModelConfig;
  // WRITE-only (sql/55); undefined/empty on a SELECT-stage PromptCtx.
  validation_config?: ValidationConfig;
  applies_to?: string;
}
interface ItemCtx {
  batch_item_id: string;
  model_number: string;
  has_required_facts: boolean;
  // Null when no SELECT prompt covers this item's scope (legacy path) or
  // when select_prompt itself doesn't resolve either.
  select_has_required_facts: boolean | null;
  // Photo(s) from R2: photo_key / component_photos come from wf2_next_items (sql/119); nextItems()
  // turns them into image_url (the model's own resized link), image_urls (own + a set's pieces)
  // and photo_labels (what each attached photo shows, same order).
  photo_key?: string | null;
  component_photos?: { model_number: string; description: string | null; quantity: number | null; key: string }[];
  image_url: string | null;
  image_urls?: string[];
  photo_labels?: string[];
  selection_result: string | null;
  // Legacy/WRITE-side payload, scoped to write_prompt's own whitelist -
  // used by the single-stage fallback path.
  facts: Record<string, unknown>;
  attributes: Record<string, { v?: string; n?: number; u?: string }>;
  // SELECT-stage payload, scoped to select_prompt's own whitelist -
  // deliberately not unioned with facts/attributes above.
  select_facts: Record<string, unknown>;
  select_attributes: Record<string, { v?: string; n?: number; u?: string }>;
  write_prompt: PromptCtx;
  select_prompt: PromptCtx | null;
  rules: unknown[];
  // Only on a color-variant follower (wf2_next_items with p_followers): the already
  // generated model it copies from.
  follows?: {
    model_number: string; color: string | null; own_color: string | null;
    copy: Record<string, unknown> | null; plan: Record<string, unknown> | null;
    plan_prompt_version_id: string | null;
  } | null;
}
