// A tiny dependency-free test helper (this repo deliberately has no test framework).
export function makeKit(title) {
  let fails = 0, passed = 0;
  const kit = {
    section(t) { console.log("\n== " + t); },
    ok(cond, msg) {
      if (cond) { passed++; console.log("  ok: " + msg); } else { fails++; console.log("  FAIL: " + msg); }
      return !!cond;
    },
    eq(actual, expected, msg) {
      const a = JSON.stringify(actual), b = JSON.stringify(expected);
      if (a === b) { passed++; console.log("  ok: " + msg); return true; }
      fails++; console.log("  FAIL: " + msg + "\n    expected " + b.slice(0, 300) + "\n    actual   " + a.slice(0, 300));
      return false;
    },
    async rejects(fn, re, msg) {
      try { await fn(); } catch (e) {
        const text = e instanceof Error ? e.message : String(e);
        return kit.ok(!re || re.test(text), msg + (re && !re.test(text) ? " (message was: " + text.slice(0, 160) + ")" : ""));
      }
      return kit.ok(false, msg + " (did not throw)");
    },
    done() {
      console.log("\n" + title + ": " + (fails ? fails + " FAILED, " : "") + passed + " passed");
      return fails;
    },
  };
  return kit;
}
