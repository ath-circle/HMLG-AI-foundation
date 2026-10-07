// =============================================================
// content-import.js · the "Content Import" tab of the Listing Generator
//
// Upload a New Arrival or New Template workbook -> parse it here in the
// browser (content-parse.js) -> save it as a STAGED batch and show the preview
// (import-content "stage") -> only the Apply button writes to the products.
// A Draft file can be previewed but is only applied after it is marked
// approved. The page (listing-generator.html) owns the tab button and the
// sign-in state; this module draws into one card and calls import-content with
// the signed-in user's token.
// =============================================================
import { addStrings, t } from "/export-template/shared.js";
import { parseNewArrival, parseTemplate, ParseError, monthFromFileName, detectKind } from "./content-parse.js";

addStrings({
  zh: {
    "ci.kicker": "内容导入",
    "ci.note": "上传 New Arrival 或 New Template 文件。点“应用”之前不会写入任何产品：文件先存成一个暂存批次，给你看预览。草稿文件可以预览，但要先标为已批准才能应用。",
    "ci.file": "Excel 文件（.xlsx）",
    "ci.read": "读取文件",
    "ci.reading": "读取中…",
    "ci.noFile": "请先选择一个 .xlsx 文件。",
    "ci.unknownKind": "认不出这是 New Arrival 还是 New Template（表名：{sheets}）。New Arrival 要有“new arrival”表；New Template 要有 Casegood 或 Seating 表。",
    "ci.kind.NEW_ARRIVAL": "New Arrival",
    "ci.kind.NEW_TEMPLATE": "New Template",
    "ci.month": "发布月份",
    "ci.status": "状态",
    "ci.statusApproved": "已批准",
    "ci.statusDraft": "草稿",
    "ci.stage": "存为暂存批次并预览",
    "ci.staging": "处理中…",
    "ci.parsedArrival": "读到 {items} 个带文案的型号，分在 {blocks} 个 collection 块里（{withCopy} 个块有 collection 文案）；{noCopy} 个型号没有文案（套装、散件），已跳过。",
    "ci.parsedTemplate": "读到 {products} 个产品、{values} 个属性值；Values 里有 {lists} 个列表共 {options} 个选项；{off} 个值不在选项里。",
    "ci.warn.na.conflict": "型号 {model} 在文件里出现了两次、文案不同，用了第一条。",
    "ci.warn.na.copyNoName": "有一段 collection 文案没有 Collection Name（从 {model} 开始的块）。",
    "ci.warn.tpl.dupModel": "型号 {model} 在两张表里都有，用了后面那条。",
    "ci.warn.tpl.optionsUnused": "这些选项列表在 Casegood / Seating 里没有对应的列，只保存、不使用：{list}",
    "ci.warn.tpl.noValues": "文件里没有 Values 表，选项没有更新，也无法校验取值。",
    "ci.err.na.missingCols": "New Arrival 表缺少这些列：{cols}。看到的表头：{headers}",
    "ci.err.tpl.noSheets": "没有找到 Casegood 或 Seating 表。",
    "ci.previewTitle": "预览（还没有写入任何产品）",
    "ci.pv.items": "{n} 个型号带文案",
    "ci.pv.ld": "产品文案（long_description）：{same} 个已经一致，{new} 个原来是空的，{ws} 个只有空格不同（不会改），{differs} 个会被替换。",
    "ci.pv.sf": "Selling Features：{new} 个新增，{same} 个一致，{changed} 个会被替换。",
    "ci.pv.cc": "Collection 文案：{blocks} 段，覆盖 {members} 个型号。",
    "ci.pv.mismatch": "Collection Name 和产品库里不一致：",
    "ci.pv.missing": "{n} 个型号在产品库里找不到（会被跳过）：{list}",
    "ci.pv.sample": "和现有文案不同的例子：",
    "ci.pv.current": "现有",
    "ci.pv.incoming": "文件里",
    "ci.pv.products": "{n} 个产品，{values} 个属性值",
    "ci.pv.attrs": "产品属性：{new} 个新增，{same} 个一致，{changed} 个会被替换。",
    "ci.pv.newFields": "会新建 {n} 个属性字段：{list}",
    "ci.pv.options": "选项：{lists} 个列表 {values} 个值（新增 {added}，停用 {removed}）。",
    "ci.pv.off": "{n} 个值不在 Values 的选项里（照样保存，请核对）：",
    "ci.pv.warnings": "提示：",
    "ci.pv.reused": "这个文件已经有一个暂存批次，直接用它。",
    "ci.apply": "应用",
    "ci.applyApprove": "标为已批准并应用",
    "ci.applying": "写入中…",
    "ci.discard": "丢弃",
    "ci.isDraft": "这个批次是草稿，还不能应用。",
    "ci.confirmApply": "把这个批次写入产品？被改动的值会替换现有的，旧值会记录在变更日志里。",
    "ci.confirmApprove": "这个批次是草稿。要标为已批准并现在写入产品吗？被改动的值会替换现有的，旧值会记录在变更日志里。",
    "ci.confirmDiscard": "丢弃这个暂存批次？",
    "ci.done": "已应用。",
    "ci.res.long_description_written": "产品文案已替换：{n}",
    "ci.res.selling_features_written": "Selling Features 已写入：{n}",
    "ci.res.collection_copies_written": "Collection 文案已写入：{n}",
    "ci.res.attributes_written": "产品属性已写入：{n}",
    "ci.res.fields_created": "新建属性字段：{n}",
    "ci.res.options_written": "选项已更新：{n}",
    "ci.res.models_not_found": "产品库里找不到的型号：{n}",
    "ci.list": "最近的批次",
    "ci.th.kind": "类型",
    "ci.th.month": "月份",
    "ci.th.status": "状态",
    "ci.th.file": "文件",
    "ci.th.by": "上传人",
    "ci.th.at": "时间",
    "ci.st.STAGED": "待应用",
    "ci.st.APPLIED": "已应用",
    "ci.st.SUPERSEDED": "已作废",
    "ci.st.draft": "草稿",
    "ci.view": "查看",
    "ci.noBatches": "还没有批次。",
    "ci.loading": "加载中…",
  },
  en: {
    "ci.kicker": "Content import",
    "ci.note": "Upload a New Arrival or New Template workbook. Nothing is written to the products until you press Apply: the file is first saved as a staged batch and you get a preview. A draft file can be previewed but is only applied after it is marked approved.",
    "ci.file": "Workbook (.xlsx)",
    "ci.read": "Read file",
    "ci.reading": "Reading…",
    "ci.noFile": "Choose an .xlsx file first.",
    "ci.unknownKind": "Can't tell whether this is a New Arrival or a New Template (sheets: {sheets}). A New Arrival has a \"new arrival\" sheet; a New Template has a Casegood or Seating sheet.",
    "ci.kind.NEW_ARRIVAL": "New Arrival",
    "ci.kind.NEW_TEMPLATE": "New Template",
    "ci.month": "Release month",
    "ci.status": "Status",
    "ci.statusApproved": "Approved",
    "ci.statusDraft": "Draft",
    "ci.stage": "Save as staged batch & preview",
    "ci.staging": "Working…",
    "ci.parsedArrival": "Read {items} model(s) with copy in {blocks} collection block(s) ({withCopy} with collection copy); {noCopy} model(s) without copy (sets, parts) skipped.",
    "ci.parsedTemplate": "Read {products} product(s) and {values} attribute value(s); the Values sheet has {lists} list(s) with {options} option(s); {off} value(s) are not in their list.",
    "ci.warn.na.conflict": "Model {model} appears twice with different copy; the first one was used.",
    "ci.warn.na.copyNoName": "A collection copy has no Collection Name (block starting at {model}).",
    "ci.warn.tpl.dupModel": "Model {model} is on both sheets; the later one was used.",
    "ci.warn.tpl.optionsUnused": "These option lists have no matching column in Casegood / Seating; they are saved but not used: {list}",
    "ci.warn.tpl.noValues": "There is no Values sheet in this file: options were not updated and values cannot be checked.",
    "ci.err.na.missingCols": "The New Arrival sheet is missing these columns: {cols}. Headers seen: {headers}",
    "ci.err.tpl.noSheets": "Neither a Casegood nor a Seating sheet was found.",
    "ci.previewTitle": "Preview (nothing has been written to the products yet)",
    "ci.pv.items": "{n} model(s) with copy",
    "ci.pv.ld": "Product copy (long_description): {same} already identical, {new} currently empty, {ws} differ only by spacing (left alone), {differs} will be replaced.",
    "ci.pv.sf": "Selling Features: {new} new, {same} unchanged, {changed} will be replaced.",
    "ci.pv.cc": "Collection copy: {blocks} block(s) covering {members} model(s).",
    "ci.pv.mismatch": "Collection Name differs from the catalog:",
    "ci.pv.missing": "{n} model(s) not found in the catalog (skipped): {list}",
    "ci.pv.sample": "Examples that differ from the current copy:",
    "ci.pv.current": "Current",
    "ci.pv.incoming": "In file",
    "ci.pv.products": "{n} product(s), {values} attribute value(s)",
    "ci.pv.attrs": "Product attributes: {new} new, {same} unchanged, {changed} will be replaced.",
    "ci.pv.newFields": "{n} new attribute field(s) will be created: {list}",
    "ci.pv.options": "Options: {lists} list(s), {values} value(s) ({added} new, {removed} switched off).",
    "ci.pv.off": "{n} value(s) are not in the Values options (saved anyway, please check):",
    "ci.pv.warnings": "Notes:",
    "ci.pv.reused": "This file already had a staged batch; using it.",
    "ci.apply": "Apply",
    "ci.applyApprove": "Mark approved & apply",
    "ci.applying": "Writing…",
    "ci.discard": "Discard",
    "ci.isDraft": "This batch is a draft and cannot be applied yet.",
    "ci.confirmApply": "Write this batch to the products? Values it changes replace the current ones; the old values are kept in the change log.",
    "ci.confirmApprove": "This batch is a draft. Mark it approved and write it to the products now? Values it changes replace the current ones; the old values are kept in the change log.",
    "ci.confirmDiscard": "Discard this staged batch?",
    "ci.done": "Applied.",
    "ci.res.long_description_written": "Product copy replaced: {n}",
    "ci.res.selling_features_written": "Selling Features written: {n}",
    "ci.res.collection_copies_written": "Collection copy written: {n}",
    "ci.res.attributes_written": "Product attributes written: {n}",
    "ci.res.fields_created": "Attribute fields created: {n}",
    "ci.res.options_written": "Options updated: {n}",
    "ci.res.models_not_found": "Models not in the catalog: {n}",
    "ci.list": "Recent batches",
    "ci.th.kind": "Type",
    "ci.th.month": "Month",
    "ci.th.status": "Status",
    "ci.th.file": "File",
    "ci.th.by": "Uploaded by",
    "ci.th.at": "When",
    "ci.st.STAGED": "Staged",
    "ci.st.APPLIED": "Applied",
    "ci.st.SUPERSEDED": "Discarded",
    "ci.st.draft": "draft",
    "ci.view": "View",
    "ci.noBatches": "No batches yet.",
    "ci.loading": "Loading…",
  },
});

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const RESULT_KEYS = ["long_description_written", "selling_features_written", "collection_copies_written", "attributes_written", "fields_created", "options_written", "models_not_found"];

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// root: the card element. url: the import-content endpoint. token(): the
// signed-in user's access token (falls back to the anon key, which the
// function then refuses).
export function initContentImport({ root, url, token }) {
  const s = {
    parsed: null, kind: null, fileName: "", fileHash: "", month: "", approved: true,
    batch: null,     // { id, kind, status, approved, preview, summary }
    result: null, error: null, batches: null, busy: "",
  };

  root.innerHTML = `
    <p class="kicker" data-ci="kicker"></p>
    <div class="hint" data-ci="note" style="line-height:1.5"></div>
    <label for="ciFile" style="margin-top:14px" data-ci="file"></label>
    <input type="file" id="ciFile" accept=".xlsx">
    <div style="margin-top:10px"><button type="button" id="ciRead" data-ci="read"></button></div>
    <div id="ciParsed"></div>
    <div id="ciPreview"></div>
    <div id="ciResult"></div>
    <div id="ciErr" class="err hidden" style="margin-top:14px"></div>
    <div id="ciList" style="margin-top:28px;padding-top:18px;border-top:1px solid var(--line)"></div>`;
  const $ = (id) => root.querySelector("#" + id);

  async function api(action, body = {}) {
    const resp = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token(), "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...body }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) { const e = new Error(data.error || "HTTP " + resp.status); e.draft = !!data.draft; throw e; }
    return data;
  }
  const showErr = (msg) => { s.error = msg; const el = $("ciErr"); el.textContent = msg || ""; el.classList.toggle("hidden", !msg); };
  const parseMsg = (e) => (e instanceof ParseError ? t("ci.err." + e.code, e.vars) : e.message);

  // ---- parsed file + stage controls ----
  function renderParsed() {
    const el = $("ciParsed");
    if (!s.parsed) { el.innerHTML = ""; return; }
    const st = s.parsed.stats;
    const line = s.kind === "NEW_ARRIVAL"
      ? t("ci.parsedArrival", { items: st.items, blocks: st.blocks, withCopy: st.blocksWithCopy, noCopy: st.withoutCopy })
      : t("ci.parsedTemplate", { products: st.products, values: st.values, lists: st.optionLists, options: st.options, off: st.off });
    const warns = s.parsed.warnings.slice(0, 8).map((w) => `<li>${esc(t("ci.warn." + w.code, w))}</li>`).join("");
    el.innerHTML = `
      <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--line)">
        <div class="detail-meta hint"><b>${esc(t("ci.kind." + s.kind))}</b> · ${esc(s.fileName)}</div>
        <div class="hint" style="line-height:1.5">${esc(line)}</div>
        ${warns ? `<ul class="hint" style="margin:8px 0 0 18px;padding:0">${warns}</ul>` : ""}
        <div class="row" style="margin-top:14px;margin-bottom:0">
          <div style="flex:0 0 150px"><label for="ciMonth">${esc(t("ci.month"))}</label><input type="text" id="ciMonth" value="${esc(s.month)}" placeholder="2026-10" maxlength="7"></div>
          <div style="flex:0 0 150px"><label for="ciApproved">${esc(t("ci.status"))}</label>
            <select id="ciApproved"><option value="1"${s.approved ? " selected" : ""}>${esc(t("ci.statusApproved"))}</option><option value="0"${s.approved ? "" : " selected"}>${esc(t("ci.statusDraft"))}</option></select></div>
          <div><button type="button" id="ciStage"${s.busy ? " disabled" : ""}>${esc(t(s.busy === "stage" ? "ci.staging" : "ci.stage"))}</button></div>
        </div>
      </div>`;
    $("ciMonth").addEventListener("input", (e) => { s.month = e.target.value.trim(); });
    $("ciApproved").addEventListener("change", (e) => { s.approved = e.target.value === "1"; });
    $("ciStage").addEventListener("click", stage);
  }

  // ---- preview ----
  const list = (items) => `<ul class="hint" style="margin:4px 0 0 18px;padding:0">${items.map((x) => `<li>${x}</li>`).join("")}</ul>`;
  function previewHtml(p) {
    const out = [];
    if (p.kind === "NEW_ARRIVAL") {
      out.push(esc(t("ci.pv.items", { n: p.items })));
      out.push(esc(t("ci.pv.ld", { same: p.long_description.same, new: p.long_description.new, ws: p.long_description.whitespace_only, differs: p.long_description.differs })));
      out.push(esc(t("ci.pv.sf", p.selling_features)));
      out.push(esc(t("ci.pv.cc", p.collection_copies)));
    } else {
      out.push(esc(t("ci.pv.products", { n: p.products, values: p.attribute_values })) + " (" + esc(Object.entries(p.by_category || {}).map(([k, v]) => `${k} ${v}`).join(", ")) + ")");
      out.push(esc(t("ci.pv.attrs", p.attributes)));
      if (p.new_fields?.length) out.push(esc(t("ci.pv.newFields", { n: p.new_fields.length, list: p.new_fields.join(", ") })));
      out.push(esc(t("ci.pv.options", p.options)));
    }
    let html = list(out);
    if (p.models_not_found) html += `<div class="warn">${esc(t("ci.pv.missing", { n: p.models_not_found, list: (p.models_not_found_list || []).join(", ") }))}</div>`;
    if (p.collection_name_mismatch?.length) {
      html += `<div class="warn">${esc(t("ci.pv.mismatch"))}${list(p.collection_name_mismatch.map((m) => esc(`${m.collection} ≠ ${m.in_catalog ?? "—"} (${m.model})`)))}</div>`;
    }
    if (p.off_list_count) {
      html += `<div class="warn">${esc(t("ci.pv.off", { n: p.off_list_count }))}${list((p.off_list || []).map((o) => esc(`${o.model} · ${o.category} / ${o.attribute}: ${o.value}`)))}</div>`;
    }
    if (p.differs_sample?.length) {
      html += `<div class="hint" style="margin-top:12px">${esc(t("ci.pv.sample"))}</div>` + p.differs_sample.map((d) =>
        `<div class="payload" style="max-height:none;margin:6px 0"><b>${esc(d.model)}</b>\n${esc(t("ci.pv.current"))}: ${esc(d.current)}\n${esc(t("ci.pv.incoming"))}: ${esc(d.incoming)}</div>`).join("");
    }
    if (p.warnings?.length) html += `<div class="hint" style="margin-top:10px">${esc(t("ci.pv.warnings"))}</div>` + list(p.warnings.slice(0, 8).map((w) => esc(t("ci.warn." + w.code, w))));
    return html;
  }

  function renderPreview() {
    const el = $("ciPreview");
    const b = s.batch;
    if (!b) { el.innerHTML = ""; return; }
    const staged = b.status === "STAGED";
    const buttons = staged
      ? `<button type="button" id="ciApply"${s.busy ? " disabled" : ""}>${esc(t(s.busy === "apply" ? "ci.applying" : (b.approved ? "ci.apply" : "ci.applyApprove")))}</button>
         <button type="button" id="ciDiscard" style="margin-left:8px;background:transparent;color:var(--bad);border:1px solid color-mix(in srgb,var(--bad) 45%,transparent)"${s.busy ? " disabled" : ""}>${esc(t("ci.discard"))}</button>`
      : "";
    el.innerHTML = `
      <div style="margin-top:20px;padding-top:16px;border-top:1px solid var(--line)">
        <p class="kicker">${esc(t("ci.previewTitle"))}</p>
        <div class="detail-meta hint">${esc(t("ci.kind." + b.kind))} · ${esc(b.release_month)} · ${esc(b.file_name || "")} · ${esc(t("ci.st." + b.status))}${b.approved ? "" : " · " + esc(t("ci.st.draft"))}</div>
        ${b.reused ? `<div class="hint">${esc(t("ci.pv.reused"))}</div>` : ""}
        ${b.preview ? previewHtml(b.preview) : ""}
        ${staged && !b.approved ? `<div class="hint" style="margin-top:10px">${esc(t("ci.isDraft"))}</div>` : ""}
        <div style="margin-top:14px">${buttons}</div>
      </div>`;
    $("ciApply")?.addEventListener("click", apply);
    $("ciDiscard")?.addEventListener("click", discard);
  }

  function renderResult() {
    const el = $("ciResult");
    if (!s.result) { el.innerHTML = ""; return; }
    const lines = RESULT_KEYS.filter((k) => s.result[k] > 0)
      .map((k) => esc(t("ci.res." + k, { n: s.result[k] })));
    el.innerHTML = `<div class="hint" style="margin-top:16px"><b>${esc(t("ci.done"))}</b>${lines.length ? list(lines) : ""}</div>`;
  }

  // ---- recent batches ----
  function renderList() {
    const el = $("ciList");
    const rows = s.batches;
    const body = !rows ? `<div class="hint">${esc(t("ci.loading"))}</div>`
      : !rows.length ? `<div class="hint">${esc(t("ci.noBatches"))}</div>`
      : `<table><thead><tr><th>${esc(t("ci.th.kind"))}</th><th>${esc(t("ci.th.month"))}</th><th>${esc(t("ci.th.status"))}</th><th>${esc(t("ci.th.file"))}</th><th>${esc(t("ci.th.by"))}</th><th>${esc(t("ci.th.at"))}</th><th></th></tr></thead><tbody>` +
        rows.map((r) => `<tr><td>${esc(t("ci.kind." + r.kind))}</td><td class="mono">${esc(r.release_month)}</td>` +
          `<td>${esc(t("ci.st." + r.status))}${r.approved ? "" : ` <span class="hint">· ${esc(t("ci.st.draft"))}</span>`}</td>` +
          `<td>${esc(r.file_name || "")}</td><td>${esc(r.created_by || "")}</td><td class="mono">${esc((r.applied_at || r.created_at || "").slice(0, 16).replace("T", " "))}</td>` +
          `<td><button type="button" data-view="${esc(r.id)}" style="padding:4px 10px;font-size:12px;background:var(--bg);color:var(--ink);border:1px solid var(--line)">${esc(t("ci.view"))}</button></td></tr>`).join("") +
        `</tbody></table>`;
    el.innerHTML = `<p class="kicker">${esc(t("ci.list"))}</p>${body}`;
  }

  function setTexts() {
    root.querySelectorAll("[data-ci]").forEach((el) => { el.textContent = t("ci." + el.dataset.ci); });
    $("ciRead").textContent = t(s.busy === "read" ? "ci.reading" : "ci.read");
  }
  function repaint() { setTexts(); renderParsed(); renderPreview(); renderResult(); renderList(); }

  // ---- actions ----
  async function loadList() {
    try { s.batches = (await api("list")).batches; } catch (e) { s.batches = []; showErr(e.message); }
    renderList();
  }

  $("ciRead").addEventListener("click", async () => {
    showErr(""); s.result = null; s.batch = null; s.parsed = null; renderParsed(); renderPreview(); renderResult();
    const file = $("ciFile").files[0];
    if (!file) { showErr(t("ci.noFile")); return; }
    s.busy = "read"; setTexts(); $("ciRead").disabled = true;
    try {
      const buf = await file.arrayBuffer();
      const wb = window.XLSX.read(buf, { type: "array" });
      const kind = detectKind(wb.SheetNames);
      if (!kind) throw new Error(t("ci.unknownKind", { sheets: wb.SheetNames.join(", ") }));
      const aoa = (name) => (wb.Sheets[name] ? window.XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null, blankrows: true, raw: true }) : null);
      const sheetName = (want) => wb.SheetNames.find((n) => n.toLowerCase() === want);
      s.parsed = kind === "NEW_ARRIVAL"
        ? parseNewArrival(aoa(sheetName("new arrival")))
        : parseTemplate({ Casegood: aoa(sheetName("casegood")), Seating: aoa(sheetName("seating")), Values: aoa(sheetName("values")) });
      s.kind = kind; s.fileName = file.name; s.fileHash = await sha256Hex(buf);
      s.month = monthFromFileName(file.name);
      // Draft unless the file name says approved: picking Approved is a deliberate step.
      s.approved = /approved/i.test(file.name);
    } catch (e) { showErr(parseMsg(e)); }
    s.busy = ""; $("ciRead").disabled = false; setTexts(); renderParsed();
  });

  async function stage() {
    showErr("");
    if (!/^\d{4}-\d{2}$/.test(s.month)) { showErr(t("ci.month") + ": YYYY-MM"); return; }
    s.busy = "stage"; renderParsed();
    try {
      const p = s.parsed;
      const payload = s.kind === "NEW_ARRIVAL"
        ? { items: p.items, blocks: p.blocks, warnings: p.warnings }
        : { rows: p.rows, options: p.options, warnings: p.warnings };
      const out = await api("stage", { kind: s.kind, release_month: s.month, approved: s.approved, file_name: s.fileName, file_hash: s.fileHash, payload });
      s.batch = { id: out.batch_id, kind: s.kind, release_month: s.month, file_name: s.fileName, status: "STAGED", approved: out.approved, preview: out.preview, reused: out.reused };
      s.result = null;
    } catch (e) { showErr(e.message); }
    s.busy = ""; renderParsed(); renderPreview(); loadList();
  }

  async function apply() {
    const b = s.batch; if (!b) return;
    if (!confirm(t(b.approved ? "ci.confirmApply" : "ci.confirmApprove"))) return;
    showErr(""); s.busy = "apply"; renderPreview();
    try {
      const out = await api("apply", { batch_id: b.id, mark_approved: !b.approved });
      s.result = out.summary; b.status = "APPLIED"; b.approved = true;
    } catch (e) { showErr(e.message); }
    s.busy = ""; renderPreview(); renderResult(); loadList();
  }

  async function discard() {
    const b = s.batch; if (!b || !confirm(t("ci.confirmDiscard"))) return;
    showErr(""); s.busy = "discard"; renderPreview();
    try { await api("discard", { batch_id: b.id }); s.batch = null; } catch (e) { showErr(e.message); }
    s.busy = ""; renderPreview(); loadList();
  }

  $("ciList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-view]");
    if (!btn) return;
    showErr(""); s.result = null;
    try {
      const r = await api("preview", { batch_id: btn.dataset.view });
      s.batch = { id: r.id, kind: r.kind, release_month: r.release_month, file_name: r.file_name, status: r.status, approved: r.approved, preview: r.preview };
      if (r.status === "APPLIED" && r.summary) s.result = r.summary;
    } catch (err) { showErr(err.message); }
    renderPreview(); renderResult();
    root.scrollIntoView?.({ block: "nearest" });
  });

  repaint();
  return { repaint, load: loadList };
}
