// =============================================================
// prompt-assistant/airtable.ts · a small Airtable REST client.
//
// `fetch` is injected, so the same code runs in the Edge Function (real
// fetch) and in the tests / local dev server (a fake Airtable).
// =============================================================
import type { AirtableRecord } from "./fields.ts";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class AirtableError extends Error {
  status: number;
  body: string;
  constructor(status: number, message: string, body: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export interface MetaField { id: string; name: string; type: string; options?: { choices?: { name: string }[] } }
export interface MetaTable { id: string; name: string; fields: MetaField[] }

export class Airtable {
  fetchFn: FetchFn;
  token: string;
  baseId: string;

  constructor(fetchFn: FetchFn, token: string, baseId: string) {
    this.fetchFn = fetchFn;
    this.token = token;
    this.baseId = baseId;
  }

  // another client for the same base with a different token (the optional
  // schema-write token is only ever used to create select options)
  withToken(token: string): Airtable {
    return new Airtable(this.fetchFn, token, this.baseId);
  }

  async request(url: string, init: RequestInit = {}, attempt = 0): Promise<any> {
    const resp = await this.fetchFn(url, {
      ...init,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    // Airtable allows 5 requests/second/base; back off and retry a few times.
    if (resp.status === 429 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
      return this.request(url, init, attempt + 1);
    }
    const text = await resp.text();
    if (!resp.ok) {
      let msg = text;
      try { const j = JSON.parse(text); msg = j?.error?.message ? `${j.error.type ?? "ERROR"}: ${j.error.message}` : text; } catch { /* keep raw */ }
      throw new AirtableError(resp.status, `Airtable ${init.method ?? "GET"} ${url.replace(/^https:\/\/api\.airtable\.com\/v0\//, "")}: ${msg}`, text);
    }
    return text ? JSON.parse(text) : null;
  }

  tableUrl(table: string, id?: string): string {
    return `https://api.airtable.com/v0/${this.baseId}/${encodeURIComponent(table)}${id ? "/" + id : ""}`;
  }

  async listAll(table: string): Promise<AirtableRecord[]> {
    const out: AirtableRecord[] = [];
    let offset: string | undefined;
    do {
      const page = await this.request(this.tableUrl(table) + (offset ? `?offset=${encodeURIComponent(offset)}` : ""));
      out.push(...((page?.records ?? []) as AirtableRecord[]));
      offset = page?.offset;
    } while (offset);
    return out;
  }

  get(table: string, id: string): Promise<AirtableRecord> {
    return this.request(this.tableUrl(table, id));
  }

  create(table: string, fields: Record<string, unknown>, typecast = false): Promise<AirtableRecord> {
    return this.request(this.tableUrl(table), { method: "POST", body: JSON.stringify({ fields, ...(typecast ? { typecast: true } : {}) }) });
  }

  patch(table: string, id: string, fields: Record<string, unknown>, typecast = false): Promise<AirtableRecord> {
    return this.request(this.tableUrl(table, id), { method: "PATCH", body: JSON.stringify({ fields, ...(typecast ? { typecast: true } : {}) }) });
  }

  async remove(table: string, id: string): Promise<void> {
    await this.request(this.tableUrl(table, id), { method: "DELETE" });
  }

  async metaTables(): Promise<MetaTable[]> {
    const data = await this.request(`https://api.airtable.com/v0/meta/bases/${this.baseId}/tables`);
    return (data?.tables ?? []) as MetaTable[];
  }
}

export const choicesOf = (tables: MetaTable[], table: { id?: string; name?: string }, field: string): string[] => {
  const t = tables.find((x) => (table.id ? x.id === table.id : x.name === table.name));
  const f = t?.fields.find((x) => x.name === field);
  return (f?.options?.choices ?? []).map((c) => c.name);
};
