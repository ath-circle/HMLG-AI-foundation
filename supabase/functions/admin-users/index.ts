// =============================================================
// admin-users · create/list/edit/deactivate accounts in app_users,
// backing the /admin page
//
// Every action needs the CALLER's own Supabase Auth access token (not the
// publishable key) in Authorization — the browser gets this for free from
// supabase-js's sb.functions.invoke() once someone is signed in. The
// function resolves that token to a user id via GoTrue's /auth/v1/user,
// then checks app_users for role = 'admin' and active = true before doing
// anything. Reject everyone else, including a signed-in reviewer/editor.
//
// Creating/deleting an Auth user and setting passwords requires the GoTrue
// Admin API, which only the service role key can call — that key lives
// only in this function's server environment and never reaches a browser.
//
// Env vars: SB_URL / SUPABASE_URL, SB_SERVICE_ROLE_KEY / SUPABASE_SERVICE_ROLE_KEY
//           (same platform-injected pair every other function here uses).
// =============================================================

const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// admin is deliberately not grantable through this page at all — neither on
// a new account nor by editing an existing one. It has to be set directly
// in Supabase. This keeps "who can manage everyone else's access" out of
// reach of a UI click, even an admin's own.
const ASSIGNABLE_ROLES = ["reviewer", "editor"] as const;
type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

// -------------------------------------------------------------
// Thin PostgREST helpers against app_users, always with the service role
// key — this function does its own admin check up front instead of relying
// on RLS, since it needs to read/write rows RLS would otherwise hide from
// a non-admin (there's no "caller" role concept in a service-role request).
// -------------------------------------------------------------
async function pg(path: string, init: RequestInit = {}) {
  const resp = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
      ...(init.headers ?? {}),
    },
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    throw new HttpError(resp.status === 409 ? 409 : 500, msg || `PostgREST ${resp.status}`);
  }
  return text ? JSON.parse(text) : null;
}

// GoTrue Admin API — user accounts themselves, separate from the app_users
// profile row. Same service-role key, different base path.
async function authAdmin(path: string, init: RequestInit = {}) {
  const resp = await fetch(`${SB_URL}/auth/v1/admin/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY,
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try { msg = JSON.parse(text).msg ?? JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    throw new HttpError(resp.status, msg || `Auth admin API ${resp.status}`);
  }
  return text ? JSON.parse(text) : null;
}

// Resolves the caller's own access token (sent by sb.functions.invoke() once
// someone is signed in) to their Supabase Auth user id. Returns null for a
// missing/expired/invalid token rather than throwing, so callers can turn
// that into one consistent 401.
async function callerUserId(req: Request): Promise<string | null> {
  const header = req.headers.get("Authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const resp = await fetch(`${SB_URL}/auth/v1/user`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) return null;
  const data = await resp.json().catch(() => null);
  return data?.id ?? null;
}

// Every action in this function is admin-only — there is no read-only tier,
// since the whole point is managing who gets in at all.
async function requireAdmin(req: Request): Promise<string> {
  const uid = await callerUserId(req);
  if (!uid) throw new HttpError(401, "Not signed in.");
  const rows = await pg(`app_users?user_id=eq.${uid}&select=role,active`);
  const row = rows?.[0];
  if (!row || !row.active || row.role !== "admin") {
    throw new HttpError(403, "Admin access required.");
  }
  return uid;
}

// -------------------------------------------------------------
// Actions
// -------------------------------------------------------------

async function handleList() {
  const rows = await pg(
    "app_users?select=user_id,display_name,email,role,active,created_at&order=created_at.asc",
  );
  return json({ users: rows });
}

interface CreatePayload {
  email?: string;
  password?: string;
  display_name?: string;
  role?: string;
}

async function handleCreate(payload: CreatePayload) {
  const email = String(payload.email ?? "").trim().toLowerCase();
  const password = String(payload.password ?? "");
  const display_name = String(payload.display_name ?? "").trim();
  const role = String(payload.role ?? "reviewer") as AssignableRole;

  if (!email) throw new HttpError(400, "Email is required.");
  if (!display_name) throw new HttpError(400, "Display name is required.");
  if (password.length < 8) throw new HttpError(400, "Password must be at least 8 characters.");
  if (!ASSIGNABLE_ROLES.includes(role)) {
    throw new HttpError(400, `New accounts can only be created as ${ASSIGNABLE_ROLES.join(" or ")} here — admin has to be granted directly in Supabase.`);
  }

  // email_confirm skips the "confirm your email" step — this is an
  // internally-issued account, not a public signup, so there is no address
  // to verify ownership of.
  const authUser = await authAdmin("users", {
    method: "POST",
    body: JSON.stringify({ email, password, email_confirm: true }),
  });

  const [row] = await pg("app_users", {
    method: "POST",
    body: JSON.stringify([{ user_id: authUser.id, display_name, email, role, active: true }]),
  });

  return json({ user: row });
}

interface UpdatePayload {
  user_id?: string;
  display_name?: string;
  role?: string;
  active?: boolean;
}

async function getRole(userId: string): Promise<string | null> {
  const [existing] = await pg(`app_users?user_id=eq.${userId}&select=role`);
  return existing?.role ?? null;
}

async function handleUpdate(payload: UpdatePayload) {
  const userId = String(payload.user_id ?? "");
  if (!userId) throw new HttpError(400, "user_id is required.");

  // An admin row is untouchable here beyond its display name — not just its
  // role. Disabling one is functionally the same as removing admin access,
  // so it gets the same "do it directly in Supabase" answer.
  if (payload.role !== undefined || payload.active !== undefined) {
    const role = await getRole(userId);
    if (role === null) throw new HttpError(404, "No account with that id.");
    if (role === "admin") {
      throw new HttpError(400, "This account is an admin — its role and active status can't be changed here.");
    }
  }

  const patch: Record<string, unknown> = {};
  if (payload.display_name !== undefined) patch.display_name = String(payload.display_name).trim();
  if (payload.role !== undefined) {
    if (!ASSIGNABLE_ROLES.includes(payload.role as AssignableRole)) {
      throw new HttpError(400, "admin can't be granted or changed here — do that directly in Supabase.");
    }
    patch.role = payload.role;
  }
  if (payload.active !== undefined) patch.active = Boolean(payload.active);
  if (Object.keys(patch).length === 0) throw new HttpError(400, "Nothing to update.");

  const [row] = await pg(`app_users?user_id=eq.${userId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  if (!row) throw new HttpError(404, "No account with that id.");
  return json({ user: row });
}

interface ResetPasswordPayload {
  user_id?: string;
  new_password?: string;
}

async function handleResetPassword(payload: ResetPasswordPayload) {
  const userId = String(payload.user_id ?? "");
  const newPassword = String(payload.new_password ?? "");
  if (!userId) throw new HttpError(400, "user_id is required.");
  if (newPassword.length < 8) throw new HttpError(400, "Password must be at least 8 characters.");

  await authAdmin(`users/${userId}`, {
    method: "PUT",
    body: JSON.stringify({ password: newPassword }),
  });
  return json({ ok: true });
}

interface DeletePayload {
  user_id?: string;
}

async function handleDelete(payload: DeletePayload, callerUid: string) {
  const userId = String(payload.user_id ?? "");
  if (!userId) throw new HttpError(400, "user_id is required.");
  if (userId === callerUid) throw new HttpError(400, "You can't delete your own account.");

  // Same rule as changing an admin's role/active status: not through this
  // page, for anyone's admin account — not just the caller's own. Otherwise
  // one admin could still remove another admin's access by deleting the
  // account outright instead of touching its role.
  const role = await getRole(userId);
  if (role === null) throw new HttpError(404, "No account with that id.");
  if (role === "admin") throw new HttpError(400, "This account is an admin — it can't be deleted here.");

  // Deletes the Auth user; app_users.user_id has "on delete cascade" onto
  // auth.users, so the profile row goes with it — one call, no orphan row.
  await authAdmin(`users/${userId}`, { method: "DELETE" });
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  let payload: Record<string, unknown> = {};
  try { payload = await req.json(); } catch { /* empty body */ }
  const action = String(payload.action ?? "list");

  try {
    const callerUid = await requireAdmin(req);
    if (action === "list") return await handleList();
    if (action === "create") return await handleCreate(payload as CreatePayload);
    if (action === "update") return await handleUpdate(payload as UpdatePayload);
    if (action === "reset_password") return await handleResetPassword(payload as ResetPasswordPayload);
    if (action === "delete") return await handleDelete(payload as DeletePayload, callerUid);
    return json({ error: `Unknown action "${action}".` }, 400);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
});
