// =============================================================
// payload-csv.js · the Payload Viewer's "Export batch CSV"
//
// No DOM and no globals, so it runs in the browser and in node (scripts/test_content_import.mjs).
// The rows come from wf2_batch_payload_rows() (sql/113): one per model, with Call 1's content
// plan (`plan`), Call 2's copy (`copy`), the prompts used and the model's Call 0 group.
//
// One CSV row per model. The attribute columns are the union of every attribute any model in
// the batch picked (one column per attribute, values joined with "; "), in first-seen order.
// =============================================================

const BASE_HEAD = [
  "Model Number", "Needs attention", "Status", "Call 1 status", "Review flags",
  "Category", "Item Type", "Collection", "Collection name source", "Collection copy",
  "Select prompt", "Write prompt", "Called at",
  "Primary focus", "Selected points", "Planned features",
];
const TAIL_HEAD = ["Product description", "Bullet 1", "Bullet 2", "Bullet 3", "Bullet 4", "Bullet 5"];

const text = (v) => (v == null ? "" : String(v));
const list = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
const pointText = (p) => (p && typeof p === "object" ? text(p.point ?? p.label ?? p.fact ?? JSON.stringify(p)) : text(p));

export function csvCell(v) {
  const s = text(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// rows -> { header: string[], body: string[][] }
export function payloadTable(rows) {
  const attrKeys = [];
  for (const r of rows || []) {
    const a = r.plan && r.plan.attributes;
    if (a && typeof a === "object") for (const k of Object.keys(a)) if (!attrKeys.includes(k)) attrKeys.push(k);
  }
  const header = [...BASE_HEAD, ...attrKeys.map((k) => "Attr: " + k), ...TAIL_HEAD];
  const body = (rows || []).map((r) => {
    const plan = r.plan && typeof r.plan === "object" ? r.plan : null;
    const copy = r.copy && typeof r.copy === "object" ? r.copy : null;
    const flags = list(plan && plan.review_flags).map(text).filter(Boolean);
    const bullets = list(copy && copy.feature_bullets).map(text);
    const desc = text(copy && (copy.product_description ?? copy.romance_copy));
    const c = r.collection || null;
    const planStatus = text(plan && plan.status);
    // review_required, a failed item, or no copy at all: the three ways a model needs a person's eye
    const attention = planStatus === "review_required" || r.status === "FAILED" || r.status === "NEEDS_REVIEW" || !desc ? "YES" : "";
    const features = list(plan && plan.feature_plan).map((f) => (f && typeof f === "object" ? text(f.label) + ": " + text(f.fact) : text(f)));
    const points = list(plan && plan.description_plan && plan.description_plan.selected_points).map(pointText);
    const picked = (plan && plan.attributes) || {};
    return [
      text(r.model_number), attention, text(r.status), planStatus, flags.join(" | "),
      text(r.category), text(r.item_type),
      text(c && c.name), c ? (c.catalog_name ? "catalog" : c.generated_name ? "AI" : "") : "", text(c && c.copy),
      text(r.select_prompt), text(r.write_prompt), text(r.called_at),
      text(plan && plan.description_plan && plan.description_plan.primary_focus), points.join("\n"), features.join("\n"),
      ...attrKeys.map((k) => list(picked[k]).map(text).join("; ")),
      desc, ...[0, 1, 2, 3, 4].map((i) => bullets[i] || ""),
    ];
  });
  return { header, body };
}

// UTF-8 BOM so Excel reads the accents and quotes right; CRLF line ends.
export function payloadCsv(rows) {
  const { header, body } = payloadTable(rows);
  return "﻿" + [header, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
