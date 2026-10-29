// node scripts/extract_template_rules.mjs "path/to/New Template.xlsx" [out.json]
//
// Reads what the template file itself says about its columns and writes it to
// scripts/wholesale_template_rules.json, which scripts/build_wholesale_attribute_prompts.py turns
// into prompt rules:
//   required   columns with a black header (Style_1, Color_1, Fabric Type...), some only for certain
//              item types ("Bed Type_1 【for item_type=Beds, Bedroom Set】")
//   exclusive  options boxed together on the Values sheet: at most one may be filled
// The same reader (readTemplateRules) is what the Export tab uses when it fills a template.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = process.argv[2];
const out = process.argv[3] || path.join(ROOT, "scripts/wholesale_template_rules.json");
if (!src) { console.error("usage: node scripts/extract_template_rules.mjs <template.xlsx> [out.json]"); process.exit(1); }

// a minimal zip reader (central directory + deflate), so no package is needed
function unzip(buf) {
  const files = new Map();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    files.set(name, method === 0 ? data : zlib.inflateRawSync(data));
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

const { readTemplateRules } = await import(pathToFileURL(path.join(ROOT, "web/wholesale-generator/content-export.js")).href);
const files = unzip(fs.readFileSync(src));
const Zip = { loadAsync: async () => ({ file: (n) => (files.has(n) ? { async: async () => files.get(n).toString("utf8") } : null) }) };
const rules = await readTemplateRules(Zip, null);
fs.writeFileSync(out, JSON.stringify({ source: path.basename(src), ...rules }, null, 1) + "\n");
console.log(`${rules.required.length} required columns, ${rules.exclusive.length} exclusive groups -> ${path.relative(ROOT, out)}`);
