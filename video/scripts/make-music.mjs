// Synthesizes a simple, royalty-free music bed into public/music.wav.
// Placeholder: swap public/music.wav for a licensed track whenever one is picked.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SR = 44100;
const DUR = 88;
const BPM = 96;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const N = Math.floor(SR * DUR);
const L = new Float32Array(N);
const R = new Float32Array(N);

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
// Am7 - Fmaj7 - Cmaj7 - G6, two bars each.
const CHORDS = [
  [57, 60, 64, 67],
  [53, 57, 60, 64],
  [48, 55, 59, 64],
  [55, 59, 62, 64],
];
const ROOTS = [45, 41, 48, 43];
const chordAt = (t) => Math.floor(t / (BAR * 2)) % 4;

// Sections (seconds).
const DRUMS = [5, 75];
const HATS = [10, 75];
const ARP = [22.5, 85];
const FINAL = 82.5;

let seed = 1;
const noise = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2147483648 - 1;
};

const add = (i, l, r) => {
  if (i >= 0 && i < N) {
    L[i] += l;
    R[i] += r;
  }
};

// Kick envelope, reused for sidechain ducking.
const duck = new Float32Array(N).fill(1);

// Pad: soft detuned saw-ish voices, crossfaded between chords.
for (let c = 0; c * BAR * 2 < DUR; c++) {
  const t0 = c * BAR * 2;
  const last = t0 >= FINAL;
  const len = last ? DUR - t0 : BAR * 2 + 0.6;
  const notes = CHORDS[c % 4];
  for (const m of notes) {
    for (const [det, pan] of [
      [0.997, 0.75],
      [1.003, 0.25],
    ]) {
      const f = hz(m) * det;
      const s0 = Math.floor(t0 * SR);
      const s1 = Math.min(N, Math.floor((t0 + len) * SR));
      for (let i = s0; i < s1; i++) {
        const t = (i - s0) / SR;
        const env = Math.min(1, t / 0.8) * Math.min(1, (len - t) / 0.6);
        let v = 0;
        for (let h = 1; h <= 5; h++) v += Math.sin(2 * Math.PI * f * h * t) / Math.pow(h, 1.6);
        v *= env * 0.035;
        add(i, v * (1 - pan) * 2, v * pan * 2);
      }
    }
  }
}

// Kick on every beat.
for (let b = 0; b * BEAT < DUR; b++) {
  const t0 = b * BEAT;
  if (t0 < DRUMS[0] || t0 >= DRUMS[1]) continue;
  const s0 = Math.floor(t0 * SR);
  for (let i = 0; i < SR * 0.4; i++) {
    const t = i / SR;
    const ph = 2 * Math.PI * (45 * t + (80 / 30) * (1 - Math.exp(-30 * t)));
    const v = Math.sin(ph) * Math.exp(-t * 8) * 0.5;
    add(s0 + i, v, v);
    if (s0 + i < N) duck[s0 + i] = Math.min(duck[s0 + i], 1 - 0.45 * Math.exp(-t * 7));
  }
}

// Bass: eighth-note pulse on the chord root.
for (let e = 0; e * BEAT / 2 < DUR; e++) {
  const t0 = (e * BEAT) / 2;
  if (t0 < DRUMS[0] || t0 >= FINAL) continue;
  const f = hz(ROOTS[chordAt(t0)]);
  const s0 = Math.floor(t0 * SR);
  for (let i = 0; i < SR * 0.3; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.005) * Math.exp(-t * 7);
    const v = (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)) * env * 0.16;
    add(s0 + i, v, v);
  }
}

// Hats on the off-beats.
for (let e = 0; e * BEAT / 2 < DUR; e++) {
  if (e % 2 === 0) continue;
  const t0 = (e * BEAT) / 2;
  if (t0 < HATS[0] || t0 >= HATS[1]) continue;
  const s0 = Math.floor(t0 * SR);
  let prev = 0;
  for (let i = 0; i < SR * 0.08; i++) {
    const t = i / SR;
    const n = noise();
    const v = (n - prev) * Math.exp(-t * 55) * 0.05;
    prev = n;
    add(s0 + i, v * 0.8, v * 1.2);
  }
}

// Arp: sixteenth-note plucks over the chord, with a ping-pong echo.
const arpL = new Float32Array(N);
const arpR = new Float32Array(N);
const PATTERN = [0, 1, 2, 3, 2, 1, 3, 2];
for (let s = 0; s * BEAT / 4 < DUR; s++) {
  const t0 = (s * BEAT) / 4;
  if (t0 < ARP[0] || t0 >= ARP[1]) continue;
  const m = CHORDS[chordAt(t0)][PATTERN[s % 8]] + 12;
  const f = hz(m);
  const s0 = Math.floor(t0 * SR);
  for (let i = 0; i < SR * 0.25; i++) {
    const t = i / SR;
    const env = Math.min(1, t / 0.003) * Math.exp(-t * 16);
    const v = (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t)) * env * 0.06;
    if (s0 + i < N) {
      arpL[s0 + i] += v;
      arpR[s0 + i] += v;
    }
  }
}
const D = Math.floor(((BEAT * 3) / 4) * SR);
for (let i = 0; i < N; i++) {
  const eL = i >= D ? arpR[i - D] * 0.4 : 0;
  const eR = i >= D ? arpL[i - D] * 0.4 : 0;
  arpL[i] += eL;
  arpR[i] += eR;
}

// Mix: duck pad and arp under the kick, soft-clip, normalise, fade.
let peak = 0;
for (let i = 0; i < N; i++) {
  const d = duck[i];
  L[i] = Math.tanh((L[i] + arpL[i] * 0.5) * d * 1.2);
  R[i] = Math.tanh((R[i] + arpR[i] * 0.5) * d * 1.2);
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const gain = 0.85 / peak;
const pcm = Buffer.alloc(44 + N * 4);
pcm.write("RIFF", 0);
pcm.writeUInt32LE(36 + N * 4, 4);
pcm.write("WAVE", 8);
pcm.write("fmt ", 12);
pcm.writeUInt32LE(16, 16);
pcm.writeUInt16LE(1, 20);
pcm.writeUInt16LE(2, 22);
pcm.writeUInt32LE(SR, 24);
pcm.writeUInt32LE(SR * 4, 28);
pcm.writeUInt16LE(4, 32);
pcm.writeUInt16LE(16, 34);
pcm.write("data", 36);
pcm.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fade = Math.min(1, t / 1.5) * Math.min(1, (DUR - t) / 3);
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * gain * fade)) * 32767), 44 + i * 4);
  pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * gain * fade)) * 32767), 46 + i * 4);
}
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "music.wav");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, pcm);
console.log(`wrote ${out} (${(pcm.length / 1e6).toFixed(1)} MB)`);
