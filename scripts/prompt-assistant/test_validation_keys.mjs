// The validation rules (prompt_versions.validation_config) the generation function reads, and the page's list of them.
//   node scripts/prompt-assistant/test_validation_keys.mjs
//
// listing-api/index.ts is a Deno program (Deno.serve at the top level), so this cannot import it: it cuts the validation
// block out of the source (countWords ... targetedRetry), strips the types and runs it with a stand-in for the model call.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { bootClient, ROOT } from "./harness.mjs";
import { makeKit } from "./testkit.mjs";

const T = makeKit("Prompt Assistant: validation keys (listing-api)");
console.error = () => {};   // the function logs when a retry call comes back empty; the stand-in model always does
const src = fs.readFileSync(path.join(ROOT, "supabase/functions/listing-api/index.ts"), "utf8").replace(/\r\n/g, "\n");
const a = src.indexOf("function countWords(");
const b = src.indexOf("// Trace shape saved to ai_responses.last_validation");
T.ok(a > 0 && b > a, "found the validation block in listing-api/index.ts");
const block = src.slice(a, b);
const calls = [];
const js = stripTypeScriptTypes(block, { mode: "strip" });
const lib = new Function("callLLM", "extractJson", js + "\nreturn { validateListingOutput, targetedRetry, countWords };")(
  async (system, user) => { calls.push(user); return "x"; },
  () => null,
);
const words = (n) => Array.from({ length: n }, (_, i) => "w" + i).join(" ");
const str = (n) => "a".repeat(n);
const rules = (o) => lib.validateListingOutput({ b: o.value }, { b: o.rule });

{
  T.section("words only: exactly what it did before");
  const rule = { exact_items: 5, item_min_words: 8, item_max_words: 15, total_min_words: 40, total_max_words: 75 };
  T.eq(rules({ rule, value: [words(10), words(10), words(10), words(10), words(10)] }).valid, true, "five 10-word items pass");
  const r = rules({ rule, value: [words(10), words(3), words(10), words(10), words(30)] });
  T.eq(r.errors.map((e) => e.rule + (e.index !== undefined ? "[" + e.index + "]" : "")), ["item_min_words[1]", "item_max_words[4]"], "a short item and a long item are flagged by index");
  T.eq(rules({ rule: { exact_items: 5 }, value: [str(3)] }).errors[0].rule, "exact_items", "the item count");
  T.eq(rules({ rule: { min_chars: 10, max_chars: 20 }, value: str(5) }).errors[0].rule, "min_chars", "a scalar's min_chars still works");
}

{
  T.section("characters on an array");
  const rule = { exact_items: 5, item_min_chars: 50, item_max_chars: 110, total_min_chars: 240, total_max_chars: 550 };
  T.eq(rules({ rule, value: [str(60), str(60), str(60), str(60), str(60)] }).valid, true, "five 60-character items (300 in all) pass");
  const r1 = rules({ rule, value: [str(60), str(20), str(60), str(120), str(60)] });
  T.eq(r1.errors.map((e) => e.rule + (e.index !== undefined ? "[" + e.index + "]" : "") + ":" + e.actual), ["item_min_chars[1]:20", "item_max_chars[3]:120"], "a short and a long item are flagged by index, with their length");
  const r2 = rules({ rule, value: [str(50), str(50), str(50), str(50), str(50)] });
  T.eq(r2.errors.map((e) => e.rule + ":" + e.actual), [], "250 characters in all is inside 240–550 (no error)");
  const r3 = rules({ rule: { total_min_chars: 240, total_max_chars: 550 }, value: [str(50), str(50), str(50)] });
  T.eq(r3.errors.map((e) => e.rule + ":" + e.actual), ["total_min_chars:150"], "a total below the minimum is flagged, and a rule with only character totals is an array rule too");
  const r4 = rules({ rule: { total_max_chars: 100 }, value: [str(60), str(60)] });
  T.eq(r4.errors.map((e) => e.rule + ":" + e.actual), ["total_max_chars:120"], "a total above the maximum");
  const mixed = rules({ rule: { item_min_words: 3, item_min_chars: 10 }, value: ["ab cd"] });
  T.eq(mixed.errors.map((e) => e.rule).sort(), ["item_min_chars", "item_min_words"], "words and characters are each checked on their own");
  T.eq(rules({ rule, value: [str(60), 7, str(60), str(60), str(60)] }).errors.map((e) => e.rule + "[" + e.index + "]"), ["item_min_chars[1]"], "a non-string item counts as empty");
}

{
  T.section("the retry request is written in the unit of the rule");
  const arr = [str(60), str(20), str(60), str(60), str(60)];
  const word = (n) => Array.from({ length: n }, () => "ab").join(" ");
  // one item: characters
  calls.length = 0;
  const rule = { exact_items: 5, item_min_chars: 50, item_max_chars: 110, total_min_chars: 240, total_max_chars: 550 };
  let errors = lib.validateListingOutput({ b: arr }, { b: rule }).errors;
  await lib.targetedRetry({ system_prompt: "s", model_config: {} }, "USER", { b: arr }, errors, { b: rule });
  T.ok(calls.length === 1 && /Currently 20 characters \(too short\)\./.test(calls[0]) && /Required range: 50–110 characters\./.test(calls[0]) && !/ words/.test(calls[0].split("Previous")[1] || ""), "one short item: asked again in characters (" + (calls[0] || "").split("\n").filter((l) => /Currently|Required/.test(l)).join(" / ") + ")");
  // one item: words (unchanged)
  calls.length = 0;
  const wrule = { exact_items: 5, item_min_words: 8, item_max_words: 15, target_item_min_words: 10, target_item_max_words: 13 };
  const warr = [word(10), word(3), word(10), word(10), word(10)];
  errors = lib.validateListingOutput({ b: warr }, { b: wrule }).errors;
  await lib.targetedRetry({ system_prompt: "s", model_config: {} }, "USER", { b: warr }, errors, { b: wrule });
  T.eq((calls[0] || "").split("\n").filter((l) => /Currently|Required|Target/.test(l)), ["Currently 3 words (too short).", "Required range: 8–15 words.", "Target range: 10–13 words — aim for this range, not just the legal minimum/maximum."], "a words-only rule asks exactly as it always did");
  // the whole array: characters, words, both
  const whole = async (rule, value) => {
    calls.length = 0;
    const errs = lib.validateListingOutput({ b: value }, { b: rule }).errors;
    await lib.targetedRetry({ system_prompt: "s", model_config: {} }, "USER", { b: value }, errs, { b: rule });
    return calls[0] || "";
  };
  let m = await whole({ exact_items: 5, item_min_chars: 50, item_max_chars: 110, total_min_chars: 240, total_max_chars: 550 }, [str(60), str(60)]);
  T.ok(/Previous b \(120 characters \/ 2 words total across 2 item\(s\)\)/.test(m) && /Required: exactly 5 items, 50–110 characters each, 240–550 characters total\. /.test(m), "a wrong item count: the whole array is asked for again, in characters");
  m = await whole({ exact_items: 5, item_min_words: 8, item_max_words: 15, total_min_words: 40, total_max_words: 75 }, [word(3), word(3)]);
  T.ok(/Previous b \(6 words total across 2 item\(s\)\)/.test(m) && /Required: exactly 5 items, 8–15 words each, 40–75 words total\. /.test(m) && !/characters/.test(m.split("Previous")[1]), "a words-only rule: the same wording as before");
  m = await whole({ exact_items: 5, item_min_words: 8, item_max_words: 15, item_min_chars: 50, item_max_chars: 110 }, [word(3), word(3)]);
  T.ok(/50–110 characters each/.test(m) && /8–15 words each/.test(m), "both units given: both are asked for");
}

{
  T.section("the page and the function agree on the keys");
  const iface = src.slice(src.indexOf("interface FieldValidationRule {"), src.indexOf("}", src.indexOf("interface FieldValidationRule {")));
  const fnKeys = new Set([...iface.replace(/\/\/.*$/gm, "").matchAll(/\b([a-z_]+)\?:/g)].map((m) => m[1]));
  const X = await bootClient();
  const pageKeys = new Set(X.VAL_SUPPORTED);
  T.eq([...pageKeys].filter((k) => !fnKeys.has(k)), [], "every key the page treats as 'the validation code reads it' is one listing-api reads");
  T.eq([...fnKeys].filter((k) => !pageKeys.has(k)), [], "...and every key listing-api reads is known to the page");
  const metricKeys = new Set(Object.values(X.VKEYS).flat().filter((k) => !/^target_.*chars$/.test(k)));
  T.eq([...metricKeys].filter((k) => !fnKeys.has(k)), [], "every key of the page's length metrics (except the character-target ones) exists in the function");
  const ch = X.VKEY_INV.item_min_chars;
  T.ok(ch && ch.metric === "ichars" && ch.bound === "min", "item_min_chars is the per-item character range of a list on the page");
}

process.exitCode = T.done() ? 1 : 0;
