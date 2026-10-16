// =============================================================
// payload-csv.js · the Payload Viewer's "Export batch CSV"
//
// No DOM and no globals, so it runs in the browser and in node (scripts/test_content_import.mjs).
// The rows come from wf2_batch_payload_rows() (sql/113): one per model, with everything the
// Payload Viewer shows (plan, configs, system prompts, user messages, raw responses), Call 2's
// copy, the fields written and the model's Call 0 group.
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
const COPY_HEAD = ["Product description", "Bullet 1", "Bullet 2", "Bullet 3", "Bullet 4", "Bullet 5"];
// What the Payload Viewer shows per item, after the copy: Call 1's plan and what was sent / returned
// for each call. Every cell is cut at Excel's 32,767-character limit (a longer one would be lost).
const PAYLOAD_HEAD = [
  "Call 1 Content Plan", "Call 1 Config", "Call 1 System Prompt", "Call 1 User Message", "Call 1 Raw Response",
  "Call 2 Config", "Call 2 System Prompt", "Call 2 User Message", "Call 2 Raw Response",
];
const CELL_MAX = 32000;
const clip = (s) => (s.length > CELL_MAX ? s.slice(0, CELL_MAX) + " …[cut: too long for a cell]" : s);
const json = (v) => (v == null || v === "" ? "" : typeof v === "string" ? v : JSON.stringify(v, null, 2));

const text = (v) => (v == null ? "" : String(v));
const list = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
const pointText = (p) => (p && typeof p === "object" ? text(p.point ?? p.label ?? p.fact ?? JSON.stringify(p)) : text(p));

const beatText = (b) => (b && typeof b === "object" ? text(b.selected_content) + (b.benefit_or_effect ? " -> " + text(b.benefit_or_effect) : "") : text(b));
const featureText = (f) => {
  if (!f || typeof f !== "object") return text(f);
  if ("label" in f) return text(f.label) + ": " + text(f.fact);
  return text(f.fact) + (f.benefit ? " -> " + text(f.benefit) : "") + (f.use_case ? " (" + text(f.use_case) + ")" : "");
};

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
  const withFields = (rows || []).some((r) => Array.isArray(r.fields) && r.fields.length);
  const header = [...BASE_HEAD, ...attrKeys.map((k) => "Attr: " + k), ...COPY_HEAD, ...PAYLOAD_HEAD, ...(withFields ? ["Fields Written"] : [])];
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
    // The content plan came in two shapes: description_plan / feature_plan (older batches) and
    // description{primary_angle, story_beats} / feature_bullets{fact, benefit, use_case} (current).
    const desc2 = plan && plan.description && typeof plan.description === "object" ? plan.description : null;
    const features = (desc2 || (plan && Array.isArray(plan.feature_bullets)) ? list(plan.feature_bullets).map(featureText) : list(plan && plan.feature_plan).map(featureText));
    const points = desc2 ? list(desc2.story_beats).map(beatText) : list(plan && plan.description_plan && plan.description_plan.selected_points).map(pointText);
    const focus = desc2 ? text(desc2.primary_angle) : text(plan && plan.description_plan && plan.description_plan.primary_focus);
    const picked = (plan && plan.attributes) || {};
    const written = (r.fields || []).map((f) => f.field_key + (f.instance > 1 ? "#" + f.instance : "") + ": " + text(f.value) + (f.edited ? " (edited)" : "")).join("\n");
    return [
      text(r.model_number), attention, text(r.status), planStatus, flags.join(" | "),
      text(r.category), text(r.item_type),
      text(c && c.name), c ? (c.catalog_name ? "catalog" : c.generated_name ? "AI" : "") : "", text(c && c.copy),
      text(r.select_prompt), text(r.write_prompt), text(r.called_at),
      focus, points.join("\n"), features.join("\n"),
      ...attrKeys.map((k) => list(picked[k]).map(text).join("; ")),
      desc, ...[0, 1, 2, 3, 4].map((i) => bullets[i] || ""),
      json(r.plan), json(r.select_config), text(r.select_system), text(r.select_user), text(r.select_raw),
      json(r.write_config), text(r.write_system), text(r.write_user), text(r.write_raw),
      ...(withFields ? [written] : []),
    ].map(clip);
  });
  return { header, body };
}

// UTF-8 BOM so Excel reads the accents and quotes right; CRLF line ends.
export function payloadCsv(rows) {
  const { header, body } = payloadTable(rows);
  return "﻿" + [header, ...body].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
