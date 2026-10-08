// =============================================================
// mapping-ai  ·  字段对照页的「AI 起草」
//
//   draft   { mapping_set_id, limit? }  -> 起草一批还没有规则的格子
//   values  { mapping_set_id, limit? }  -> 给「查对照表」起草对照（我们的写法 → 平台选项）
//
// 每次调用只做一小批（一次模型调用），页面循环调用直到 remaining = 0。
// 这样单次请求远低于 Edge Function 的时长上限，中途关页面也不丢已起草的部分。
//
// 信任边界：
//   浏览器带的是用户自己的登录 token，本函数用它原样调数据库 RPC，
//   所以权限完全由数据库决定（mapping_ai_* 都要求 editor/admin）。
//   这里不用 service role；函数唯一保管的秘密是 OpenAI key。
//   AI 的输出只写进 mapping_rule_proposals，真正的规则要人点「采用」。
//
// Env: OPENAI_API_KEY；可选 MAPPING_MODEL（默认 gpt-5.6-terra）、MAPPING_REASONING（默认 low）
// =============================================================

const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const MODEL = Deno.env.get("MAPPING_MODEL") ?? "gpt-5.6-terra";
const REASONING = Deno.env.get("MAPPING_REASONING") ?? "low";
const OPENAI_TIMEOUT_MS = 130_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

type Json = Record<string, any>;

// ---------- 数据库：用调用者自己的 token ----------
async function rpc(auth: string, name: string, args: Json): Promise<any> {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SB_ANON, Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* keep raw */ }
    const err = new Error(msg) as Error & { status?: number };
    err.status = r.status === 401 || r.status === 403 ? 403 : 400;
    throw err;
  }
  return text ? JSON.parse(text) : null;
}

// ---------- 模型 ----------
async function callModel(system: string, user: string, schemaName: string, schema: Json): Promise<Json> {
  const body: Json = {
    model: MODEL,
    messages: [{ role: "system", content: system }, { role: "user", content: user }],
    response_format: { type: "json_schema", json_schema: { name: schemaName, strict: true, schema } },
    max_completion_tokens: 20000,
  };
  if (REASONING) body.reasoning_effort = REASONING;
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 400)}`);
  const data = await r.json();
  const content = data.choices?.[0]?.message?.content ?? "";
  try { return JSON.parse(content); } catch { throw new Error("模型没有返回有效的 JSON"); }
}

const nullable = (t: string, extra: Json = {}) => ({ type: [t, "null"], ...extra });

// =============================================================
// draft：起草规则
// =============================================================
const METHODS = ["PASSTHROUGH", "REGEX_EXTRACT", "ARITHMETIC", "UNIT_CONVERT", "LOOKUP", "TEXT_TEMPLATE"];
const UNITS = ["in", "cm", "mm", "ft", "m", "lb", "kg", "oz", "g"];
const GEN_PART = /^(product_name|product_description|romance_copy|item_highlight|feature_bullets\[[0-7]\])$/;   // romance_copy = the old name of product_description
// 查对照表只适合写法少的字段；超过这个数就是长文本，每个产品都不一样
const LOOKUP_MAX_DISTINCT = 60;

const RULE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answers"],
  properties: {
    answers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["i", "decision", "source_type", "method", "field_code", "nth", "op", "operand", "decimals",
                   "from_unit", "to_unit", "template", "static_value", "generated_part", "image_nth",
                   "relation_mode", "confidence", "rationale"],
        properties: {
          i: { type: "integer" },
          decision: { type: "string", enum: ["RULE", "LEAVE_BLANK"] },
          source_type: nullable("string", { enum: ["CANONICAL", "STATIC", "GENERATED", "ASSET", "RELATION", null] }),
          method: nullable("string", { enum: [...METHODS, null] }),
          field_code: nullable("string"),
          nth: nullable("integer"),
          op: nullable("string", { enum: ["*", "/", "+", "-", null] }),
          operand: nullable("number"),
          decimals: nullable("integer"),
          from_unit: nullable("string", { enum: [...UNITS, null] }),
          to_unit: nullable("string", { enum: [...UNITS, null] }),
          template: nullable("string"),
          static_value: nullable("string"),
          generated_part: nullable("string"),
          image_nth: nullable("integer"),
          relation_mode: nullable("string", { enum: ["count", "list", null] }),
          confidence: { type: "string", enum: ["HIGH", "MEDIUM", "LOW"] },
          rationale: { type: "string" },
        },
      },
    },
  },
};

const RULE_SYSTEM = `You configure how a furniture company's product data fills the cells of a marketplace's
bulk-listing spreadsheet template. The company is Homelegance, a US furniture manufacturer; the brand and
manufacturer name is "Homelegance". For each template field you are given, decide the fill rule.

A rule is ONE of these, and nothing else (keep it simple; a human reviewer approves every rule):

source_type CANONICAL — a field from our product data ("catalog" below), then one method:
  PASSTHROUGH    use the value as is.                                   needs field_code
  REGEX_EXTRACT  take the Nth number found in the text.                 needs field_code, nth
  ARITHMETIC     take the Nth number, then * / + - a constant.          needs field_code, nth, op, operand, decimals(optional)
  UNIT_CONVERT   take the Nth number, convert units.                    needs field_code, nth, from_unit, to_unit, decimals(optional)
  LOOKUP         translate our wording into one of the field's allowed values via a translation table
                 (the table itself is drafted in a later step).         needs field_code
                 Only for a source field with few different values ("distinct" in the catalog, at most ~${LOOKUP_MAX_DISTINCT}),
                 such as a color, material or yes/no. Long free text (description, long_description, features)
                 has a different value per product and can never be translated this way.
  TEXT_TEMPLATE  combine fields into text, e.g. "{collection_name} {fabric_color}". needs template (field codes in braces)
source_type STATIC     — the same value for every product.              needs static_value
source_type GENERATED  — reviewed AI marketing copy for this marketplace. needs generated_part, one of:
                 product_name | product_description | item_highlight | feature_bullets[0] … feature_bullets[7]
source_type ASSET      — product image URL. On the primary sheet: image_nth (1 = main image).
                 On an image child sheet (sheet ≠ PRIMARY) leave image_nth null: one row per extra image is automatic.
source_type RELATION   — items inside a set/bundle. relation_mode "count" (total pieces; a non-set counts as 1)
                 or "list" (component model numbers).
decision LEAVE_BLANK   — nothing in our data fits; the cell stays empty.

How to decide:
- Only use catalog fields that actually have data for this category ("filled" > 0). Look at the samples to
  understand the format before choosing a method.
- setup_size_raw is the assembled product size, usually "W x D x H" in inches (e.g. "30.5 x 31.5 x 33.5H"):
  width = number 1, depth = number 2, height = number 3. carton_dimension_raw is the shipping carton, same
  order. gross_weight = shipping weight (lb), net_weight = product weight (lb). model_number is our SKU.
  Check the samples; if the format differs, follow the samples.
- Our data is in inches and pounds. If the target field's name, unit or help text asks for cm, mm, kg etc.,
  use UNIT_CONVERT. If it wants a bare number and the source has text, use REGEX_EXTRACT.
- Customer-facing text (titles, product names, descriptions, marketing copy, bullets/features, highlights)
  comes from GENERATED. A repeated field (inst 2, 3 …) of bullets maps to feature_bullets[inst-1].
- Fields with allowed values whose source is free text or yes/no → LOOKUP (the table maps our values to
  theirs). If one allowed value is right for every product of this company, use STATIC with that exact value.
- STATIC is only for true company-wide constants (brand, manufacturer, standard compliance answers such as
  "Does Not Apply"/"No" where that is clearly the company's standing answer, lead time). Never invent a
  product-specific fact (material, color, size, price, certification) as a constant.
- Identifiers the marketplace assigns, prices/costs, UPC/GTIN, and things we have no data for → LEAVE_BLANK,
  and say in the rationale what data would be needed. Do not guess.
- Images: main image fields → ASSET image_nth 1; "additional image N" fields → image_nth N+1.
- Follow the approved example rules when a field means the same thing.
- past_values are what we actually submitted in this cell before, for a few other products. Use them to learn
  the expected format and the company's standing answers (e.g. "Y"/"N" vs "Yes"/"No", brand name, units).
  If past values differ per product, the cell is product-specific: find the catalog field that produces it,
  never copy one product's value as a constant.
- confidence: HIGH only if the meaning is unambiguous and the data clearly fits; LOW if you are unsure.
- rationale: Simplified Chinese, at most 50 characters, plain words for a non-technical reviewer
  (say where the value comes from and why). Put null in every parameter that the chosen rule does not use.
Answer every field index you are given, exactly once.`;

function trimAllowed(a: string[]) {
  return a.length > 60 ? [...a.slice(0, 60), `… (${a.length} options in total)`] : a;
}

function matchAllowed(allowed: string[], v: string | null): string | null {
  if (!v) return null;
  if (!allowed.length) return v;
  if (allowed.includes(v)) return v;
  const hit = allowed.find((a) => a.trim().toLowerCase() === v.trim().toLowerCase());
  return hit ?? null;
}

type Built = { kind: "RULE" | "LEAVE_BLANK"; rule?: Json; problem?: string };

function buildRule(f: Json, a: Json, catalog: Map<string, Json>): Built {
  if (a.decision !== "RULE") return { kind: "LEAVE_BLANK" };
  const child = f.sheet !== "PRIMARY";
  const expand = { filter: { asset_type: "PRODUCT" }, skip: 1, max: 19 };
  const rule: Json = {
    source_type: a.source_type, source_refs: [], source_config: {},
    transform_code: "PASSTHROUGH", transform_config: {},
    static_value: null, output_path: null, expand_config: null,
  };
  const allowed: string[] = f.allowed ?? [];
  switch (a.source_type) {
    case "STATIC": {
      const v = matchAllowed(allowed, a.static_value);
      if (!v) return { kind: "LEAVE_BLANK", problem: `固定值「${a.static_value ?? ""}」不在平台选项里` };
      rule.transform_code = "CONSTANT";
      rule.static_value = v;
      return { kind: "RULE", rule };
    }
    case "GENERATED": {
      const p = String(a.generated_part ?? "").replace(/^\$\./, "");
      if (!GEN_PART.test(p)) return { kind: "LEAVE_BLANK", problem: `文案部分「${p}」无效` };
      rule.output_path = "$." + (p === "romance_copy" ? "product_description" : p);
      return { kind: "RULE", rule };
    }
    case "ASSET":
      if (child) { rule.source_config = { asset_type: "PRODUCT" }; rule.expand_config = expand; }
      else rule.source_config = { asset_type: "PRODUCT", nth: Math.max(Number(a.image_nth) || 1, 1) };
      return { kind: "RULE", rule };
    case "RELATION":
      rule.transform_config = { mode: a.relation_mode === "list" ? "list" : "count" };
      return { kind: "RULE", rule };
    case "CANONICAL": {
      const m = METHODS.includes(a.method) ? a.method : "PASSTHROUGH";
      rule.transform_code = m;
      if (m === "TEXT_TEMPLATE") {
        const tpl = String(a.template ?? "");
        const refs = [...new Set([...tpl.matchAll(/\{([a-z0-9_]+)\}/g)].map((x) => x[1]))];
        if (!refs.length || refs.some((r) => !catalog.has(r))) {
          return { kind: "LEAVE_BLANK", problem: `拼接格式里的字段不存在：${tpl}` };
        }
        rule.transform_config = { template: tpl };
        rule.source_refs = refs;
      } else {
        if (!catalog.has(a.field_code)) return { kind: "LEAVE_BLANK", problem: `产品字段「${a.field_code ?? ""}」不存在` };
        if (m === "LOOKUP" && (catalog.get(a.field_code)!.distinct ?? 0) > LOOKUP_MAX_DISTINCT) {
          return { kind: "LEAVE_BLANK", problem: `「${a.field_code}」是长文本，每个产品写法都不一样，没法用对照表翻译` };
        }
        rule.source_refs = [a.field_code];
        const nth = Math.max(Number(a.nth) || 1, 1);
        const dec = Number.isInteger(a.decimals) ? { decimals: a.decimals } : {};
        if (m === "REGEX_EXTRACT") rule.transform_config = { nth };
        if (m === "ARITHMETIC") {
          if (typeof a.operand !== "number" || !["*", "/", "+", "-"].includes(a.op) || (a.op === "/" && a.operand === 0)) {
            return { kind: "LEAVE_BLANK", problem: "计算缺少运算或数值" };
          }
          rule.transform_config = { nth, op: a.op, operand: a.operand, ...dec };
        }
        if (m === "UNIT_CONVERT") {
          if (!UNITS.includes(a.from_unit) || !UNITS.includes(a.to_unit)) return { kind: "LEAVE_BLANK", problem: "换算缺少单位" };
          rule.transform_config = { nth, from: a.from_unit, to: a.to_unit, ...dec };
        }
      }
      if (child) rule.expand_config = expand;
      return { kind: "RULE", rule };
    }
  }
  return { kind: "LEAVE_BLANK", problem: "规则类型无效" };
}

async function draft(auth: string, setId: string, limit: number) {
  const ctx = await rpc(auth, "mapping_ai_context", { p_mapping_set_id: setId, p_limit: limit });
  const fields: Json[] = ctx.fields ?? [];
  if (!fields.length) return { saved: 0, remaining: 0 };

  const catalogCodes = new Map<string, Json>((ctx.catalog ?? []).map((c: Json) => [c.code, c]));
  // 这个模板以前真实提交过的值（历史填好的表），给模型当格式和惯例参考
  const past: Json = await rpc(auth, "mapping_past_values", { p_mapping_set_id: setId }).catch(() => ({}));
  const user = JSON.stringify({
    marketplace: `${ctx.set.marketplace_name} (${ctx.set.marketplace})`,
    template_category: ctx.set.category,
    products_in_category: ctx.products,
    products_with_reviewed_copy: ctx.listings,
    products_with_images: ctx.with_images,
    products_that_are_sets: ctx.sets,
    catalog: ctx.catalog,
    approved_example_rules: ctx.examples,
    fields: fields.map((f, i) => ({
      i, sheet: f.sheet, key: f.key, inst: f.inst, name: f.name, group: f.group, help: f.help,
      type: f.type_raw || f.type, unit: f.unit, requirement: f.req,
      multi_value: f.multi ? (f.delim || ";") : undefined,
      allowed_values: f.allowed?.length ? trimAllowed(f.allowed) : undefined,
      template_default: f.default || undefined,
      past_values: past[`${f.sheet}|${f.key}|${f.inst}`] ?? undefined,
    })),
  });

  const out = await callModel(RULE_SYSTEM, user, "field_rules", RULE_SCHEMA);
  const byIndex = new Map<number, Json>();
  for (const a of out.answers ?? []) if (!byIndex.has(a.i)) byIndex.set(a.i, a);

  const items: Json[] = [];
  fields.forEach((f, i) => {
    const a = byIndex.get(i);
    if (!a) return; // 没回答的格子留在待办里，下一轮再起草
    const b = buildRule(f, a, catalogCodes);
    const src = b.rule?.source_type;
    const dependsOnAllowed = src === "STATIC" || b.rule?.transform_code === "LOOKUP";
    const common = ctx.set.common_id && f.n_tpl > 1 && (f.av_same || !dependsOnAllowed);
    items.push({
      target_set_id: common ? ctx.set.common_id : ctx.set.id,
      sheet: f.sheet, key: f.key, inst: f.inst,
      kind: b.kind, rule: b.rule ?? null,
      confidence: b.problem ? "LOW" : a.confidence,
      rationale: b.problem ? `${b.problem}；AI 原意：${a.rationale}` : a.rationale,
    });
  });

  const res = await rpc(auth, "mapping_ai_save", { p_mapping_set_id: setId, p_items: items, p_model: MODEL });
  return { saved: res.saved, remaining: Math.max(ctx.remaining - items.length, 0) };
}

// =============================================================
// values：起草对照表
// =============================================================
const VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["tables"],
  properties: {
    tables: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["i", "pairs"],
        properties: {
          i: { type: "integer" },
          pairs: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["source", "target"],
              properties: { source: { type: "string" }, target: nullable("string") },
            },
          },
        },
      },
    },
  },
};

const VALUE_SYSTEM = `You build translation tables for a furniture company's marketplace listings. For each table you get
a marketplace field, its allowed values, and the values that appear in our product data (with product counts).
Map every one of our values to the single best allowed value, copied exactly as written in allowed_values.
- Match meaning, not spelling: "Grey" → "Gray", "True" → "Yes", "Microfiber, Polyester" → the closest main material.
- If our value lists several things and the field takes one, choose the dominant/first one.
- If no allowed value is a reasonable match, set target to null — do not force a wrong answer.
- If the field has no allowed values, write a clean customer-facing value in target.
Return every one of our values exactly once, with source copied exactly as given.`;

async function values(auth: string, setId: string, limit: number) {
  const q = await rpc(auth, "mapping_ai_value_queue", { p_mapping_set_id: setId, p_limit: limit });
  const items: Json[] = q.items ?? [];
  if (!items.length) return { saved: 0, remaining: 0 };

  const work = items.filter((it) => (it.values ?? []).length);
  const pairsByIndex = new Map<number, Json[]>();
  if (work.length) {
    const user = JSON.stringify({
      tables: work.map((it, i) => ({
        i, field: it.name ?? it.key,
        allowed_values: (it.allowed ?? []).slice(0, 800),
        our_values: (it.values ?? []).slice(0, 80).map((v: Json) => ({ value: v.v, products: v.n })),
      })),
    });
    const out = await callModel(VALUE_SYSTEM, user, "value_tables", VALUE_SCHEMA);
    for (const t of out.tables ?? []) pairsByIndex.set(t.i, t.pairs ?? []);
  }

  const save = items.map((it) => {
    const i = work.indexOf(it);
    const answer = i >= 0 ? pairsByIndex.get(i) ?? [] : [];
    const allowed: string[] = it.allowed ?? [];
    const counts = new Map<string, number>((it.values ?? []).map((v: Json) => [String(v.v), v.n]));
    const pairs = (it.values ?? []).slice(0, 80).map((v: Json) => {
      const a = answer.find((p: Json) => p.source?.trim().toUpperCase() === String(v.v).trim().toUpperCase());
      return { source_value: v.v, target_value: matchAllowed(allowed, a?.target ?? null), products: counts.get(String(v.v)) ?? 0 };
    });
    return {
      src: it.src, proposal_id: it.proposal_id, target_set_id: it.target_set_id,
      sheet: it.sheet, key: it.key, inst: it.inst, pairs,
    };
  });

  const res = await rpc(auth, "mapping_ai_save_values", { p_mapping_set_id: setId, p_items: save, p_model: MODEL });
  return { saved: res.saved, remaining: Math.max(q.remaining - items.length, 0) };
}

// =============================================================
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  let p: Json = {};
  try { p = await req.json(); } catch { /* empty body */ }
  const setId = String(p.mapping_set_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(setId)) return json({ error: "mapping_set_id 无效" }, 400);

  try {
    if (p.action === "draft") return json(await draft(auth, setId, Math.min(Math.max(Number(p.limit) || 12, 1), 25)));
    if (p.action === "values") return json(await values(auth, setId, Math.min(Math.max(Number(p.limit) || 3, 1), 6)));
    return json({ error: "未知操作" }, 400);
  } catch (e) {
    const err = e as Error & { status?: number };
    console.error("[mapping-ai]", err.message);
    return json({ error: err.message }, err.status ?? 500);
  }
});
