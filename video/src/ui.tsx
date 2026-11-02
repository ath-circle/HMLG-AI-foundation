import React, { createContext, useContext } from "react";
import { AbsoluteFill, Easing, interpolate, useCurrentFrame } from "remotion";
import { C, FONT } from "./theme";

// A scene is written in "scene frames"; <Speed k> plays it k times faster, so the
// scene lasts duration / k real frames. Scene code reads time through useFrame().
const SpeedCtx = createContext(1);
export const Speed: React.FC<{ k: number; children: React.ReactNode }> = ({ k, children }) => (
  <SpeedCtx.Provider value={k}>{children}</SpeedCtx.Provider>
);
export const useFrame = () => {
  const f = useCurrentFrame();
  return f * useContext(SpeedCtx);
};

export const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

export const ramp = (
  f: number,
  a: number,
  b: number,
  easing: (t: number) => number = Easing.inOut(Easing.cubic),
) => interpolate(f, [a, b], [0, 1], { ...clamp, easing });

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

// Deterministic pseudo-random so every render looks the same.
export const rnd = (i: number, k: number) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

// Stacked hard shadows read as the bevelled side of a thick slab.
export const slab = (depth: number, edge: string, soft = "rgba(0,0,0,0.5)") => {
  const layers: string[] = [];
  for (let i = 1; i <= depth; i++) layers.push(`${i}px ${i}px 0 ${edge}`);
  layers.push(`${depth + 24}px ${depth + 36}px 70px ${soft}`);
  return layers.join(", ");
};

// Dark stage with a warm glow and a perspective grid floor drifting towards the camera.
export const Backdrop: React.FC<{ glowY?: number }> = ({ glowY = 42 }) => {
  const frame = useCurrentFrame();
  const mask = "linear-gradient(to bottom, rgba(0,0,0,0.85), transparent 75%)";
  return (
    <AbsoluteFill style={{ background: C.bg, overflow: "hidden" }}>
      <div
        style={{
          position: "absolute",
          left: -1200,
          right: -1200,
          top: 600,
          height: 1600,
          transform: "perspective(800px) rotateX(74deg)",
          transformOrigin: "50% 0%",
          backgroundImage:
            "linear-gradient(rgba(224,143,80,0.14) 2px, transparent 2px), linear-gradient(90deg, rgba(224,143,80,0.14) 2px, transparent 2px)",
          backgroundSize: "120px 120px",
          backgroundPosition: `0 ${frame * 1.5}px`,
          maskImage: mask,
          WebkitMaskImage: mask,
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(1200px 700px at 50% ${glowY}%, rgba(224,143,80,0.17), transparent 70%)`,
        }}
      />
    </AbsoluteFill>
  );
};

// A 3D stage: children are absolutely positioned in 1920x1080 world coordinates.
export const World: React.FC<{ rx?: number; ry?: number; perspective?: number; children: React.ReactNode }> = ({
  rx = 0,
  ry = 0,
  perspective = 2200,
  children,
}) => (
  <AbsoluteFill style={{ perspective, perspectiveOrigin: "50% 45%" }}>
    <AbsoluteFill style={{ transformStyle: "preserve-3d", transform: `rotateX(${rx}deg) rotateY(${ry}deg)` }}>
      {children}
    </AbsoluteFill>
  </AbsoluteFill>
);

type Key = { f: number; x: number; y: number };

// Mouse pointer that glides between keyframes (screen coordinates) and ripples on click.
export const Cursor: React.FC<{ keys: Key[]; clickAt?: number }> = ({ keys, clickAt }) => {
  const frame = useFrame();
  const fs = keys.map((k) => k.f);
  const opt = { ...clamp, easing: Easing.inOut(Easing.cubic) };
  const x = interpolate(frame, fs, keys.map((k) => k.x), opt);
  const y = interpolate(frame, fs, keys.map((k) => k.y), opt);
  const last = fs[fs.length - 1];
  const vis = interpolate(frame, [fs[0], fs[0] + 8, last - 8, last], [0, 1, 1, 0], clamp);
  const press = clickAt === undefined ? 0 : interpolate(frame, [clickAt - 3, clickAt, clickAt + 6], [0, 1, 0], clamp);
  const ring = clickAt === undefined ? 0 : ramp(frame, clickAt, clickAt + 20, Easing.out(Easing.cubic));
  return (
    <>
      {clickAt !== undefined && frame >= clickAt && ring < 1 ? (
        <div
          style={{
            position: "absolute",
            left: x - 70,
            top: y - 70,
            width: 140,
            height: 140,
            borderRadius: 70,
            border: `5px solid ${C.accent}`,
            opacity: 1 - ring,
            transform: `scale(${0.25 + ring})`,
          }}
        />
      ) : null}
      <svg
        width={48}
        height={56}
        viewBox="0 0 44 52"
        style={{
          position: "absolute",
          left: x - 6,
          top: y - 4,
          opacity: vis,
          transform: `scale(${1 - press * 0.15})`,
          transformOrigin: "6px 4px",
          filter: "drop-shadow(0 8px 12px rgba(0,0,0,0.55))",
        }}
      >
        <path d="M6 4 L6 40 L15 31 L22 47 L29 44 L22 28 L35 28 Z" fill="#fff" stroke="#2b1d12" strokeWidth="2.5" strokeLinejoin="round" />
      </svg>
    </>
  );
};

// "STEP n · text" pill at the top-left of a scene; fades in at `from`, out at `to` (scene frames).
export const StepBadge: React.FC<{ n: number; text: string; from?: number; to: number }> = ({ n, text, from = 6, to }) => {
  const frame = useFrame();
  const o = interpolate(frame, [from, from + 16, to - 12, to], [0, 1, 1, 0], clamp);
  if (o <= 0) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 110,
        top: 50,
        display: "flex",
        alignItems: "center",
        gap: 18,
        padding: "12px 34px 12px 14px",
        borderRadius: 60,
        background: "rgba(40,28,20,0.82)",
        border: `1.5px solid ${C.accent}88`,
        boxShadow: "0 14px 40px rgba(0,0,0,0.45)",
        opacity: o,
        transform: `translateX(${(1 - o) * -40}px)`,
      }}
    >
      <div
        style={{
          width: 58,
          height: 58,
          borderRadius: 29,
          background: `linear-gradient(135deg, ${C.accent}, ${C.accentDeep})`,
          color: "#fff",
          fontFamily: FONT.display,
          fontWeight: 800,
          fontSize: 34,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {n}
      </div>
      <div>
        <div style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 20, letterSpacing: "0.22em", color: C.accent }}>STEP {n}</div>
        <div style={{ fontFamily: FONT.display, fontWeight: 760, fontSize: 40, color: "#fff", lineHeight: 1.1 }}>{text}</div>
      </div>
    </div>
  );
};

export type Kind = "sofa" | "bed" | "table" | "chair";

// Simple furniture silhouettes standing in for product photos.
export const Furniture: React.FC<{ kind: Kind; color: string; width: number }> = ({ kind, color, width }) => {
  const shade = "rgba(0,0,0,0.22)";
  const light = "rgba(255,255,255,0.35)";
  return (
    <svg width={width} height={width * 0.7} viewBox="0 0 100 70">
      {kind === "sofa" && (
        <>
          <rect x="12" y="10" width="76" height="30" rx="10" fill={color} />
          <rect x="2" y="28" width="20" height="30" rx="8" fill={color} />
          <rect x="2" y="28" width="20" height="30" rx="8" fill={shade} />
          <rect x="78" y="28" width="20" height="30" rx="8" fill={color} />
          <rect x="78" y="28" width="20" height="30" rx="8" fill={shade} />
          <rect x="18" y="36" width="64" height="20" rx="7" fill={color} />
          <rect x="18" y="36" width="64" height="5" rx="2.5" fill={light} />
          <rect x="12" y="58" width="5" height="9" fill={shade} />
          <rect x="83" y="58" width="5" height="9" fill={shade} />
        </>
      )}
      {kind === "bed" && (
        <>
          <rect x="4" y="6" width="22" height="58" rx="5" fill={color} />
          <rect x="4" y="6" width="22" height="58" rx="5" fill={shade} />
          <rect x="22" y="30" width="74" height="20" rx="5" fill={color} />
          <rect x="30" y="23" width="24" height="11" rx="5" fill={light} />
          <rect x="22" y="48" width="74" height="10" fill={color} />
          <rect x="22" y="48" width="74" height="10" fill={shade} />
          <rect x="26" y="58" width="5" height="9" fill={shade} />
          <rect x="88" y="58" width="5" height="9" fill={shade} />
        </>
      )}
      {kind === "table" && (
        <>
          <rect x="4" y="18" width="92" height="9" rx="3" fill={color} />
          <rect x="4" y="18" width="92" height="3" rx="1.5" fill={light} />
          <rect x="10" y="27" width="80" height="6" fill={color} />
          <rect x="10" y="27" width="80" height="6" fill={shade} />
          <rect x="14" y="33" width="7" height="33" fill={color} />
          <rect x="79" y="33" width="7" height="33" fill={color} />
        </>
      )}
      {kind === "chair" && (
        <>
          <rect x="26" y="4" width="48" height="36" rx="12" fill={color} />
          <rect x="18" y="38" width="64" height="14" rx="6" fill={color} />
          <rect x="18" y="38" width="64" height="4" rx="2" fill={light} />
          <rect x="18" y="46" width="64" height="6" rx="3" fill={shade} />
          <rect x="22" y="52" width="6" height="16" fill={color} />
          <rect x="72" y="52" width="6" height="16" fill={color} />
        </>
      )}
    </svg>
  );
};

// A product photo as a small framed print.
export const PhotoCard: React.FC<{ kind: Kind; hue: number; name: string; w: number; badge?: string; badgeP?: number }> = ({
  kind,
  hue,
  name,
  w,
  badge,
  badgeP = 0,
}) => (
  <div
    style={{
      width: w,
      padding: 8,
      borderRadius: 14,
      background: C.panel,
      boxShadow: slab(6, "#b89a7c", "rgba(0,0,0,0.45)"),
      border: `3px solid ${badgeP > 0.5 ? C.ok : "transparent"}`,
      position: "relative",
    }}
  >
    <div
      style={{
        height: (w - 16) * 0.8,
        borderRadius: 9,
        background: `linear-gradient(160deg, hsl(${hue} 50% 90%), hsl(${hue} 38% 77%))`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Furniture kind={kind} color={`hsl(${hue} 34% 36%)`} width={(w - 16) * 0.72} />
    </div>
    <div
      style={{
        fontFamily: FONT.mono,
        fontWeight: 500,
        fontSize: w * 0.105,
        color: C.ink,
        marginTop: 6,
        textAlign: "center",
      }}
    >
      {name}
    </div>
    {badge && badgeP > 0 ? (
      <div
        style={{
          position: "absolute",
          right: -12,
          top: -14,
          background: C.ok,
          color: "#fff",
          fontFamily: FONT.sans,
          fontWeight: 700,
          fontSize: 28,
          padding: "4px 14px",
          borderRadius: 20,
          transform: `scale(${badgeP})`,
          boxShadow: "0 6px 14px rgba(0,0,0,0.35)",
        }}
      >
        ✓ {badge}
      </div>
    ) : null}
  </div>
);
