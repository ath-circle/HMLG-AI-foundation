// =============================================================
// generate-listing-batch  ·  Workflow 2 orchestrator
//
// Responsibility boundary: this function only does HTTP orchestration
// (Airtable read/write + LLM calls). All database logic lives in the
// SQL functions of sql/12_workflow2.sql:
//   wf2_prepare_batch       create batch/items, resolve category, template, mapping set
//   wf2_next_items          fetch pending items (facts already whitelist-filtered)
//   wf2_write_result        fan one LLM response out into many field values
//   wf2_claim_failed_items  surface not-found models so they appear in the UI
//
// Why the split: the fact whitelist is enforced in SQL, so
// additional_product_info.pi_extra (which contains known-bad values such as
// weight_capacity_seat = 4 LBS) structurally cannot reach the model.
// It does not depend on this file behaving well.
//
// ── Triggering ────────────────────────────────────────────────
// An Airtable automation script fires this function the moment the user
// sets a batch to "Generating". Airtable automation scripts are capped at
// 30 seconds, which is far less than a full batch needs, so this function
// works in short rounds and re-invokes ITSELF to continue where it left off.
// The batch status in Airtable is the resume point, so a dropped chain
// simply means the next trigger picks it up — nothing is lost.
//
// Env vars: AIRTABLE_API_KEY / AIRTABLE_BASE_ID / OPENAI_API_KEY
//           SB_URL, SB_SERVICE_ROLE_KEY are injected by the platform.
// =============================================================

const AIRTABLE_API_KEY = Deno.env.get("AIRTABLE_API_KEY")!;
const AIRTABLE_BASE_ID = Deno.env.get("AIRTABLE_BASE_ID")!;
const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY")!;
const SB_URL = Deno.env.get("SB_URL") ?? Deno.env.get("SUPABASE_URL")!;
const SB_KEY =
  Deno.env.get("SB_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const T_BATCHES = "Batches";
const T_ITEMS = "Generation Items";

// Status values written to Airtable. Kept in one place so the automation
// script, this function and the field options cannot drift apart.
const ST_QUEUED = "Generating";      // user pressed the button
const ST_RUNNING = "AI Processing";  // claimed and in flight
const ST_DONE = "Completed";
const ST_ERROR = "Error";

// Each round stays well inside one Edge Function invocation, then hands off
// to the next round. Kept short so the very first round returns quickly and
// the user sees "AI Processing" almost immediately.
const ROUND_BUDGET_MS = 25_000;
const ITEMS_PER_ROUND = 3;
// Hard stop on the self-invocation chain. A batch of 200 models at 3 per
// round needs ~67 links; 120 leaves headroom without allowing a runaway loop.
const MAX_CHAIN = 120;

// -------------------------------------------------------------
// Airtable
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

const atList = (table: string, formula: string) =>
  atFetch(`${encodeURIComponent(table)}?filterByFormula=${encodeURIComponent(formula)}`);

// typecast lets Airtable create select options that do not exist yet
// (e.g. the "AI Processing" status). Every value written here is a constant
// from this file, never user input, so option lists cannot be polluted.
const atPatch = (table: string, id: string, fields: Record<string, unknown>) =>
  atFetch(`${encodeURIComponent(table)}/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ fields, typecast: true }),
  });

const atCreate = (table: string, records: Record<string, unknown>[]) =>
  atFetch(encodeURIComponent(table), {
    method: "POST",
    body: JSON.stringify({ records: records.map((fields) => ({ fields })), typecast: true }),
  });

// -------------------------------------------------------------
// Supabase RPC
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

// -------------------------------------------------------------
// LLM call
// model_config.provider decides the vendor. Only OpenAI is wired today,
// but prompt_versions.model_config carries a provider field so adding or
// switching vendors is a config change plus one branch here.
// -------------------------------------------------------------
async function callLLM(
  system: string,
  user: string,
  cfg: PromptModelConfig,
  outputSchema: unknown,
): Promise<string> {
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };

  // Strict structured outputs: OpenAI validates the response against
  // output_schema server-side. Plain json_object mode only guarantees valid
  // JSON, which in testing still produced type drift (romance_copy coming
  // back as an array) and duplicate keys. Strict mode removes that class of
  // silent corruption at the source.
  if (cfg.response_format === "json_schema") {
    body.response_format = {
      type: "json_schema",
      json_schema: {
        name: cfg.schema_name ?? "output",
        strict: true,
        schema: outputSchema,
      },
    };
  } else {
    body.response_format = { type: "json_object" };
  }

  if (cfg.max_completion_tokens) body.max_completion_tokens = cfg.max_completion_tokens;
  if (typeof cfg.temperature === "number") body.temperature = cfg.temperature;

  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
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

// -------------------------------------------------------------
// Render user_template. Only whitelisted facts can fill a slot; a slot with
// no value renders as "(not provided)" rather than disappearing, so the
// model is never silently handed a malformed prompt.
// -------------------------------------------------------------
function renderTemplate(
  tpl: string,
  facts: Record<string, unknown>,
  attributes: Record<string, { v?: string; n?: number; u?: string }>,
): string {
  const attrText = Object.entries(attributes)
    .map(([k, a]) => `${k}: ${a.v ?? a.n ?? ""}${a.u ? " " + a.u : ""}`)
    .join("; ");

  return tpl.replace(/\{(\w+)\}/g, (_m, key: string) => {
    if (key === "attributes") return attrText || "(none)";
    const v = facts[key];
    if (v === undefined || v === null) return "(not provided)";
    if (Array.isArray(v)) return "\n" + v.map((x) => `  - ${x}`).join("\n");
    return String(v);
  });
}

// -------------------------------------------------------------
// Keep working on the same batches after this invocation returns.
// EdgeRuntime.waitUntil keeps the instance alive long enough for the
// request to leave; the response is deliberately not awaited.
// -------------------------------------------------------------
function continueChain(chain: number) {
  if (chain >= MAX_CHAIN) return false;
  const req = fetch(`${SB_URL}/functions/v1/generate-listing-batch`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${SB_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ chain: chain + 1 }),
  }).catch(() => {
    // A broken chain is not data loss: the batch is still "AI Processing",
    // so the next manual trigger or automation run resumes it.
  });
  // @ts-ignore EdgeRuntime is provided by the Supabase runtime
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(req);
  return true;
}

// -------------------------------------------------------------
Deno.serve(async (req) => {
  const startedAt = Date.now();
  let chain = 0;
  try {
    const body = await req.json();
    chain = Number(body?.chain ?? 0);
  } catch { /* no body is fine */ }

  const report: Record<string, unknown>[] = [];
  let anyUnfinished = false;

  // Pick up freshly queued batches and any left mid-flight by an earlier round.
  const batches = await atList(
    T_BATCHES,
    `OR({Status} = '${ST_QUEUED}', {Status} = '${ST_RUNNING}')`,
  );

  for (const batch of batches.records ?? []) {
    if (Date.now() - startedAt > ROUND_BUDGET_MS) { anyUnfinished = true; break; }

    const atBatchId = batch.id as string;
    const marketplace = (batch.fields["Marketplace"] as string) ?? "Wayfair";
    const batchCode = (batch.fields["Batch Code"] as string) || `AT-${atBatchId}`;
    const rawInput = (batch.fields["Model Numbers Input"] as string) ?? "";

    const modelNumbers = [
      ...new Set(rawInput.split(/[\n,;\t]/).map((s) => s.trim()).filter(Boolean)),
    ];
    if (modelNumbers.length === 0) {
      await atPatch(T_BATCHES, atBatchId, {
        Status: ST_ERROR,
        "Progress Log": "No model numbers found. Paste one model number per line, then press Generate again.",
      });
      report.push({ batchCode, error: "no model numbers" });
      continue;
    }

    // Claim. Without this marker the next round would pick the same batch up
    // again and regenerate everything, duplicating rows and LLM spend.
    if (batch.fields["Status"] === ST_QUEUED) {
      await atPatch(T_BATCHES, atBatchId, {
        Status: ST_RUNNING,
        "Batch Code": batchCode,
        "Progress Log": `Working on ${modelNumbers.length} model number(s). Results appear in Generation Items as they finish.`,
      });
    }

    const mpCode = ({
      "Wayfair": "WFAIR", "Amazon": "AMZLEX", "Home Depot": "HD",
      "Overstock": "OVSTK", "Wayfair LA": "WFAIR_LA",
    } as Record<string, string>)[marketplace] ?? "WFAIR";

    let supabaseBatchId: string;
    try {
      // The model number list is snapshotted into Supabase here. Editing the
      // Airtable cell after this point cannot corrupt a run in progress.
      supabaseBatchId = await rpc("wf2_prepare_batch", {
        p_batch_code: batchCode,
        p_marketplace_code: mpCode,
        p_model_numbers: modelNumbers,
      });
    } catch (err) {
      await atPatch(T_BATCHES, atBatchId, {
        Status: ST_ERROR,
        "Progress Log": `Could not start this batch:\n\n${err instanceof Error ? err.message : String(err)}`,
      });
      report.push({ batchCode, error: String(err) });
      continue;
    }

    let generated = 0, failed = 0;

    while (Date.now() - startedAt < ROUND_BUDGET_MS) {
      const items = await rpc("wf2_next_items", {
        p_batch_id: supabaseBatchId,
        p_limit: ITEMS_PER_ROUND,
      }) as ItemCtx[];

      if (!items || items.length === 0) break;

      for (const item of items) {
        if (Date.now() - startedAt > ROUND_BUDGET_MS) break;

        // Not enough source facts to write from. Sending this to the model
        // would only produce invented content, so it is stopped here.
        if (!item.has_required_facts) {
          await rpc("wf2_write_result", {
            p_batch_item_id: item.batch_item_id,
            p_raw_text: "SKIPPED: required product facts are empty",
            p_parsed: null,
          });
          await atCreate(T_ITEMS, [{
            "Model Number": item.model_number,
            Batch: [atBatchId],
            Marketplace: marketplace,
            Status: "Missing Info",
            "Supabase Item ID": item.batch_item_id,
            Notes: "No features and no long description on this product, so nothing was sent to the AI.",
          }]);
          failed++;
          continue;
        }

        const userMsg = renderTemplate(item.prompt.user_template, item.facts, item.attributes);
        const cfg = item.prompt.model_config ?? {};

        let raw = "", parsed: Record<string, unknown> | null = null;

        // One retry before giving up. Strict mode makes a parse failure
        // unlikely, but the call itself can still time out or be rate limited.
        for (let attempt = 0; attempt < 2 && parsed === null; attempt++) {
          try {
            raw = await callLLM(item.prompt.system_prompt, userMsg, cfg, item.prompt.output_schema);
            parsed = extractJson(raw);
          } catch (err) {
            raw = String(err);
            parsed = null;
          }
        }

        const written = await rpc("wf2_write_result", {
          p_batch_item_id: item.batch_item_id,
          p_raw_text: raw,
          p_parsed: parsed,
        });

        const bullets = parsed?.["feature_bullets"];
        await atCreate(T_ITEMS, [{
          "Model Number": item.model_number,
          Batch: [atBatchId],
          Marketplace: marketplace,
          Status: parsed ? "Needs Review" : "Error",
          "Product Name": String(parsed?.["product_name"] ?? ""),
          "Romance Copy": String(parsed?.["romance_copy"] ?? ""),
          "Feature Bullets": Array.isArray(bullets) ? bullets.join("\n") : "",
          "Raw AI Output": raw.slice(0, 100_000),
          "Prompt Used": `${item.prompt.prompt_code} v${item.prompt.version}`,
          "Supabase Item ID": item.batch_item_id,
          Notes: parsed
            ? `Wrote ${written} template field(s) using ${item.prompt.prompt_code} v${item.prompt.version}`
            : "The AI response could not be read as JSON, even after a retry.",
        }]);

        parsed ? generated++ : failed++;
      }
    }

    // Surface models that will never go through generation, such as a model
    // number that is not in the catalog. Without this the user pastes three
    // model numbers, sees two results, and the third silently disappears.
    await rpc("wf2_log_missing_models", { p_batch_id: supabaseBatchId });
    const failedItems = await rpc("wf2_claim_failed_items", {
      p_batch_id: supabaseBatchId,
    }) as FailedItem[];

    for (const fi of failedItems ?? []) {
      await atCreate(T_ITEMS, [{
        "Model Number": fi.model_number,
        Batch: [atBatchId],
        Marketplace: marketplace,
        Status: fi.reason === "MODEL_NOT_IN_CATALOG" ? "Product Not Found" : "Error",
        "Supabase Item ID": fi.batch_item_id,
        Notes: fi.message,
      }]);
      failed++;
    }

    const remaining = await rpc("wf2_next_items", {
      p_batch_id: supabaseBatchId, p_limit: 1,
    }) as ItemCtx[];
    const done = !remaining || remaining.length === 0;
    if (!done) anyUnfinished = true;

    await atPatch(T_BATCHES, atBatchId, {
      Status: done ? ST_DONE : ST_RUNNING,
      "Item Count": modelNumbers.length,
      "Supabase Batch ID": supabaseBatchId,
      "Progress Log": done
        ? `Finished. ${modelNumbers.length} model number(s) processed. Review the results in Generation Items and edit any cell directly.`
        : `Still working. ${generated + failed} of ${modelNumbers.length} done so far.`,
    });

    report.push({ batchCode, supabaseBatchId, generated, failed, done });
  }

  // Hand off to the next round if anything is still outstanding.
  const chained = anyUnfinished ? continueChain(chain) : false;

  return new Response(
    JSON.stringify({ elapsedMs: Date.now() - startedAt, chain, chained, batches: report }, null, 2),
    { headers: { "content-type": "application/json" } },
  );
});

// -------------------------------------------------------------
interface FailedItem {
  batch_item_id: string;
  model_number: string;
  reason: string;
  message: string;
}

interface PromptModelConfig {
  provider?: string;
  model?: string;
  max_completion_tokens?: number;
  temperature?: number;
  response_format?: string;
  schema_name?: string;
}

interface ItemCtx {
  batch_item_id: string;
  model_number: string;
  has_required_facts: boolean;
  facts: Record<string, unknown>;
  attributes: Record<string, { v?: string; n?: number; u?: string }>;
  prompt: {
    prompt_version_id: string;
    prompt_code: string;
    version: number;
    system_prompt: string;
    user_template: string;
    output_schema: unknown;
    model_config: PromptModelConfig;
  };
  rules: unknown[];
}
