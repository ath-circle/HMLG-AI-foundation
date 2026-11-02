// Renders a handful of frames to out/stills/ for a quick visual check.
// Usage: node scripts/stills.mjs 60 300 900
import { bundle } from "@remotion/bundler";
import { renderStill, selectComposition } from "@remotion/renderer";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const frames = process.argv.slice(2).map(Number);
const serveUrl = await bundle({ entryPoint: join(root, "src", "index.ts") });
const composition = await selectComposition({ serveUrl, id: "Film" });
mkdirSync(join(root, "out", "stills"), { recursive: true });
for (const frame of frames) {
  const output = join(root, "out", "stills", `f${frame}.png`);
  await renderStill({ composition, serveUrl, output, frame });
  console.log(output);
}
