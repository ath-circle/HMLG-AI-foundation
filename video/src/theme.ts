import { loadFont as loadSans } from "@remotion/google-fonts/SourceSans3";
import { loadFont as loadSerif } from "@remotion/google-fonts/Fraunces";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";

// Same palette and type as the web tools, so the film looks like the product.
export const C = {
  bg: "#120b06",
  bgSoft: "#1c130c",
  panel: "#fffbf6",
  panelLine: "#e3d3c2",
  ink: "#2b1d12",
  muted: "#7a6553",
  text: "#f0e6da",
  textMuted: "#b3a08e",
  accent: "#e08f50",
  accentDeep: "#c57535",
  accentSoft: "#f6e1cf",
  ok: "#6fae78",
};

const sans = loadSans("normal", { weights: ["400", "600", "700"], subsets: ["latin"] });
const serif = loadSerif("normal", { weights: ["500", "600"], subsets: ["latin"] });
const mono = loadMono("normal", { weights: ["500"], subsets: ["latin"] });

export const FONT = {
  sans: sans.fontFamily,
  serif: serif.fontFamily,
  mono: mono.fontFamily,
  // Headline face of the opening and closing; the PO Order Tracker promo uses the same stack.
  display: '"Segoe UI Variable Display","Segoe UI","Helvetica Neue",Arial,sans-serif',
};

export const FPS = 30;
export const W = 1920;
export const H = 1080;
