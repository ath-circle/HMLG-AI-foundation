// =============================================================
// content-import.js · the "Content Import" tab of the Product Content Generation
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
import { buildNewArrivalAoA, fillTemplate, ExportError } from "./content-export.js";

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
    "ci.parsedArrival": "读到 {items} 个带文案的型号，分在 {blocks} 个 collection 块里（{withCopy} 个块有 collection 文案）；{noCopy} 个型号没有文案（套装、散件），已跳过。文件里有 Style / Color 的型号：{styles} 个 Style、{colors} 个 Color（会覆盖库里原来的）。",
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
    "ci.pv.style": "Style（Style#1-3）：{new} 个新增，{same} 个一致，{changed} 个会被文件里的整体替换。",
    "ci.pv.color": "Color（Color#1-3）：{new} 个新增，{same} 个一致，{changed} 个会被文件里的整体替换。",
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
    "ci.exKicker": "导出",
    "ci.exNote": "把数据库里的内容排成 New Arrival 表，或填进 New Template。导出 New Template 要选一份模板文件来填：只替换它 Casegood 和 Seating 的数据行（第 4 行起），表头、合并单元格、下拉选项、Values 页都原样保留。",
    "ci.exKind": "类型",
    "ci.exSource": "导出哪些型号",
    "ci.exPaste": "下面粘贴的型号",
    "ci.exBatchOpt": "{month} · {file}（{status}）",
    "ci.exTplFile": "要填的模板文件（.xlsx）",
    "ci.exTplHint": "默认用服务器上最新月份的模板：每个值放在哪一列，由它的三行表头决定。导入 New Template 时会自动存一份在服务器上。要用别的文件，选「上传一个文件…」。",
    "ci.exTplStored": "{month} · {file}（服务器上）",
    "ci.exTplUpload": "上传一个文件…",
    "ci.exTplKeep": "同时把这份文件存在服务器上，下次不用再传",
    "ci.exTplNoMonth": "文件名里看不出月份（例如 2026-10），所以没有存在服务器上。",
    "ci.exTplSaved": "已把这份模板存在服务器上。",
    "ci.tplSaved": "这份 New Template 文件已存在服务器上，导出时可以直接选用。",
    "ci.tplSaveFail": "导入成功，但模板文件没能存到服务器：{msg}",
    "ci.exTplMissing": "服务器上找不到这份模板，请重新上传。",
    "ci.exModels": "型号 — 每行一个",
    "ci.exGo": "导出",
    "ci.exWorking": "导出中…",
    "ci.exNoModels": "请粘贴型号，或选一个批次。",
    "ci.exNoTpl": "请先选要填的模板文件。",
    "ci.exDone": "已导出 {n} 个型号，文件“{file}”。",
    "ci.kind.GENERATED": "AI 生成的文案（Wholesale 批次）",
    "ci.kind.GENERATED_TEMPLATE": "AI 选的属性 → New Template（Wholesale 批次）",
    "ci.exGenTplNote": "把 AI 为这个批次选的网站筛选属性（Style、Color、Bed Type 等）填进你选的 New Template 文件：只替换它 Casegood 和 Seating 两页的数据行（第 4 行起），表头、合并单元格、下拉选项、Values 页都原样保留。AI 对资料标了「待复核」的型号仍会放进文件，下面会单独列出，请重点检查；这套 Prompt 不选属性的型号（比如 Mattress Set）不会放进文件，也会列出。人工检查后，到「内容导入」上传。",
    "ci.exNothingUsableAttrs": "这个批次里没有 AI 选出的属性可以导出（可能还没用带属性的 Prompt 生成）。",
    "ci.exGenBatchOpt": "{code} · {usable} 个可用 / 共 {items} 个{review}",
    "ci.exGenReview": "，{n} 个待复核",
    "ci.exNoGenBatch": "请先选一个 Wholesale 批次。",
    "ci.exNoGenBatches": "还没有 Wholesale 批次。",
    "ci.exGenNote": "Collection 名称（H 列）和 collection 文案（I 列）、产品文案（J 列）、卖点（K 列）都是 AI 写的（名称沿用产品库里的，库里没有才由 AI 起），其余列取自产品库。AI 标为「待复核」的型号，或生成失败的型号，不会放进文件，下面会列出原因。改完文字后，到「内容导入」上传这份文件（文件名里带 approved 才会默认「已批准」）。",
    "ci.exSkipped": "{n} 个型号没有可用的 AI 文案，没放进文件：{list}",
    "ci.exCollMissing": "{n} 个 collection 没有生成文案（I 列留空）：{list}",
    "ci.exSkippedStatus.REVIEW_REQUIRED": "待复核",
    "ci.exSkippedStatus.FAILED": "生成失败",
    "ci.exSkippedStatus.NO_ATTRIBUTES": "这套 Prompt 不选属性",
    "ci.exSkippedAttrs": "{n} 个型号没有 AI 选的属性，没放进文件：{list}",
    "ci.exFlagged": "{n} 个型号在文件里，但 AI 对它们的资料标了「待复核」（资料有出入），请重点检查这些型号的值：{list}",
    "ci.exNothingUsable": "这个批次里没有可用的 AI 文案可以导出。",
    "ci.exNotFound": "{n} 个型号不在产品库里，已跳过：{list}",
    "ci.exUnplaced": "{n} 个值在这份模板里找不到对应的列，没有写入：{list}",
    "ci.exSameStyle": "同一个 collection 的 Style 保持一致（各型号选的 Style 按票数取最多的，最多 3 个）",
    "ci.exMissingReq": "{n} 个必填格子是空的（模板里黑色表头的列，【】里写了适用的 item type 就只查那些）：{list}",
    "ci.exDropped": "{n} 个值被去掉了：模板里框在一起的选项只能选一个，保留了 AI 排在前面的那个：{list}",
    "ci.exMissingSheets": "这份模板里没有 {list} 表，对应的型号没有写入。",
    "ci.err.tplx.notXlsx": "这不是有效的 .xlsx 文件。",
    "ci.err.tplx.noHeader": "{sheet} 表看起来不是模板（A3 应该是 Model#）。",
    "ci.err.tplx.noSheets": "文件里既没有 Casegood 也没有 Seating 表。",
    "ci.err.tplx.noSheetData": "表格内容读不出来。",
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
    "ci.parsedArrival": "Read {items} model(s) with copy in {blocks} collection block(s) ({withCopy} with collection copy); {noCopy} model(s) without copy (sets, parts) skipped. Style / Color in the file: {styles} model(s) with Style, {colors} with Color (they replace what is stored).",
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
    "ci.pv.style": "Style (Style#1-3): {new} new, {same} unchanged, {changed} will be replaced as a whole by the file's.",
    "ci.pv.color": "Color (Color#1-3): {new} new, {same} unchanged, {changed} will be replaced as a whole by the file's.",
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
    "ci.exKicker": "Export",
    "ci.exNote": "Lays the database out into a New Arrival sheet, or fills a New Template. For a New Template pick the template file to fill: only the data rows (row 4 down) of its Casegood and Seating sheets are replaced; the header rows, merged cells, dropdowns and the Values sheet stay as they are.",
    "ci.exKind": "Type",
    "ci.exSource": "Which models",
    "ci.exPaste": "The models I paste below",
    "ci.exBatchOpt": "{month} · {file} ({status})",
    "ci.exTplFile": "Template to fill (.xlsx)",
    "ci.exTplHint": "The newest month's template stored on the server is chosen by default: its three header rows decide which column each value goes in. A New Template is stored there automatically when it is imported. To use another file, choose Upload a file.",
    "ci.exTplStored": "{month} · {file} (on the server)",
    "ci.exTplUpload": "Upload a file…",
    "ci.exTplKeep": "Also keep this file on the server, so it need not be uploaded again",
    "ci.exTplNoMonth": "The month (for example 2026-10) is not in the file name, so it was not kept on the server.",
    "ci.exTplSaved": "This template is now stored on the server.",
    "ci.tplSaved": "This New Template file is stored on the server and can be picked when exporting.",
    "ci.tplSaveFail": "Imported, but the template file could not be stored on the server: {msg}",
    "ci.exTplMissing": "The server has no such template; upload it again.",
    "ci.exModels": "Model numbers — one per line",
    "ci.exGo": "Export",
    "ci.exWorking": "Exporting…",
    "ci.exNoModels": "Paste model numbers or pick a batch.",
    "ci.exNoTpl": "Choose the template file to fill.",
    "ci.exDone": "Exported {n} model(s) to \"{file}\".",
    "ci.kind.GENERATED": "AI-generated copy (Wholesale batch)",
    "ci.kind.GENERATED_TEMPLATE": "AI-picked attributes → New Template (Wholesale batch)",
    "ci.exGenTplNote": "Fills the website filter attributes the AI picked for this batch (Style, Color, Bed Type...) into the New Template file you choose: only the data rows (row 4 down) of its Casegood and Seating sheets are replaced; the header rows, merged cells, dropdowns and the Values sheet stay as they are. A model whose facts the AI flagged for review is still in the file (listed below so you check it); a model whose prompt picks no attributes (for example a Mattress Set) is left out and listed. After checking, upload the file in Content Import.",
    "ci.exNothingUsableAttrs": "This batch has no AI-picked attributes to export (it may not have been generated with an attribute prompt yet).",
    "ci.exGenBatchOpt": "{code} · {usable} usable of {items}{review}",
    "ci.exGenReview": ", {n} need review",
    "ci.exNoGenBatch": "Choose a Wholesale batch first.",
    "ci.exNoGenBatches": "No Wholesale batches yet.",
    "ci.exGenNote": "The collection name (column H) and collection copy (column I), the product copy (column J) and the selling features (column K) are the AI's (the name is the catalog's when it has one, the AI only names a collection the catalog has none for); every other column comes from the catalog. A model the AI marked as needing review, or one that failed, is left out of the file and listed below with the reason. After editing the wording, upload the file in Content Import (a file name containing approved defaults to Approved).",
    "ci.exSkipped": "{n} model(s) have no usable AI copy and are not in the file: {list}",
    "ci.exCollMissing": "{n} collection(s) have no generated copy (column I is left empty): {list}",
    "ci.exSkippedStatus.REVIEW_REQUIRED": "needs review",
    "ci.exSkippedStatus.FAILED": "failed",
    "ci.exSkippedStatus.NO_ATTRIBUTES": "its prompt does not pick attributes",
    "ci.exSkippedAttrs": "{n} model(s) have no AI-picked attributes and are not in the file: {list}",
    "ci.exFlagged": "{n} model(s) are in the file, but the AI flagged their facts for review (they disagree): check these models' values: {list}",
    "ci.exNothingUsable": "This batch has no usable AI copy to export.",
    "ci.exNotFound": "{n} model(s) are not in the catalog and were left out: {list}",
    "ci.exUnplaced": "{n} value(s) found no column in this template and were not written: {list}",
    "ci.exSameStyle": "Give every model of a collection the same Style (the styles the models picked are voted, up to 3)",
    "ci.exMissingReq": "{n} required cell(s) are empty (the template's black-header columns; a 【】 note limits one to those item types): {list}",
    "ci.exDropped": "{n} value(s) were dropped: options boxed together in the template allow only one, so the one the AI listed first was kept: {list}",
    "ci.exMissingSheets": "This template has no {list} sheet; those models were not written.",
    "ci.err.tplx.notXlsx": "That file is not a valid .xlsx.",
    "ci.err.tplx.noHeader": "The {sheet} sheet does not look like a template (cell A3 should be \"Model#\").",
    "ci.err.tplx.noSheets": "The file has neither a Casegood nor a Seating sheet.",
    "ci.err.tplx.noSheetData": "The sheet's contents could not be read.",
  },
});

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const RESULT_KEYS = ["long_description_written", "selling_features_written", "collection_copies_written", "attributes_written", "fields_created", "options_written", "models_not_found"];

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// root: the Content Import card. exportRoot: the Export card (its own tab: the export box
// and the recent-batches list). url: the import-content endpoint. token(): the signed-in
// user's access token (falls back to the anon key, which the function then refuses).
// onViewBatch(): called after "View" in the batch list loads a batch, so the page can
// switch to the Content Import tab where the preview is shown.
export function initContentImport({ root, exportRoot, url, token, onViewBatch }) {
  const s = {
    parsed: null, kind: null, fileName: "", fileHash: "", month: "", approved: true,
    batch: null,     // { id, kind, status, approved, preview, summary }
    result: null, error: null, batches: null, busy: "", templates: [], tplUserPicked: false, fileBytes: null, stageNote: "",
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
    <div id="ciStageNote" class="hint" style="margin-top:10px"></div>
    <div id="ciErr" class="err hidden" style="margin-top:14px"></div>`;
  exportRoot.innerHTML = `
    <div id="ciExport">
      <p class="kicker" data-ci="exKicker"></p>
      <div class="hint" id="ciExNote" data-ci="exNote" style="line-height:1.5"></div>
      <div class="hint hidden" id="ciExGenNote" data-ci="exGenNote" style="line-height:1.5"></div>
      <label id="ciExSameStyleRow" class="hidden" style="display:flex;gap:8px;align-items:center;margin-top:10px;font-weight:normal"><input type="checkbox" id="ciExSameStyle" checked style="width:auto"> <span data-ci="exSameStyle"></span></label>
      <div class="row" style="margin-top:12px;margin-bottom:0">
        <div style="flex:0 0 190px"><label for="ciExKind" data-ci="exKind"></label>
          <select id="ciExKind"><option value="GENERATED"></option><option value="GENERATED_TEMPLATE"></option><option value="NEW_ARRIVAL"></option><option value="NEW_TEMPLATE"></option></select></div>
        <div style="flex:1;min-width:220px"><label for="ciExSource" data-ci="exSource"></label><select id="ciExSource"></select></div>
      </div>
      <div id="ciExTpl" class="hidden" style="margin-top:12px">
        <label for="ciExTplPick" data-ci="exTplFile"></label>
        <select id="ciExTplPick"></select>
        <div id="ciExTplUpload" class="hidden" style="margin-top:8px">
          <input type="file" id="ciExTplFile" accept=".xlsx">
          <label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-weight:normal"><input type="checkbox" id="ciExTplKeep" checked style="width:auto"> <span data-ci="exTplKeep"></span></label>
        </div>
        <div class="hint" data-ci="exTplHint" style="margin-top:6px;line-height:1.5"></div>
      </div>
      <div id="ciExPaste" style="margin-top:12px">
        <label for="ciExModels" data-ci="exModels"></label>
        <textarea id="ciExModels" style="min-height:90px" spellcheck="false"></textarea>
      </div>
      <div style="margin-top:12px"><button type="button" id="ciExGo"></button></div>
      <div id="ciExResult" style="margin-top:12px"></div>
      <div id="ciExErr" class="err hidden" style="margin-top:14px"></div>
    </div>
    <div id="ciList" style="margin-top:28px;padding-top:18px;border-top:1px solid var(--line)">
      <p class="kicker" data-ci="list"></p>
      <div id="ciListBody"></div>
    </div>`;
  const $ = (id) => root.querySelector("#" + id) || exportRoot.querySelector("#" + id);

  // base64 <-> bytes for the template files (chunked: spreading a big array overflows the stack)
  function toB64(buf) {
    const u8 = new Uint8Array(buf); let bin = "";
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fromB64(b64) {
    const bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  const saveTemplate = (bytes, name, month) => api("save_template", { file_name: name, release_month: month, file_base64: toB64(bytes) });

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
  // One message, shown in whichever tab is on screen (the import card and the export card
  // each have an error line; the hidden one is never seen).
  const showErr = (msg) => {
    s.error = msg;
    ["ciErr", "ciExErr"].forEach((id) => { const el = $(id); el.textContent = msg || ""; el.classList.toggle("hidden", !msg); });
  };
  const parseMsg = (e) => (e instanceof ParseError ? t("ci.err." + e.code, e.vars) : e.message);

  // ---- parsed file + stage controls ----
  function renderParsed() {
    const el = $("ciParsed");
    if (!s.parsed) { el.innerHTML = ""; return; }
    const st = s.parsed.stats;
    const line = s.kind === "NEW_ARRIVAL"
      ? t("ci.parsedArrival", { items: st.items, blocks: st.blocks, withCopy: st.blocksWithCopy, noCopy: st.withoutCopy, styles: st.styles || 0, colors: st.colors || 0 })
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
      if (p.style && (p.style.new + p.style.same + p.style.changed)) out.push(esc(t("ci.pv.style", p.style)));
      if (p.color && (p.color.new + p.color.same + p.color.changed)) out.push(esc(t("ci.pv.color", p.color)));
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
    const el = $("ciListBody");
    const rows = s.batches;
    const body = !rows ? `<div class="hint">${esc(t("ci.loading"))}</div>`
      : !rows.length ? `<div class="hint">${esc(t("ci.noBatches"))}</div>`
      : `<table><thead><tr><th>${esc(t("ci.th.kind"))}</th><th>${esc(t("ci.th.month"))}</th><th>${esc(t("ci.th.status"))}</th><th>${esc(t("ci.th.file"))}</th><th>${esc(t("ci.th.by"))}</th><th>${esc(t("ci.th.at"))}</th><th></th></tr></thead><tbody>` +
        rows.map((r) => `<tr><td>${esc(t("ci.kind." + r.kind))}</td><td class="mono">${esc(r.release_month)}</td>` +
          `<td>${esc(t("ci.st." + r.status))}${r.approved ? "" : ` <span class="hint">· ${esc(t("ci.st.draft"))}</span>`}</td>` +
          `<td>${esc(r.file_name || "")}</td><td>${esc(r.created_by || "")}</td><td class="mono">${esc((r.applied_at || r.created_at || "").slice(0, 16).replace("T", " "))}</td>` +
          `<td><button type="button" data-view="${esc(r.id)}" style="padding:4px 10px;font-size:12px;background:var(--bg);color:var(--ink);border:1px solid var(--line)">${esc(t("ci.view"))}</button></td></tr>`).join("") +
        `</tbody></table>`;
    el.innerHTML = body;
  }

  // ---- export ----
  // The "which models" choices: the models pasted below, or one batch of the chosen type
  // (its models in the file's own order). Rebuilt when the type or the batch list changes.
  function renderExportSource() {
    const kind = $("ciExKind").value, sel = $("ciExSource"), keep = sel.value;
    const gen = kind === "GENERATED" || kind === "GENERATED_TEMPLATE";
    const opts = gen
      ? (s.genBatches || []).map((b) =>
          `<option value="${esc(b.id)}">${esc(t("ci.exGenBatchOpt", { code: b.batch_code, usable: b.usable, items: b.items, review: b.review ? t("ci.exGenReview", { n: b.review }) : "" }))}</option>`)
      : [`<option value="">${esc(t("ci.exPaste"))}</option>`].concat(
          (s.batches || []).filter((b) => b.kind === kind && b.status !== "SUPERSEDED").map((b) =>
            `<option value="${esc(b.id)}">${esc(t("ci.exBatchOpt", { month: b.release_month, file: b.file_name || "", status: t("ci.st." + b.status) }))}</option>`));
    sel.innerHTML = opts.join("");
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
    $("ciExTpl").classList.toggle("hidden", kind !== "NEW_TEMPLATE" && kind !== "GENERATED_TEMPLATE");
    renderTplPick();
    $("ciExPaste").classList.toggle("hidden", gen || !!sel.value);
    $("ciExGenNote").classList.toggle("hidden", !gen);
    $("ciExSameStyleRow").classList.toggle("hidden", !gen);
    $("ciExGenNote").textContent = t(kind === "GENERATED_TEMPLATE" ? "ci.exGenTplNote" : "ci.exGenNote");
    $("ciExNote").classList.toggle("hidden", gen);
  }
  // the stored templates (newest month first), then "Upload a file..."; the newest stored one is the default
  function renderTplPick() {
    const sel = $("ciExTplPick"), keep = sel.value, had = sel.options.length > 0;
    const opts = (s.templates || []).map((x) => `<option value="${esc(x.id)}">${esc(t("ci.exTplStored", { month: x.release_month, file: x.file_name }))}</option>`);
    opts.push(`<option value="">${esc(t("ci.exTplUpload"))}</option>`);
    sel.innerHTML = opts.join("");
    // until the person chooses, the newest stored template is the default (it may arrive after the first paint)
    if (s.tplUserPicked && had && [...sel.options].some((o) => o.value === keep)) sel.value = keep;
    else sel.selectedIndex = 0;
    $("ciExTplUpload").classList.toggle("hidden", sel.value !== "");
  }
  $("ciExTplPick").addEventListener("change", () => { s.tplUserPicked = true; $("ciExTplUpload").classList.toggle("hidden", $("ciExTplPick").value !== ""); });

  function setExportTexts() {
    [...$("ciExKind").options].forEach((o) => { o.textContent = t("ci.kind." + o.value); });
    $("ciExGo").textContent = t(s.busy === "export" ? "ci.exWorking" : "ci.exGo");
    renderExportSource();
  }
  $("ciExKind").addEventListener("change", renderExportSource);
  $("ciExSource").addEventListener("change", () => $("ciExPaste").classList.toggle("hidden", $("ciExKind").value.startsWith("GENERATED") || !!$("ciExSource").value));

  function download(bytes, name) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  // "5599-71*7 (needs review: <the AI's flag>)" — the reason is why a person has to look at it
  const skippedLabel = (k) => {
    const st = t("ci.exSkippedStatus." + k.status);
    return `${k.model} (${st === "ci.exSkippedStatus." + k.status ? k.status : st}${k.reason ? ": " + k.reason : ""})`;
  };
  const cut = (arr, n = 8) => arr.slice(0, n).join(", ") + (arr.length > n ? ` … (+${arr.length - n})` : "");

  $("ciExGo").addEventListener("click", async () => {
    showErr(""); $("ciExResult").innerHTML = "";
    const kind = $("ciExKind").value, batchId = $("ciExSource").value;
    const models = $("ciExModels").value.split(/[\n,;\t]/).map((x) => x.trim()).filter(Boolean);
    const isGen = kind.startsWith("GENERATED");
    if (isGen && !batchId) { showErr(t((s.genBatches || []).length ? "ci.exNoGenBatch" : "ci.exNoGenBatches")); return; }
    if (!isGen && !batchId && !models.length) { showErr(t("ci.exNoModels")); return; }
    const needsTpl = kind === "NEW_TEMPLATE" || kind === "GENERATED_TEMPLATE";
    const tplPick = $("ciExTplPick").value, tplFile = $("ciExTplFile").files[0];
    if (needsTpl && !tplPick && !tplFile) { showErr(t("ci.exNoTpl")); return; }
    s.busy = "export"; $("ciExGo").disabled = true; setExportTexts();
    try {
      const generated = isGen;
      const data = kind === "GENERATED_TEMPLATE" ? await api("export_generated_template", { batch_id: batchId, same_style: $("ciExSameStyle").checked })
        : generated ? await api("export_generated", { batch_id: batchId, same_style: $("ciExSameStyle").checked })
        : await api("export", { kind, ...(batchId ? { batch_id: batchId } : { models }) });
      const lines = [];
      let name, bytes, count, notFound = [], unplaced = [], missingReq = [], dropped = [], missingSheets = null, tplNote = "";
      if (generated && !(data.products || []).length) {
        showErr(t(kind === "GENERATED_TEMPLATE" ? "ci.exNothingUsableAttrs" : "ci.exNothingUsable"));
        if ((data.skipped || []).length) lines.push(esc(t(kind === "GENERATED_TEMPLATE" ? "ci.exSkippedAttrs" : "ci.exSkipped", { n: data.skipped.length, list: cut(data.skipped.map(skippedLabel)) })));
        $("ciExResult").innerHTML = lines.length ? `<div class="hint">${lines.join("")}</div>` : "";
        s.busy = ""; $("ciExGo").disabled = false; setExportTexts();
        return;
      }
      if (kind === "NEW_ARRIVAL" || kind === "GENERATED") {
        const { aoa, stats } = buildNewArrivalAoA(data);
        const wb = window.XLSX.utils.book_new();
        const ws = window.XLSX.utils.aoa_to_sheet(aoa);
        ws["!cols"] = [18, 26, 10, 12, 16, 30, 4, 18, 50, 60, 60, 20, 20, 20, 12, 12, 12].map((wch) => ({ wch }));
        window.XLSX.utils.book_append_sheet(wb, ws, "new arrival");
        bytes = window.XLSX.write(wb, { type: "array", bookType: "xlsx" });
        const label = batchId ? (s.batches || []).find((b) => b.id === batchId)?.release_month : new Date().toISOString().slice(0, 10);
        name = generated ? `AI generated copy ${data.batch_code}.xlsx` : `New Arrival export ${label || ""}`.trim() + ".xlsx";
        count = stats.items; notFound = stats.notFound;
      } else {
        // the template: a stored one, or the file the person chose (optionally kept on the server)
        let tplBytes, tplName;
        if (tplPick) {
          const got = await api("get_template", { id: tplPick });
          if (!got.template) throw new Error(t("ci.exTplMissing"));
          tplBytes = fromB64(got.file_base64); tplName = got.template.file_name;
        } else {
          tplBytes = await tplFile.arrayBuffer(); tplName = tplFile.name;
          if ($("ciExTplKeep").checked) {
            const month = monthFromFileName(tplName);
            if (!month) tplNote = t("ci.exTplNoMonth");
            else { try { await saveTemplate(tplBytes, tplName, month); tplNote = t("ci.exTplSaved"); loadList(); } catch { /* the export goes on without it */ } }
          }
        }
        const out = await fillTemplate(window.JSZip, tplBytes, data);
        bytes = out.bytes; count = out.stats.products; notFound = out.stats.notFound; unplaced = out.stats.unplaced; missingReq = out.stats.missing; dropped = out.stats.dropped;
        missingSheets = out.stats.missingSheets;
        name = tplName.replace(/\.xlsx$/i, "") + (kind === "GENERATED_TEMPLATE" ? ` - AI attributes ${data.batch_code}.xlsx` : " - export.xlsx");
      }
      download(bytes, name);
      lines.push(`<b>${esc(t("ci.exDone", { n: count, file: name }))}</b>`);
      if (generated && (data.skipped || []).length) lines.push(esc(t(kind === "GENERATED_TEMPLATE" ? "ci.exSkippedAttrs" : "ci.exSkipped", { n: data.skipped.length, list: cut(data.skipped.map(skippedLabel), 12) })));
      if (generated && (data.flagged || []).length) lines.push(esc(t("ci.exFlagged", { n: data.flagged.length, list: cut(data.flagged.map((f) => f.model), 12) })));
      if (generated && (data.collections_missing || []).length) {
        lines.push(esc(t("ci.exCollMissing", { n: data.collections_missing.length, list: cut(data.collections_missing.map((c) => c.name || (c.models || []).join("/")), 12) })));
      }
      if (notFound.length) lines.push(esc(t("ci.exNotFound", { n: notFound.length, list: cut(notFound) })));
      if (missingReq.length) lines.push(esc(t("ci.exMissingReq", { n: missingReq.length, list: cut(missingReq.map((m) => `${m.model} · ${m.slot}`)) })));
      if (dropped.length) lines.push(esc(t("ci.exDropped", { n: dropped.length, list: cut(dropped.map((d) => `${d.model} · ${d.dropped} (kept ${d.kept})`)) })));
      if (unplaced.length) lines.push(esc(t("ci.exUnplaced", { n: unplaced.length, list: cut(unplaced.map((u) => `${u.model} · ${u.attr} / ${u.slot}`)) })));
      if (missingSheets) lines.push(esc(t("ci.exMissingSheets", { list: missingSheets.join(", ") })));
      if (tplNote) lines.push(esc(tplNote));
      $("ciExResult").innerHTML = `<div class="hint">${lines.map((l, i) => (i ? `<div class="warn" style="margin-top:8px">${l}</div>` : l)).join("")}</div>`;
    } catch (e) {
      showErr(e instanceof ExportError ? t("ci.err." + e.code, e.vars) : e.message);
    }
    s.busy = ""; $("ciExGo").disabled = false; setExportTexts();
  });

  function setTexts() {
    [root, exportRoot].forEach((r) => r.querySelectorAll("[data-ci]").forEach((el) => { el.textContent = t("ci." + el.dataset.ci); }));
    $("ciRead").textContent = t(s.busy === "read" ? "ci.reading" : "ci.read");
    setExportTexts();
  }
  function repaint() { setTexts(); renderParsed(); renderPreview(); renderResult(); renderList(); }

  // ---- actions ----
  async function loadList() {
    try { s.batches = (await api("list")).batches; } catch (e) { s.batches = []; showErr(e.message); }
    try { s.genBatches = (await api("generated_batches")).batches; } catch (e) { s.genBatches = []; showErr(e.message); }
    try { s.templates = (await api("templates")).templates; } catch { s.templates = []; }
    renderList(); renderExportSource();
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
      s.kind = kind; s.fileName = file.name; s.fileHash = await sha256Hex(buf); s.fileBytes = buf;
      s.month = monthFromFileName(file.name);
      // Draft unless the file name says approved: picking Approved is a deliberate step.
      s.approved = /approved/i.test(file.name);
    } catch (e) { showErr(parseMsg(e)); }
    s.busy = ""; $("ciRead").disabled = false; setTexts(); renderParsed();
  });

  async function stage() {
    if (s.demo) return;     // a tour screen, not a real file
    showErr("");
    if (!/^\d{4}-\d{2}$/.test(s.month)) { showErr(t("ci.month") + ": YYYY-MM"); return; }
    s.busy = "stage"; renderParsed();
    try {
      const p = s.parsed;
      const payload = s.kind === "NEW_ARRIVAL"
        ? { items: p.items, blocks: p.blocks, attrs: p.attrs, warnings: p.warnings }
        : { rows: p.rows, options: p.options, warnings: p.warnings };
      const out = await api("stage", { kind: s.kind, release_month: s.month, approved: s.approved, file_name: s.fileName, file_hash: s.fileHash, payload });
      s.batch = { id: out.batch_id, kind: s.kind, release_month: s.month, file_name: s.fileName, status: "STAGED", approved: out.approved, preview: out.preview, reused: out.reused };
      s.result = null;
      // a New Template file is kept on the server so the Export tab need not be given it again;
      // a failure here never undoes the staging
      s.stageNote = "";
      if (s.kind === "NEW_TEMPLATE" && s.fileBytes) {
        try { await saveTemplate(s.fileBytes, s.fileName, s.month); s.stageNote = t("ci.tplSaved"); }
        catch (e) { s.stageNote = t("ci.tplSaveFail", { msg: e.message }); }
      }
      $("ciStageNote").textContent = s.stageNote;
    } catch (e) { showErr(e.message); }
    s.busy = ""; renderParsed(); renderPreview(); loadList();
  }

  async function apply() {
    const b = s.batch; if (!b || s.demo) return;
    if (!confirm(t(b.approved ? "ci.confirmApply" : "ci.confirmApprove"))) return;
    showErr(""); s.busy = "apply"; renderPreview();
    try {
      const out = await api("apply", { batch_id: b.id, mark_approved: !b.approved });
      s.result = out.summary; b.status = "APPLIED"; b.approved = true;
    } catch (e) { showErr(e.message); }
    s.busy = ""; renderPreview(); renderResult(); loadList();
  }

  async function discard() {
    const b = s.batch; if (!b || s.demo || !confirm(t("ci.confirmDiscard"))) return;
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
    onViewBatch?.();
    root.scrollIntoView?.({ block: "nearest" });
  });

  // ---- tour demo ----
  // The guided tour shows made-up screens (a read file, a preview) so a step can point at
  // them. Nothing here calls the API; demoOff() puts back what was on screen before.
  const DEMO_PREVIEW = {
    kind: "NEW_ARRIVAL", items: 69, models_not_found: 0, models_not_found_list: [],
    long_description: { new: 0, same: 67, whitespace_only: 0, differs: 2 },
    selling_features: { new: 69, same: 0, changed: 0 },
    collection_copies: { blocks: 10, members: 61 },
    collection_name_mismatch: [], warnings: [],
    differs_sample: [{ model: "4222BEG-1", current: "…its high curved back and feather and down blend seating provide comfortable, plush support…", incoming: "…its high curved back and cushioned seat provide comfortable support…" }],
  };
  let saved = null;
  function demo(stage) {
    if (!saved) saved = { parsed: s.parsed, kind: s.kind, fileName: s.fileName, month: s.month, approved: s.approved, batch: s.batch, result: s.result, error: s.error };
    Object.assign(s, { parsed: null, batch: null, result: null });
    if (stage === "parsed" || stage === "preview") {
      Object.assign(s, {
        kind: "NEW_ARRIVAL", fileName: "2026_9 New Arrival - approved.xlsx", month: "2026-09", approved: true,
        parsed: { stats: { items: 69, blocks: 17, blocksWithCopy: 10, withoutCopy: 7 }, warnings: [] },
      });
    }
    if (stage === "preview") {
      s.batch = { id: "demo", kind: "NEW_ARRIVAL", release_month: "2026-09", file_name: s.fileName, status: "STAGED", approved: true, preview: DEMO_PREVIEW };
    }
    s.demo = true; showErr("");
    renderParsed(); renderPreview(); renderResult();
  }
  function demoOff() {
    if (!saved) return;
    Object.assign(s, saved); saved = null; s.demo = false;
    renderParsed(); renderPreview(); renderResult();
  }

  repaint();
  return { repaint, load: loadList, demo, demoOff };
}
