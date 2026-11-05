import React from "react";
import { AbsoluteFill, interpolate, spring, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { C, FONT } from "../theme";
import { Backdrop, StepBadge, World, clamp, lerp, ramp, slab, useFrame } from "../ui";

// Real model numbers and taxonomies from the catalog export; the attribute chips only
// illustrate that each taxonomy asks for different attributes.
const ROWS = [
  { model: "8360TPE-3", tax: "Sofa", attrs: ["Double Reclining", "Cup Holders", "Seats 3"] },
  { model: "8489BLK-1PB", tax: "Recliner", attrs: ["Push Back", "Seats 1", "Black"] },
  { model: "5808-68", tax: "Dining Table", attrs: ["Rectangular", "Seats 6", "Wood Top"] },
  { model: "1553-4", tax: "Nightstand", attrs: ["2 Drawers", "Felt-lined", "Wood"] },
  { model: "1534NPK-1EK", tax: "King Bed", attrs: ["Eastern King", "Headboard", "Slats Included"] },
  { model: "8548GY-A2", tax: "Sectional", attrs: ["Two-arm", "Shelves", "USB Charging"] },
];
const COLS = [
  { label: "Model", w: 220 },
  { label: "Taxonomy", w: 190 },
  { label: "Title", w: 260 },
  { label: "Description", w: 330 },
  { label: "Taxonomy attributes", w: 520 },
];
const ROW_H = 78;

// Grey bars stand in for written copy.
const TextBars: React.FC<{ p: number; lines: number; w: number }> = ({ p, lines, w }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
    {Array.from({ length: lines }, (_, l) => {
      const lp = Math.max(0, Math.min(1, p * lines - l));
      const full = l === lines - 1 ? 0.6 : 0.95;
      return <div key={l} style={{ height: 9, width: w * full * lp, borderRadius: 5, background: "#cdbfae" }} />;
    })}
  </div>
);

const Row: React.FC<{ r: number }> = ({ r }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const row = ROWS[r];
  const s = 26 + r * 22;
  const show = spring({ frame: frame - s, fps, config: { damping: 15 } });
  const titleP = ramp(frame, s + 6, s + 26);
  const descP = ramp(frame, s + 12, s + 40);
  const writing = frame >= s && frame < s + 48;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        height: ROW_H,
        borderBottom: `1px solid ${C.panelLine}`,
        background: writing ? "rgba(224,143,80,0.08)" : r % 2 ? "#fbf5ee" : "#fff",
        opacity: show,
      }}
    >
      <div style={{ width: COLS[0].w, paddingLeft: 22, fontFamily: FONT.mono, fontWeight: 500, fontSize: 24, color: C.ink }}>
        {row.model}
      </div>
      <div style={{ width: COLS[1].w, paddingLeft: 12, fontFamily: FONT.sans, fontWeight: 700, fontSize: 24, color: C.accentDeep }}>
        {row.tax}
      </div>
      <div style={{ width: COLS[2].w, paddingLeft: 12 }}>
        <TextBars p={titleP} lines={1} w={COLS[2].w - 40} />
      </div>
      <div style={{ width: COLS[3].w, paddingLeft: 12 }}>
        <TextBars p={descP} lines={3} w={COLS[3].w - 40} />
      </div>
      <div style={{ width: COLS[4].w, paddingLeft: 12, display: "flex", gap: 8, flexWrap: "nowrap" }}>
        {row.attrs.map((a, j) => {
          const tp = spring({ frame: frame - (s + 24 + j * 6), fps, config: { damping: 12 } });
          return (
            <div
              key={a}
              style={{
                fontFamily: FONT.sans,
                fontWeight: 700,
                fontSize: 19,
                whiteSpace: "nowrap",
                padding: "5px 11px",
                borderRadius: 10,
                color: "#7a3f17",
                background: C.accentSoft,
                border: `1.5px solid ${C.accent}`,
                transform: `scale(${tp})`,
                opacity: Math.min(1, tp),
              }}
            >
              {a}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const Sheet: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 16 } });
  const push = ramp(frame, 170, 250);
  const colGlow = interpolate(frame, [170, 200], [0, 1], clamp);
  const width = COLS.reduce((s, c) => s + c.w, 0);
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - width / 2,
        top: 120,
        width,
        borderRadius: 22,
        overflow: "visible",
        background: "#fff",
        boxShadow: slab(16, "#a88a6c"),
        opacity: enter,
        transformOrigin: "85% 50%",
        transform: `translate3d(${lerp(0, -260, push)}px, ${(1 - enter) * 140 + lerp(0, 30, push)}px, ${lerp(0, 220, push)}px) rotateY(${lerp(-14, -4, push)}deg)`,
      }}
    >
      <div
        style={{
          height: 64,
          borderRadius: "22px 22px 0 0",
          background: "#1d6b45",
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "0 22px",
        }}
      >
        <div
          style={{
            width: 40,
            height: 40,
            borderRadius: 8,
            background: "#fff",
            color: "#1d6b45",
            fontFamily: FONT.sans,
            fontWeight: 700,
            fontSize: 26,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          X
        </div>
        <div style={{ fontFamily: FONT.mono, fontWeight: 500, fontSize: 26, color: "#fff" }}>listing_output.xlsx · 144 rows</div>
      </div>
      <div style={{ display: "flex", height: 54, alignItems: "center", background: "#f1e6d9", borderBottom: `2px solid ${C.panelLine}` }}>
        {COLS.map((c, i) => (
          <div
            key={c.label}
            style={{
              width: c.w,
              height: "100%",
              display: "flex",
              alignItems: "center",
              paddingLeft: i === 0 ? 22 : 12,
              fontFamily: FONT.sans,
              fontWeight: 700,
              fontSize: 22,
              color: i === 4 ? "#fff" : C.muted,
              background: i === 4 ? `rgba(197,117,53,${0.35 + colGlow * 0.65})` : "transparent",
            }}
          >
            {c.label}
          </div>
        ))}
      </div>
      {ROWS.map((_, r) => (
        <Row key={r} r={r} />
      ))}
      <div
        style={{
          position: "absolute",
          right: 0,
          top: 64,
          width: COLS[4].w,
          bottom: 0,
          border: `4px solid ${C.accent}`,
          borderRadius: "0 0 22px 0",
          opacity: colGlow,
          boxShadow: `0 0 50px rgba(224,143,80,${colGlow * 0.6})`,
          pointerEvents: "none",
        }}
      />
    </div>
  );
};

export const ExcelOut: React.FC = () => (
  <AbsoluteFill>
    <Backdrop />
    <World rx={10}>
      <Sheet />
    </World>
    <StepBadge n={3} text="Export Excel" to={296} />
    <Caption text="Out comes a finished Excel file." from={10} to={162} />
    <Caption text="Every taxonomy gets the attributes it requires." from={168} to={296} />
  </AbsoluteFill>
);
