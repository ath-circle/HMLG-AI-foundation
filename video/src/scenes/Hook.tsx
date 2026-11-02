import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useVideoConfig } from "remotion";
import { C, FONT } from "../theme";
import { Backdrop, Furniture, Kind, clamp, rnd, useFrame } from "../ui";

// A field of products, each with its own listing still to be written.
// It starts with one and multiplies until it fills the floor.
const COLS = 16;
const ROWS = 9;
const CELL = 150;
const KINDS: Kind[] = ["sofa", "bed", "table", "chair"];

const Item: React.FC<{ i: number }> = ({ i }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  // Exponential-ish reveal: the first few trickle in, then the rest flood in.
  const at = i === 0 ? 6 : 12 + 112 * Math.pow(rnd(i, 9), 1.7);
  const p = spring({ frame: frame - at, fps, config: { damping: 13 } });
  if (frame < at) return null;
  const col = i % COLS;
  const row = Math.floor(i / COLS);
  const hue = 12 + Math.floor(rnd(i, 1) * 5) * 7;
  const kind = KINDS[Math.floor(rnd(i, 2) * 4)];
  const lines = [0.9, 0.65, 0.8];
  // The three lines of copy are "waiting": they pulse, then settle as dim bars.
  const wait = 0.45 + 0.35 * Math.sin(frame / 9 + i);
  return (
    <div
      style={{
        position: "absolute",
        left: col * CELL,
        top: row * CELL,
        width: CELL,
        height: CELL,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 8,
        opacity: p,
        transform: `translateY(${(1 - p) * -60}px) scale(${0.5 + p * 0.5})`,
      }}
    >
      <div style={{ filter: "drop-shadow(0 10px 8px rgba(0,0,0,0.5))" }}>
        <Furniture kind={kind} color={`hsl(${hue} 38% 52%)`} width={96} />
      </div>
      {lines.map((w, l) => (
        <div
          key={l}
          style={{
            width: 96 * w * (0.85 + 0.15 * rnd(i, 20 + l)),
            height: 7,
            borderRadius: 4,
            background: l === 0 ? C.accent : "#b9a58f",
            opacity: l === 0 ? wait : wait * 0.55,
          }}
        />
      ))}
    </div>
  );
};

const head: React.CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  textAlign: "center",
  fontFamily: FONT.display,
  fontWeight: 760,
  color: "#fff",
  letterSpacing: "-0.03em",
  lineHeight: 1.06,
  textShadow: "0 8px 40px rgba(0,0,0,0.85)",
};

export const Hook: React.FC = () => {
  const frame = useFrame();
  const a = interpolate(frame, [12, 34, 138, 156], [0, 1, 1, 0], clamp);
  const b = interpolate(frame, [168, 192], [0, 1], clamp);
  const field = interpolate(frame, [130, 166], [1, 0], clamp);
  // Camera glides forward over the field.
  const glide = interpolate(frame, [0, 160], [0, 260], { ...clamp, easing: Easing.inOut(Easing.quad) });
  return (
    <AbsoluteFill>
      <Backdrop glowY={50} />
      <AbsoluteFill style={{ perspective: 1100, perspectiveOrigin: "50% 28%", opacity: field }}>
        <div
          style={{
            position: "absolute",
            left: (1920 - COLS * CELL) / 2,
            top: 150,
            width: COLS * CELL,
            height: ROWS * CELL,
            transformOrigin: "50% 0%",
            transform: `rotateX(48deg) translateY(${glide}px)`,
          }}
        >
          {Array.from({ length: COLS * ROWS }, (_, i) => (
            <Item key={i} i={i} />
          ))}
        </div>
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: "radial-gradient(900px 360px at 50% 52%, rgba(14,8,4,0.82), rgba(14,8,4,0) 75%)",
          opacity: a,
        }}
      />
      <div style={{ ...head, top: 410, opacity: a, transform: `translateY(${(1 - a) * 28}px)` }}>
        <div style={{ fontSize: 88 }}>Every model needs its own listing.</div>
        <div style={{ fontFamily: FONT.display, fontWeight: 650, fontSize: 46, color: "#f0a266", marginTop: 18 }}>
          For every marketplace. Every time.
        </div>
      </div>
      <div style={{ ...head, top: 400, opacity: b, transform: `translateY(${(1 - b) * 28}px)` }}>
        <div style={{ fontSize: 100 }}>
          What if one click
          <br />
          did the rest?
        </div>
      </div>
    </AbsoluteFill>
  );
};
