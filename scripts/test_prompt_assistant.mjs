// Runs every Prompt Assistant test. Needs Node 24+ (it runs the Edge Function's TypeScript directly) and nothing else:
//
//   node scripts/test_prompt_assistant.mjs
//
// Nothing here touches Airtable, Supabase or the network: the real request handler of the Edge Function runs
// against a fake of both (scripts/prompt-assistant/fakes.mjs, seeded from airtable-backup/).
//   test_api.mjs            the Edge Function handler: auth, load, save/conflicts, push, publish, retire, delete
//   test_sb_store.mjs       the same handler working on prompt rows kept in Supabase (sql/121, 122)
//   test_client.mjs         the page's own scripts + that handler together: start up, autosave, push, drift, delete, two browsers
//   test_limits.mjs ...     the page's model: limits and variables, refactoring a field, checks, shared blocks, field sync
//   test_undo.mjs           undo / redo (Ctrl+Z) of cell moves, deletes, typing, shared blocks
//   test_schema_block.mjs   the Output Schema as a shared block
//   test_block_apply.mjs    applying a shared block to everyone in its group / marketplace
//   test_enum_edit.mjs      adding / renaming / removing the values of an enum field
//   test_i18n.mjs           中文 / English: the whole page drawn in English has no Chinese left in it
//   test_required_any_of.mjs  Required Any Of: the picker, the whitelist order, push, undo, the check
//   test_tour.mjs           admin only (the page, boot.js, the home tile), the guided tour, the guide page
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "prompt-assistant");
const files = ["test_api.mjs", "test_client.mjs", "test_limits.mjs", "test_refactor.mjs", "test_checks.mjs", "test_blocks_fields.mjs", "test_tour.mjs", "test_undo.mjs", "test_schema_block.mjs", "test_block_apply.mjs", "test_enum_edit.mjs", "test_i18n.mjs", "test_validation_keys.mjs", "test_block_limits.mjs", "test_required_any_of.mjs", "test_marketplaces.mjs", "test_sb_store.mjs"];
let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(dir, f)], { encoding: "utf8" });
  const lines = (r.stdout + r.stderr).trim().split("\n");
  const fails = lines.filter((l) => /^\s*FAIL:/.test(l));
  const last = lines[lines.length - 1];
  console.log((r.status === 0 ? "PASS " : "FAIL ") + f.padEnd(24) + " " + last);
  if (r.status !== 0) { failed++; console.log(fails.slice(0, 8).join("\n") || lines.slice(-12).join("\n")); }
}
console.log(failed ? `\n${failed} test file(s) failed` : "\nall Prompt Assistant tests passed");
process.exitCode = failed ? 1 : 0;
