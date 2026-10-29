// =============================================================
// _shared/gen-mirror.ts · the Supabase copy of what listing-api writes to Airtable's Generation Items and Batches
// (sql/123). Pure row shaping, no I/O: listing-api sends the rows. Only erasable TypeScript (the tests import it in Node).
// =============================================================

export type Fields = Record<string, unknown>;

// Airtable field -> generation_items column
const ITEM_COLS: Record<string, string> = {
  "Model Number": "model_number", "Marketplace": "marketplace", "Created By": "created_by", "Status": "status", "Notes": "notes",
  "Product Name": "product_name", "Item Highlight": "item_highlight", "Product Description": "product_description",
  "Feature Bullets": "feature_bullets", "Image URL": "image_url", "Call 1 Raw Outcome": "call1_raw_outcome",
  "Raw AI Output": "raw_ai_output", "Prompt Used": "prompt_used", "Selection Result": "selection_result",
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One Generation Items record as a generation_items row, or null when it has no Supabase item to hang off.
// Every column is present (null when the record has no value): a bulk upsert must not leave a column out, or the
// rows that lack it would overwrite it with null.
export function itemRow(fields: Fields): Fields | null {
  const id = String(fields["Supabase Item ID"] ?? "");
  if (!UUID_RE.test(id)) return null;
  const row: Fields = { batch_item_id: id };
  for (const [k, c] of Object.entries(ITEM_COLS)) {
    const v = fields[k];
    row[c] = v === undefined || v === null || v === "" ? null : String(v);
  }
  row.model_number = row.model_number ?? "";
  return row;
}

export function itemRows(records: Fields[]): Fields[] {
  const out = new Map<string, Fields>();
  for (const r of records) {
    const row = itemRow(r);
    if (row) out.set(String(row.batch_item_id), row);   // two writes for one item in one group: the last one wins
  }
  return [...out.values()];
}

// The Batches record at start; later writes are partial (Status / Progress Log).
export function batchRow(batchId: string, fields: Fields): Fields {
  const map: Record<string, string> = {
    "Batch Code": "batch_code", "Marketplace": "marketplace", "Model Numbers Input": "model_numbers_input",
    "Status": "status", "Item Count": "item_count", "Progress Log": "progress_log",
  };
  const row: Fields = { batch_id: batchId };
  for (const [k, c] of Object.entries(map)) if (fields[k] !== undefined) row[c] = fields[k];
  return row;
}

// Airtable answered a create with the new record ids, in the order sent: pair them with the Supabase items
export function airtableIds(sent: Fields[], created: { id?: string }[]): { batch_item_id: string; airtable_record_id: string }[] {
  const out: { batch_item_id: string; airtable_record_id: string }[] = [];
  sent.forEach((f, i) => {
    const id = String(f["Supabase Item ID"] ?? "");
    const rec = created?.[i]?.id;
    if (UUID_RE.test(id) && rec) out.push({ batch_item_id: id, airtable_record_id: rec });
  });
  return out;
}
