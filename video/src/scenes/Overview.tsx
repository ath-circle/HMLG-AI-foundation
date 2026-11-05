import React from "react";
import { AbsoluteFill, spring, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { C, FONT } from "../theme";
import { Backdrop, World, ramp, slab, useFrame } from "../ui";
import { ToolIcon } from "./Closing";

type Box = { x: number; y: number; w: number; h: number };
const A: Box = { x: 120, y: 380, w: 360, h: 200 };
const G: Box = { x: 700, y: 360, w: 520, h: 240 };
const X: Box = { x: 1440, y: 380, w: 360, h: 200 };
const P: Box = { x: 780, y: 60, w: 360, h: 200 };
const D: Box = { x: 780, y: 700, w: 360, h: 150 };

const Node: React.FC<{ box: Box; at: number; children: React.ReactNode; tag?: string }> = ({ box, at, children, tag }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - at, fps, config: { damping: 14 } });
  if (frame < at) return null;
  const breathe = 0.5 + 0.5 * Math.sin(frame / 14 + box.x);
  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        borderRadius: 26,
        background: `linear-gradient(170deg, #2a1c12, ${C.bgSoft})`,
        border: `2px solid rgba(224,143,80,${0.4 + breathe * 0.25})`,
        boxShadow: `${slab(14, "#0a0603")}, 0 0 ${30 + breathe * 30}px rgba(224,143,80,0.22)`,
        opacity: p,
        transform: `translate3d(0, ${(1 - p) * 120}px, ${(1 - p) * -200 + 30}px)`,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        gap: 10,
        padding: "0 28px",
      }}
    >
      {children}
      {tag ? (
        <div
          style={{
            position: "absolute",
            top: -18,
            left: 24,
            fontFamily: FONT.sans,
            fontWeight: 700,
            fontSize: 20,
            color: "#fff",
            background: C.accentDeep,
            borderRadius: 12,
            padding: "3px 14px",
            boxShadow: "3px 3px 0 #7a3f17",
          }}
        >
          {tag}
        </div>
      ) : null}
    </div>
  );
};

const Title: React.FC<{ icon?: React.ReactNode; title: string; sub: string }> = ({ icon, title, sub }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
    {icon}
    <div>
      <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 31, color: C.text, lineHeight: 1.15 }}>{title}</div>
      <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 23, color: C.textMuted, lineHeight: 1.25 }}>{sub}</div>
    </div>
  </div>
);

const DbIcon = () => (
  <svg width="84" height="70" viewBox="0 0 130 120">
    {[0, 1, 2].map((b) => (
      <g key={b} transform={`translate(0 ${b * 30 - 6})`}>
        <path d="M15 20 v22 a50 14 0 0 0 100 0 v-22" fill={b === 0 ? C.accent : "#b8662c"} />
        <ellipse cx="65" cy="20" rx="50" ry="14" fill={b === 0 ? "#ffcfa6" : C.accent} />
      </g>
    ))}
  </svg>
);

const SheetIcon = () => (
  <svg width="84" height="70" viewBox="0 0 84 70">
    <rect x="8" y="4" width="68" height="62" rx="8" fill="#fff" />
    <rect x="8" y="4" width="68" height="16" rx="8" fill="#1d6b45" />
    <rect x="8" y="14" width="68" height="6" fill="#1d6b45" />
    {[0, 1, 2].map((r) =>
      [0, 1, 2].map((c) => (
        <rect key={`${r}${c}`} x={14 + c * 21} y={27 + r * 12} width="17" height="7" rx="2" fill={c === 2 ? C.accent : "#9fb9a6"} />
      )),
    )}
  </svg>
);

// A flowing connector. Direction is start -> end, with packets travelling along it.
const Link: React.FC<{ x1: number; y1: number; x2: number; y2: number; from: number; label: string; labelSide?: "above" | "right" }> = ({
  x1,
  y1,
  x2,
  y2,
  from,
  label,
  labelSide = "above",
}) => {
  const frame = useFrame();
  const draw = ramp(frame, from, from + 22);
  if (draw <= 0) return null;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const horizontal = Math.abs(dx) > Math.abs(dy);
  const len = Math.hypot(dx, dy);
  const w = horizontal ? Math.abs(dx) * draw : 6;
  const h = horizontal ? 6 : Math.abs(dy) * draw;
  const left = horizontal ? (dx >= 0 ? x1 : x1 - w) : x1 - 3;
  const top = horizontal ? y1 - 3 : dy >= 0 ? y1 : y1 - h;
  const dirX = Math.sign(dx);
  const dirY = Math.sign(dy);
  const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const packets = draw >= 1 ? [0, 1, 2] : [];
  return (
    <>
      <div
        style={{
          position: "absolute",
          left,
          top,
          width: w,
          height: h,
          borderRadius: 3,
          backgroundImage: `repeating-linear-gradient(${horizontal ? 90 : 180}deg, ${C.accent} 0 14px, transparent 14px 24px)`,
          opacity: 0.85,
        }}
      />
      {draw >= 0.98 ? (
        <svg
          width="30"
          height="30"
          viewBox="0 0 30 30"
          style={{ position: "absolute", left: x2 - 24, top: y2 - 15, transform: `rotate(${angle}deg)` }}
        >
          <path d="M6 4 L24 15 L6 26 Z" fill={C.accent} />
        </svg>
      ) : null}
      {packets.map((i) => {
        const q = ((frame - from) / 70 + i / 3) % 1;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x1 + dirX * len * q * (horizontal ? 1 : 0) - 9,
              top: y1 + dirY * len * q * (horizontal ? 0 : 1) - 9 + (horizontal ? 0 : 0),
              width: 18,
              height: 18,
              borderRadius: 9,
              background: "#ffe3c7",
              boxShadow: "0 0 18px 6px rgba(224,143,80,0.8)",
              opacity: Math.min(q * 6, (1 - q) * 6, 1),
              transform: "translateZ(20px)",
            }}
          />
        );
      })}
      <div
        style={{
          position: "absolute",
          left: labelSide === "above" ? Math.min(x1, x2) : x1 + 22,
          top: labelSide === "above" ? y1 - 46 : Math.min(y1, y2) + len / 2 - 16,
          width: labelSide === "above" ? Math.abs(dx) : undefined,
          textAlign: "center",
          fontFamily: FONT.mono,
          fontWeight: 500,
          fontSize: 22,
          color: C.accent,
          opacity: draw,
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </div>
    </>
  );
};

export const Overview: React.FC = () => {
  const frame = useFrame();
  const sway = -6 + 8 * ramp(frame, 0, 330, (t) => t);
  return (
    <AbsoluteFill>
      <Backdrop glowY={45} />
      <World rx={12} ry={sway}>
        <Node box={G} at={8} tag="Generate">
          <div style={{ display: "flex", gap: 12 }}>
            {["Wholesale Generator", "Listing Generator"].map((n, i) => (
              <div
                key={n}
                style={{
                  flex: 1,
                  textAlign: "center",
                  fontFamily: FONT.sans,
                  fontWeight: 700,
                  fontSize: 24,
                  color: "#fff",
                  background: i === 0 ? C.accentDeep : "#8a4a1c",
                  borderRadius: 14,
                  padding: "14px 6px",
                  boxShadow: "3px 3px 0 #4a260e",
                }}
              >
                {n}
              </div>
            ))}
          </div>
          <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 24, color: C.textMuted, textAlign: "center" }}>
            Paste models · click Generate
          </div>
        </Node>
        <Node box={A} at={22} tag="Photos">
          <Title icon={<ToolIcon icon="cloud" />} title="Photo Upload" sub="Drop a folder, straight to the cloud" />
        </Node>
        <Node box={P} at={70} tag="Set up once">
          <Title icon={<ToolIcon icon="blocks" />} title="Prompt Assistant" sub="One prompt per taxonomy" />
        </Node>
        <Node box={D} at={120}>
          <Title icon={<DbIcon />} title="Product database" sub="Dimensions, materials, collection names" />
        </Node>
        <Node box={X} at={200} tag="Output">
          <Title icon={<SheetIcon />} title="Excel" sub="Filled in, ready to import" />
        </Node>
        <Link x1={A.x + A.w} y1={480} x2={G.x} y2={480} from={44} label="photos" />
        <Link x1={960} y1={P.y + P.h} x2={960} y2={G.y} from={96} label="prompts" labelSide="right" />
        <Link x1={960} y1={D.y} x2={960} y2={G.y + G.h} from={146} label="data" labelSide="right" />
        <Link x1={G.x + G.w} y1={480} x2={X.x} y2={480} from={222} label="listings" />
      </World>
      <Caption text="Four tools. One chain." from={6} to={84} />
      <Caption text="Photos go to the cloud. Prompts are set once per taxonomy." from={88} to={190} />
      <Caption text="The generators combine data, photos and prompts." from={194} to={262} />
      <Caption text="Out comes a finished Excel." from={268} to={326} />
    </AbsoluteFill>
  );
};
