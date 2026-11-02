// =============================================================
// import-content · New Arrival copy and New Template attributes -> database
//
// The .xlsx is parsed in the browser (web/listing-generator/content-parse.js,
// same reason as import-catalog: a browser has no CPU budget problem). This
// function only forwards the parsed JSON to the database functions in
// sql/95_content_import.sql, with the service role key, which must never
// reach the browser. It is its own function, not another `kind` on
// import-catalog, so a mistake here cannot touch the catalog upload.
//
//   stage    { kind, release_month, approved, file_name, file_hash, payload }
//              -> saves the file as a STAGED batch and returns its preview.
//                 Writes nothing to products.
//   list     {}                       -> recent batches (without their payload)
//   preview  { batch_id }             -> the stored preview
//   apply    { batch_id, mark_approved } -> writes the batch to the product
//              tables. A draft batch is refused unless mark_approved is true.
//   discard  { batch_id }             -> a STAGED batch is dropped (SUPERSEDED)
//   export   { kind, models | batch_id } -> the data to lay out into a New Arrival
//              sheet or a New Template (read-only, sql/96)
//   generated_batches {}              -> the Wholesale (WS-) batches, with how many items have usable copy
//   export_generated { batch_id }     -> one Wholesale batch's AI copy as a New Arrival sheet's data
//              (review_required / failed items are returned in `skipped`, sql/109)
//
// Editor and admin only, resolved from the caller's own access token.
// =============================================================
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json" },
  });
}

const EDITOR_ROLES = ["editor", "admin"];
async function callerRole(req: Request): Promise<{ role: string; active: boolean; display_name: string } | null> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const userResp = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
  });
  const user = userResp.ok ? await userResp.json().catch(() => null) : null;
  if (!user?.id) return null;
  const roleResp = await fetch(
    `${SB_URL}/rest/v1/app_users?user_id=eq.${user.id}&select=role,active,display_name`,
    { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } },
  );
  const rows = roleResp.ok ? await roleResp.json().catch(() => []) : [];
  return rows?.[0] ?? null;
}

async function rpc(name: string, args: Record<string, unknown>) {
  const resp = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    throw new Error(msg);
  }
  return text ? JSON.parse(text) : null;
}

async function restGet(path: string) {
  const resp = await fetch(`${SB_URL}/rest/v1/${path}`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
  });
  if (!resp.ok) throw new Error(await resp.text());
  return await resp.json();
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ROWS = 3000;
const KEEP_TEMPLATES = 5;   // the server keeps this many New Template files, newest month first
const MAX_TEMPLATE_BYTES = 5_000_000;

function fromBase64(b64: string): Uint8Array {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return new Uint8Array(0); }
}
// in chunks: String.fromCharCode(...bigArray) overflows the call stack
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* empty body */ }

  const role = await callerRole(req);
  if (!role?.active || !EDITOR_ROLES.includes(role.role)) {
    return json({ error: "Your account doesn't have permission to import content - ask an admin for editor access." }, 403);
  }
  const who = (role.display_name || "").trim() || "unknown";

  try {
    const action = String(payload.action ?? "");

    if (action === "stage") {
      const kind = String(payload.kind ?? "");
      if (!["NEW_ARRIVAL", "NEW_TEMPLATE"].includes(kind)) return json({ error: `Unknown kind "${kind}".` }, 400);
      const month = String(payload.release_month ?? "");
      if (!/^\d{4}-\d{2}$/.test(month)) return json({ error: "release_month must look like 2026-10." }, 400);
      const body = payload.payload as Record<string, unknown> | undefined;
      const list = kind === "NEW_ARRIVAL" ? body?.items : body?.rows;
      if (!body || !Array.isArray(list) || list.length === 0) {
        return json({ error: kind === "NEW_ARRIVAL" ? "payload.items must be a non-empty array." : "payload.rows must be a non-empty array." }, 400);
      }
      if (list.length > MAX_ROWS) return json({ error: `More than ${MAX_ROWS} rows in one file.` }, 400);
      const out = await rpc("ci_stage", {
        p_kind: kind,
        p_release_month: month,
        p_approved: payload.approved === true,
        p_file_name: payload.file_name ?? null,
        p_file_hash: payload.file_hash ?? null,
        p_created_by: who,
        p_payload: body,
      });
      return json(out);
    }

    if (action === "list") {
      const rows = await restGet(
        "content_import_batches?select=id,kind,release_month,status,approved,file_name,created_by,created_at,applied_by,applied_at,summary" +
        "&order=created_at.desc&limit=15",
      );
      return json({ batches: rows });
    }

    const batchId = String(payload.batch_id ?? "");
    if (["preview", "apply", "discard"].includes(action) && !UUID.test(batchId)) {
      return json({ error: "batch_id is required." }, 400);
    }

    if (action === "preview") {
      const rows = await restGet(
        `content_import_batches?id=eq.${batchId}&select=id,kind,release_month,status,approved,file_name,created_by,created_at,applied_at,preview,summary`,
      );
      if (!rows.length) return json({ error: "No such batch." }, 404);
      return json(rows[0]);
    }

    if (action === "apply") {
      const out = await rpc("ci_apply", { p_batch_id: batchId, p_mark_approved: payload.mark_approved === true, p_by: who });
      return json({ batch_id: batchId, summary: out });
    }

    // What the Export section lays out into a New Arrival sheet or a New Template
    // (sql/96). Either a pasted list of models or the models of one batch.
    if (action === "export") {
      const kind = String(payload.kind ?? "");
      if (!["NEW_ARRIVAL", "NEW_TEMPLATE"].includes(kind)) return json({ error: `Unknown kind "${kind}".` }, 400);
      const bid = payload.batch_id ? String(payload.batch_id) : null;
      if (bid && !UUID.test(bid)) return json({ error: "batch_id is not valid." }, 400);
      const models = Array.isArray(payload.models)
        ? payload.models.map((m) => String(m).trim()).filter(Boolean)
        : null;
      if (!bid && (!models || !models.length)) return json({ error: "Give a list of model numbers or a batch." }, 400);
      if (models && models.length > MAX_ROWS) return json({ error: `More than ${MAX_ROWS} model numbers.` }, 400);
      const out = await rpc("ci_export", { p_kind: kind, p_models: bid ? null : models, p_batch_id: bid });
      return json(out);
    }

    // Export Generated Content (sql/109): the Wholesale batches to pick from, and one batch's
    // AI copy laid out like a New Arrival sheet (J = description, K = bullets). Read-only.
    if (action === "generated_batches") {
      return json({ batches: await rpc("ci_generated_batches", {}) });
    }
    if (action === "export_generated") {
      const bid = String(payload.batch_id ?? "");
      if (!UUID.test(bid)) return json({ error: "batch_id is not valid." }, 400);
      return json(await rpc("ci_export_generated", { p_batch_id: bid, p_same_style: payload.same_style !== false }));
    }
    // The same batch's AI-picked website filter attributes, as New Template rows (sql/111).
    if (action === "export_generated_template") {
      const bid = String(payload.batch_id ?? "");
      if (!UUID.test(bid)) return json({ error: "batch_id is not valid." }, 400);
      return json(await rpc("ci_export_generated_template", { p_batch_id: bid, p_same_style: payload.same_style !== false }));
    }

    // The New Template files, kept on the server so an export does not need an upload (sql/112).
    // save_template: stored when a New Template is staged (or when a person keeps one from the
    // Export tab); the same file (same sha256) is stored once. templates / get_template: what the
    // Export tab offers, newest month first; the file's bytes come back base64 after the same
    // editor / admin check, the bucket itself is private.
    if (action === "save_template") {
      const fileName = String(payload.file_name ?? "").trim().slice(0, 200) || "template.xlsx";
      const month = String(payload.release_month ?? "");
      if (!/^\d{4}-\d{2}$/.test(month)) return json({ error: "release_month must look like 2026-10." }, 400);
      const bytes = fromBase64(String(payload.file_base64 ?? ""));
      if (bytes.length < 100 || bytes.length > MAX_TEMPLATE_BYTES) return json({ error: "The file is empty or over 5 MB." }, 400);
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return json({ error: "That is not an .xlsx file." }, 400);
      const sha = await sha256Hex(bytes);
      const have = await restGet(`content_templates?sha256=eq.${sha}&select=id,file_name,release_month,size_bytes,created_at`);
      if (have.length) return json({ saved: false, already: true, template: have[0] });
      const path = `templates/${sha}.xlsx`;
      const up = await fetch(`${SB_URL}/storage/v1/object/content-templates/${path}`, {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "x-upsert": "true",
                   "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
        body: bytes,
      });
      if (!up.ok) throw new Error("Could not store the file: " + await up.text());
      const ins = await fetch(`${SB_URL}/rest/v1/content_templates`, {
        method: "POST",
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "content-type": "application/json", Prefer: "return=representation" },
        body: JSON.stringify({ sha256: sha, file_name: fileName, release_month: month, size_bytes: bytes.length, storage_path: path, uploaded_by: who }),
      });
      if (!ins.ok) throw new Error(await ins.text());
      const row = (await ins.json())[0];
      // only the newest KEEP_TEMPLATES stay (newest month first); older rows and their files go
      const extra = await restGet(`content_templates?select=id,storage_path&order=release_month.desc,created_at.desc&offset=${KEEP_TEMPLATES}&limit=100`);
      for (const old of extra) {
        await fetch(`${SB_URL}/storage/v1/object/content-templates/${old.storage_path}`, {
          method: "DELETE", headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
        });
        await fetch(`${SB_URL}/rest/v1/content_templates?id=eq.${old.id}`, {
          method: "DELETE", headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
        });
      }
      if (extra.some((o: { id: string }) => o.id === row.id)) {
        return json({ error: `Not kept: the server keeps only the newest ${KEEP_TEMPLATES} templates and this file's month (${month}) is older than all of them.` }, 400);
      }
      return json({ saved: true, template: { id: row.id, file_name: row.file_name, release_month: row.release_month, size_bytes: row.size_bytes, created_at: row.created_at } });
    }
    if (action === "templates") {
      const rows = await restGet("content_templates?select=id,file_name,release_month,size_bytes,uploaded_by,created_at&order=release_month.desc,created_at.desc&limit=" + KEEP_TEMPLATES);
      return json({ templates: rows });
    }
    if (action === "get_template") {
      const id = String(payload.id ?? "");
      if (id && !UUID.test(id)) return json({ error: "id is not valid." }, 400);
      const rows = await restGet(
        "content_templates?select=id,file_name,release_month,storage_path" +
        (id ? `&id=eq.${id}` : "&order=release_month.desc,created_at.desc") + "&limit=1",
      );
      if (!rows.length) return json({ template: null });
      const dl = await fetch(`${SB_URL}/storage/v1/object/content-templates/${rows[0].storage_path}`, {
        headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
      });
      if (!dl.ok) throw new Error("Could not read the stored file: " + await dl.text());
      return json({ template: { id: rows[0].id, file_name: rows[0].file_name, release_month: rows[0].release_month },
                    file_base64: toBase64(new Uint8Array(await dl.arrayBuffer())) });
    }

    if (action === "discard") {
      await rpc("ci_discard", { p_batch_id: batchId });
      return json({ batch_id: batchId, discarded: true });
    }

    return json({ error: `Unknown action "${action}".` }, 400);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return json({ error: msg, draft: msg.startsWith("DRAFT:") }, msg.startsWith("DRAFT:") ? 409 : 502);
  }
});
