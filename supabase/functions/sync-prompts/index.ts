// =============================================================
// sync-prompts  ·  Airtable Prompt Manager → Supabase prompt_versions
//
// 契约：Airtable 是编辑界面，Supabase 是版本真相。
//
// ★ 字段分成泾渭分明的两组，这是本文件最重要的约束：
//
//   【你编辑】INPUT_FIELDS —— 本程序永远不写
//     System Prompt / Optimization Preferences / User Template /
//     Fact Whitelist / Attribute Whitelist / Required Any Of /
//     Output Schema / Model / Marketplace / Applicable Categories / Prompt Code
//
//   【系统写入】OUTPUT_FIELDS —— 只读镜像，反映 Supabase 当前状态
//     Live Version / Live Status / Live Info / Last Synced
//
//   为什么必须分开：早先的版本在每次轮询回显时把编辑区一起覆盖，
//   结果是你改了内容但还没勾 Publish，下一轮轮询就把改动冲掉。
//   现在回显只碰 OUTPUT_FIELDS，编辑区的内容只由你自己决定。
//
// 只有一个动作：Publish。回滚不在 Airtable 做——
// 历史版本都在 Supabase，真要回退用 prompt_rollback() 函数。
//
// 触发方式：定时轮询（Airtable 原生 Automation 不支持任意出站 HTTP）。
// 环境变量：AIRTABLE_API_KEY / AIRTABLE_BASE_ID（SB_* 由平台注入）
// =============================================================

const AIRTABLE_API_KEY = Deno.env.get("AIRTABLE_API_KEY")!;
const AIRTABLE_BASE_ID = Deno.env.get("AIRTABLE_BASE_ID")!;
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const T_PROMPTS = "Prompt Manager";
const T_CATEGORIES = "Taxonomy Categories";
const T_ITEM_TYPES = "Taxonomy Item Types";

const MARKETPLACE_CODE: Record<string, string> = {
  "Wayfair": "WFAIR", "Amazon": "AMZLEX", "Home Depot": "HD",
  "Overstock": "OVSTK", "Wayfair LA": "WFAIR_LA",
};

// -------------------------------------------------------------
async function atFetch(path: string, init: RequestInit = {}) {
  const resp = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${AIRTABLE_API_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (resp.status === 429) {
    await new Promise((r) => setTimeout(r, 1500));
    return atFetch(path, init);
  }
  if (!resp.ok) throw new Error(`Airtable ${init.method ?? "GET"} ${path}: ${await resp.text()}`);
  return resp.json();
}

// 只允许写这四个字段 + Publish 复选框的复位。
// 白名单式实现——就算将来有人往 patch 里塞别的键也写不进去。
const WRITABLE = new Set(["Live Version", "Live Status", "Live Info", "Last Synced", "Publish"]);

function atPatch(id: string, fields: Record<string, unknown>) {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (WRITABLE.has(k)) safe[k] = v;
  }
  return atFetch(`${encodeURIComponent(T_PROMPTS)}/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ fields: safe, typecast: true }),
  });
}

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
    // Postgres 的 raise exception 消息是给人看的（例如卡槽不在白名单里），
    // 原样带到 Live Info，用户能直接看懂哪写错了
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch { /* 保持原文 */ }
    throw new Error(msg);
  }
  return text ? JSON.parse(text) : null;
}

const linesToArray = (s: unknown): string[] =>
  String(s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

function parseJsonOr(value: unknown, fallback: unknown) {
  const s = String(value ?? "").trim();
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

// Supabase 当前状态 → 只读镜像字段
//
// Live Info 放的是【最终发给 AI 的完整内容】，不是摘要。
// assembled_preview 由 SQL 侧生成，和 wf2_next_items 真正发出的
// system message 走同一个 assemble_system_message()——
// 只有一份拼装实现，预览才不会说谎。
// 卡槽保持 {slot_name} 未填充：每个型号填进去的值不同，
// 卡槽名本身才是这一版 prompt 的稳定内容。
function liveFields(cur: PromptCurrent, extraNote?: string): Record<string, unknown> {
  const cfg = cur.model_config ?? {};
  const header = [
    extraNote,
    `v${cur.version} · ${cfg.provider ?? "?"}/${cfg.model ?? "?"}`,
    `Applies to: ${cur.scope ?? "all categories"}`,
    `${cur.rules_using} mapping rule(s) · versions ${(cur.available_versions ?? []).join(", ")}`,
  ].filter(Boolean).join("\n");

  return {
    "Live Version": cur.version,
    "Live Status": "Active",
    "Last Synced": new Date().toISOString(),
    "Live Info": `${header}\n\n${cur.assembled_preview ?? ""}`.slice(0, 90_000),
  };
}

// -------------------------------------------------------------
Deno.serve(async () => {
  const report: Record<string, unknown>[] = [];
  const list = await atFetch(encodeURIComponent(T_PROMPTS));

  for (const rec of list.records ?? []) {
    const f = rec.fields as Record<string, unknown>;
    const promptCode = String(f["Prompt Code"] ?? "").trim();
    if (!promptCode) continue;

    const marketplace = String(f["Marketplace"] ?? "Wayfair");
    const mpCode = MARKETPLACE_CODE[marketplace] ?? "WFAIR";

    try {
      if (f["Publish"] === true) {
        await atPatch(rec.id, { "Live Status": "Publishing" });

        // Prompt scope, narrowest first: item type beats category beats
        // untagged. Linked records only give record ids, so the readable
        // value is read back from the taxonomy tables.
        const itemTypeIds = (f["Scope: Item Type"] as string[]) ?? [];
        const categoryIds = (f["Scope: Category"] as string[]) ?? [];

        let scopeItemType: string | null = null;
        let scopeCategory: string | null = null;

        if (itemTypeIds.length > 0) {
          const it = await atFetch(`${encodeURIComponent(T_ITEM_TYPES)}/${itemTypeIds[0]}`);
          scopeItemType = String(it.fields["Item Type"] ?? "") || null;
          // The item type's own parent wins over Scope: Category, so the two
          // fields cannot be set to contradict each other.
          const parent = (it.fields["Category"] as string[]) ?? [];
          if (parent.length > 0) {
            const c = await atFetch(`${encodeURIComponent(T_CATEGORIES)}/${parent[0]}`);
            scopeCategory = String(c.fields["Category"] ?? "") || null;
          }
        }
        if (!scopeCategory && categoryIds.length > 0) {
          const c = await atFetch(`${encodeURIComponent(T_CATEGORIES)}/${categoryIds[0]}`);
          scopeCategory = String(c.fields["Category"] ?? "") || null;
        }

        const cats = f["Applicable Categories"];
        const catList = Array.isArray(cats) ? cats.map(String) : [];
        const categoryCode =
          catList.length === 0 || catList.includes("All") ? null : catList[0];

        const res = await rpc("prompt_publish", {
          p_prompt_code:         promptCode,
          p_marketplace_code:    mpCode,
          p_category_code:       categoryCode,
          p_system_prompt:            String(f["System Prompt"] ?? ""),
          p_optimization_preferences: String(f["Optimization Preferences"] ?? ""),
          p_user_template:            String(f["User Template"] ?? ""),
          p_fact_whitelist:      linesToArray(f["Fact Whitelist"]),
          p_attribute_whitelist: linesToArray(f["Attribute Whitelist"]),
          p_required_any_of:     linesToArray(f["Required Any Of"]),
          p_internal_category:   scopeCategory,
          p_internal_item_type:  scopeItemType,
          p_output_schema:       parseJsonOr(f["Output Schema"], {}),
          p_model_config: {
            provider: "openai",
            model: String(f["Model"] ?? "gpt-5.4-mini"),
            max_completion_tokens: 2000,
            response_format: "json_schema",
            schema_name: "listing_content",
          },
          p_notes: `由 Airtable 发布`,
        });

        const cur = (await rpc("prompt_current", { p_prompt_code: promptCode }))[0];
        const unused = res.unused_whitelist ?? [];
        await atPatch(rec.id, {
          ...liveFields(
            cur,
            `已发布 v${res.version} 并生效 · ${res.rules_repointed} 条映射规则改指向` +
            (unused.length ? `\n注意: 白名单里有卡槽没用到 — ${unused.join(", ")}` : ""),
          ),
          "Publish": false,
        });
        report.push({ promptCode, action: "publish", version: res.version });
        continue;
      }

      // 只回显。绝不触碰编辑区。
      const rows = await rpc("prompt_current", { p_prompt_code: promptCode });
      if (rows && rows.length > 0) {
        await atPatch(rec.id, liveFields(rows[0]));
        report.push({ promptCode, action: "refresh", version: rows[0].version });
      } else {
        await atPatch(rec.id, {
          "Live Status": "Not Published",
          "Last Synced": new Date().toISOString(),
          "Live Info": `Supabase 里还没有 ${promptCode} 的生效版本。填好内容后勾 Publish 发布第一版。`,
        });
      }
    } catch (err) {
      await atPatch(rec.id, {
        "Live Status": "Failed",
        "Last Synced": new Date().toISOString(),
        "Live Info": `发布失败，Supabase 里的版本没有变化：\n\n${
          String(err instanceof Error ? err.message : err)
        }`.slice(0, 5000),
        "Publish": false,
      });
      report.push({ promptCode, action: "error", error: String(err) });
    }
  }

  return new Response(JSON.stringify({ prompts: report }, null, 2), {
    headers: { "content-type": "application/json" },
  });
});

// -------------------------------------------------------------
interface PromptCurrent {
  prompt_version_id: string;
  prompt_code: string;
  version: number;
  marketplace_code: string;
  category_code: string | null;
  system_prompt: string;
  user_template: string;
  input_schema: { fact_whitelist?: string[]; attribute_whitelist?: string[]; required_any_of?: string[] };
  output_schema: unknown;
  model_config: { provider?: string; model?: string };
  status: string;
  activated_at: string | null;
  available_versions: number[];
  rules_using: number;
  assembled_preview: string;
  scope: string;
  internal_category: string | null;
  internal_item_type: string | null;
}
