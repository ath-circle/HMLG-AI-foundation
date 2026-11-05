import React from "react";
import { AbsoluteFill, interpolate, spring, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { BATCH, PILLS } from "../models";
import { C, FONT } from "../theme";
import { Backdrop, Furniture, Kind, World, clamp, ramp, slab, useFrame } from "../ui";

const XS = [250, 605, 960, 1315, 1670];
const STAGE_W = 300;
const STAGE_TOP = 190;
const STAGE_H = 320;
const TRACK_Y = 670;
const SPEED = 9.5;
const DROP_X = XS[0] + 110; // where a model with too little data leaves the track
const TOKENS = BATCH.map((b, k) => ({ ...b, t: 40 + k * 24 }));
const PHOTO_KINDS: Kind[] = ["sofa", "chair", "table"];

// Which stage the caption is talking about, by scene frame.
const FOCUS: [number, number, number[]][] = [
  [104, 250, [0]],
  [254, 330, [1]],
  [334, 420, [2]],
  [424, 536, [3, 4]],
];

const tokenX = (t: number, frame: number) => 80 + (frame - t) * SPEED;
// 0 while a lacking model is still on the track, 1 once it has fallen off.
const fallP = (t: number, frame: number) => ramp(tokenX(t, frame), DROP_X, DROP_X + 250, (x) => x);

const StageIcon: React.FC<{ k: number; frame: number }> = ({ k, frame }) => {
  if (k === 0) {
    return (
      <svg width="130" height="120" viewBox="0 0 130 120">
        {[0, 1, 2].map((b) => (
          <g key={b} transform={`translate(0 ${b * 30})`}>
            <path d="M15 20 v22 a50 14 0 0 0 100 0 v-22" fill={b === 0 ? C.accent : "#b8662c"} />
            <ellipse cx="65" cy="20" rx="50" ry="14" fill={b === 0 ? "#ffcfa6" : C.accent} />
          </g>
        ))}
      </svg>
    );
  }
  if (k === 1) {
    return (
      <div style={{ position: "relative", width: 150, height: 120 }}>
        {[0, 1, 2].map((p) => (
          <div
            key={p}
            style={{
              position: "absolute",
              left: 18 + p * 26,
              top: 10 + (2 - p) * 8,
              width: 90,
              height: 78,
              borderRadius: 8,
              border: `5px solid ${C.panel}`,
              background: `linear-gradient(160deg, hsl(${20 + p * 12} 50% 88%), hsl(${20 + p * 12} 38% 74%))`,
              transform: `rotate(${(p - 1) * 9}deg)`,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              boxShadow: "4px 4px 0 rgba(0,0,0,0.35)",
            }}
          >
            <Furniture kind={PHOTO_KINDS[p]} color={`hsl(${20 + p * 12} 34% 36%)`} width={60} />
          </div>
        ))}
      </div>
    );
  }
  if (k === 2) {
    // Highlight the taxonomy of the model currently passing this stage.
    let active = -1;
    let best = 90;
    for (const tk of TOKENS) {
      if (tk.lack) continue;
      const d = Math.abs(tokenX(tk.t, frame) - XS[2]);
      if (d < best) {
        best = d;
        active = tk.cat;
      }
    }
    return (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 9, width: 250 }}>
        {PILLS.map((label, i) => (
          <div
            key={label}
            style={{
              fontFamily: FONT.sans,
              fontWeight: 700,
              fontSize: 19,
              textAlign: "center",
              padding: "7px 0",
              borderRadius: 12,
              color: i === active ? "#fff" : C.textMuted,
              background: i === active ? C.accentDeep : "rgba(255,255,255,0.06)",
              boxShadow: i === active ? "0 0 24px rgba(224,143,80,0.7)" : "none",
              transform: `scale(${i === active ? 1.08 : 1})`,
            }}
          >
            {label}
          </div>
        ))}
      </div>
    );
  }
  if (k === 3) {
    return (
      <div style={{ position: "relative", width: 130, height: 120 }}>
        <div
          style={{
            position: "absolute",
            left: 25,
            top: 20,
            width: 80,
            height: 80,
            borderRadius: 40,
            background: `radial-gradient(circle at 35% 30%, #ffe3c7, ${C.accent} 45%, #7a3f17)`,
            boxShadow: `0 0 ${40 + Math.sin(frame / 5) * 14}px rgba(224,143,80,0.8)`,
          }}
        />
        <svg width="130" height="120" viewBox="0 0 130 120" style={{ position: "absolute", inset: 0, transform: `rotate(${frame * 3}deg)` }}>
          <circle cx="65" cy="60" r="56" stroke={C.accent} strokeWidth="3" strokeDasharray="10 12" fill="none" />
        </svg>
      </div>
    );
  }
  let rows = 0;
  for (const tk of TOKENS) if (!tk.lack && tokenX(tk.t, frame) >= XS[4]) rows++;
  // The 12 models on the track stand for a batch of 150: 6 filtered out, 144 rows land in the Excel.
  const rowsShown = rows >= 10 ? 144 : Math.round(rows * 14.4);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
      <svg width="130" height="96" viewBox="0 0 130 96">
        <rect x="5" y="5" width="120" height="86" rx="8" fill="#fff" />
        <rect x="5" y="5" width="120" height="20" rx="8" fill="#1d6b45" />
        <rect x="5" y="17" width="120" height="8" fill="#1d6b45" />
        {[0, 1, 2, 3].map((r) =>
          [0, 1, 2].map((c) => (
            <rect
              key={`${r}${c}`}
              x={12 + c * 38}
              y={32 + r * 14}
              width="32"
              height="8"
              rx="2"
              fill={r < rows ? (c === 2 ? C.accent : "#9fb9a6") : "#e8e2da"}
            />
          )),
        )}
      </svg>
      <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 24, color: C.ok }}>{rowsShown} rows</div>
    </div>
  );
};

const STAGES = [
  { title: "Product data", sub: "Specs + collection name" },
  { title: "Photos", sub: "Pulled from the cloud" },
  { title: "Taxonomy prompt", sub: "One for each category" },
  { title: "AI", sub: "Writes the copy" },
  { title: "Excel", sub: "Filled in and ready" },
];

const Stage: React.FC<{ k: number }> = ({ k }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - (12 + k * 26), fps, config: { damping: 14 } });
  let prox = 0;
  for (const tk of TOKENS) {
    if (tk.lack && k > 0) continue;
    prox = Math.max(prox, 1 - Math.abs(tokenX(tk.t, frame) - XS[k]) / 80);
  }
  const focus = FOCUS.some(([a, b, ks]) => frame >= a && frame <= b && ks.includes(k)) ? 1 : 0;
  const glow = Math.max(prox * 0.7, focus);
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: XS[k] - 2,
          top: STAGE_TOP + STAGE_H,
          width: 4,
          height: TRACK_Y - STAGE_TOP - STAGE_H,
          background: `rgba(224,143,80,${0.2 + glow * 0.6})`,
          opacity: enter,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: XS[k] - STAGE_W / 2,
          top: STAGE_TOP,
          width: STAGE_W,
          height: STAGE_H,
          borderRadius: 26,
          background: `linear-gradient(170deg, #2a1c12, ${C.bgSoft})`,
          border: `2px solid rgba(224,143,80,${0.25 + glow * 0.75})`,
          boxShadow: `${slab(14, "#0a0603")}, 0 0 ${70 * glow}px rgba(224,143,80,${0.45 * glow})`,
          opacity: enter,
          transform: `translate3d(0, ${(1 - enter) * 160}px, ${glow * 40}px)`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          padding: "22px 18px",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, alignSelf: "flex-start" }}>
          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              background: C.accentDeep,
              color: "#fff",
              fontFamily: FONT.sans,
              fontWeight: 700,
              fontSize: 20,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {k + 1}
          </div>
          <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 25, color: C.text, whiteSpace: "nowrap" }}>{STAGES[k].title}</div>
        </div>
        <div style={{ flex: 1, display: "flex", alignItems: "center" }}>
          <StageIcon k={k} frame={frame} />
        </div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 21, color: C.textMuted }}>{STAGES[k].sub}</div>
      </div>
    </>
  );
};

const Track: React.FC = () => {
  const frame = useFrame();
  const draw = interpolate(frame, [10, 140], [0, 1], clamp);
  return (
    <div
      style={{
        position: "absolute",
        left: 80,
        top: TRACK_Y - 5,
        width: 1760 * draw,
        height: 10,
        borderRadius: 5,
        backgroundImage: `repeating-linear-gradient(90deg, ${C.accent} 0 28px, ${C.accentDeep} 28px 44px)`,
        backgroundPosition: `${frame * SPEED}px 0`,
        boxShadow: "0 0 24px rgba(224,143,80,0.6)",
      }}
    />
  );
};

const RED = "#d9695a";

const Token: React.FC<{ t: number; model: string; cat: number; lack?: boolean }> = ({ t, model, cat, lack }) => {
  const frame = useFrame();
  const rawX = tokenX(t, frame);
  if (frame < t) return null;
  const fp = lack ? fallP(t, frame) : 0;
  if (rawX > XS[4] + 40 || fp >= 1) return null;
  // A model with too little data stops at the gate, turns red and drops off the track.
  const x = lack ? Math.min(rawX, DROP_X) : rawX;
  const o = interpolate(rawX, [80, 120, XS[4] - 30, XS[4] + 40], [0, 1, 1, 0], clamp) * (1 - ramp(fp, 0.55, 1, (v) => v));
  const flagged = lack && rawX >= XS[0] + 40;
  const tagged = !lack && rawX >= XS[2];
  return (
    <div
      style={{
        position: "absolute",
        left: x - 80,
        top: TRACK_Y - 30,
        opacity: o,
        transform: `translate3d(0, ${fp * fp * 280}px, 30px) rotate(${fp * 26}deg)`,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 14px",
        borderRadius: 14,
        background: flagged ? "#fbe3de" : C.panel,
        border: flagged ? `2px solid ${RED}` : "2px solid transparent",
        boxShadow: "4px 4px 0 #a88a6c, 0 10px 20px rgba(0,0,0,0.5)",
        whiteSpace: "nowrap",
      }}
    >
      <span style={{ fontFamily: FONT.mono, fontWeight: 500, fontSize: 22, color: C.ink }}>{model}</span>
      {flagged ? (
        <span style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 18, color: "#fff", background: RED, borderRadius: 10, padding: "2px 10px" }}>
          Lack of info
        </span>
      ) : null}
      {tagged ? (
        <span style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 18, color: "#fff", background: C.accentDeep, borderRadius: 10, padding: "2px 10px" }}>
          {PILLS[cat]}
        </span>
      ) : null}
    </div>
  );
};

// Where the filtered-out models land.
const Bin: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const first = Math.min(...TOKENS.filter((t) => t.lack).map((t) => t.t)) + (DROP_X - 80) / SPEED;
  const p = spring({ frame: frame - (first - 10), fps, config: { damping: 14 } });
  if (frame < first - 10) return null;
  const n = TOKENS.filter((t) => t.lack && fallP(t.t, frame) >= 0.7).length;
  return (
    <div
      style={{
        position: "absolute",
        left: DROP_X - 150,
        top: TRACK_Y + 95,
        width: 330,
        height: 92,
        borderRadius: 20,
        background: "rgba(217,105,90,0.14)",
        border: `2px dashed ${RED}`,
        boxShadow: "0 0 40px rgba(217,105,90,0.25)",
        opacity: p,
        transform: `translate3d(0, ${(1 - p) * 40}px, 20px)`,
        display: "flex",
        alignItems: "center",
        gap: 16,
        padding: "0 24px",
      }}
    >
      <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 52, color: RED, minWidth: 34 }}>{n * 3}</div>
      <div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 28, color: C.text }}>Filtered out</div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 21, color: C.textMuted }}>Lack of info</div>
      </div>
    </div>
  );
};

export const Pipeline: React.FC = () => {
  const frame = useFrame();
  const ry = interpolate(frame, [0, 540], [-7, 5], clamp);
  return (
    <AbsoluteFill>
      <Backdrop glowY={40} />
      <World rx={20} ry={ry}>
        <Track />
        {STAGES.map((_, k) => (
          <Stage key={k} k={k} />
        ))}
        <Bin />
        {TOKENS.map((tk) => (
          <Token key={tk.t} {...tk} />
        ))}
      </World>
      <Caption text="Behind the scenes, it does the rest." from={8} to={100} />
      <Caption text="Reads each model's data and collection name. Too little info? Filtered out." from={104} to={250} />
      <Caption text="Adds the product photos." from={254} to={330} />
      <Caption text="Picks the prompt for each product's taxonomy." from={334} to={420} />
      <Caption text="Sends it to the AI, and fills in the Excel." from={424} to={534} />
    </AbsoluteFill>
  );
};
