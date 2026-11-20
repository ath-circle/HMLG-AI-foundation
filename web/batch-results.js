// "Download results": one CSV row per model of a batch, built in the browser from rows that listing-api reads
// straight from Supabase (action batch_results). Airtable is not involved, so it works when Airtable is down.
//
// Columns: Model Number, Marketplace, Status, Review Status (from the Review Table), Notes, Product Name, [Item Highlight], Product Description,
// Feature Bullet 1..N, Prompt Used, Category, Item Type; and, only when some row has them (Wholesale):
// Collection Name, Collection Copy, Call 1 Status, Review Flags, Attributes.

const cell = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

const attrText = (a) => {
  if (!a || typeof a !== "object") return "";
  return Object.entries(a)
    .filter(([, v]) => (Array.isArray(v) ? v.length : v !== null && v !== ""))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`)
    .join("; ");
};

export function batchResultsCsv(rows) {
  const bullets = Math.max(5, ...rows.map((r) => (Array.isArray(r.feature_bullets) ? r.feature_bullets.length : 0)));
  const hasHighlight = rows.some((r) => r.item_highlight);
  const hasWholesale = rows.some((r) => r.collection_name || r.call1_status || r.attributes);

  const head = ["Model Number", "Marketplace", "Status", "Review Status", "Notes", "Product Name"];
  if (hasHighlight) head.push("Item Highlight");
  head.push("Product Description");
  for (let i = 1; i <= bullets; i++) head.push("Feature Bullet " + i);
  head.push("Prompt Used", "Category", "Item Type");
  if (hasWholesale) head.push("Collection Name", "Collection Copy", "Call 1 Status", "Review Flags", "Attributes");

  const lines = [head.map(cell).join(",")];
  for (const r of rows) {
    const b = Array.isArray(r.feature_bullets) ? r.feature_bullets : [];
    const review = { approved: "Approved", returned: "Returned", pending: "Pending review" }[r.review_status] || "";
    const line = [r.model_number, r.marketplace, r.status, review, r.notes, r.product_name];
    if (hasHighlight) line.push(r.item_highlight);
    line.push(r.product_description);
    for (let i = 0; i < bullets; i++) line.push(b[i]);
    line.push(r.prompt_used, r.category, r.item_type);
    if (hasWholesale) {
      line.push(r.collection_name, r.collection_copy, r.call1_status,
        Array.isArray(r.review_flags) ? r.review_flags.join(" | ") : "", attrText(r.attributes));
    }
    lines.push(line.map(cell).join(","));
  }
  // BOM so Excel reads the UTF-8 (curly quotes, inch marks) correctly; CRLF line ends.
  return "﻿" + lines.join("\r\n");
}

export function downloadBlob(text, filename) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
