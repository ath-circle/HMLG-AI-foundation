import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useVideoConfig } from "remotion";
import { C, FONT } from "../theme";
import { Backdrop, World, clamp, lerp, ramp, rnd, slab, useFrame } from "../ui";
import { MODEL_LIST } from "../models";

const TOOLS = [
  { name: "Photo Upload", sub: "to Cloud", icon: "cloud" },
  { name: "Wholesale", sub: "Generator", icon: "box" },
  { name: "Listing", sub: "Generator", icon: "tag" },
  { name: "Prompt", sub: "Assistant", icon: "blocks" },
] as const;
const TX = [330, 750, 1170, 1590];

export const ToolIcon: React.FC<{ icon: (typeof TOOLS)[number]["icon"] }> = ({ icon }) => (
  <svg width="84" height="70" viewBox="0 0 84 70">
    {icon === "cloud" && (
      <g fill={C.accent}>
        <circle cx="28" cy="40" r="18" />
        <circle cx="46" cy="30" r="22" />
        <circle cx="62" cy="42" r="15" />
        <rect x="14" y="40" width="58" height="20" rx="10" />
        <path d="M43 54 V34 M35 41 l8 -8 l8 8" stroke="#fff" strokeWidth="5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    )}
    {icon === "box" && (
      <g>
        <rect x="10" y="22" width="30" height="40" rx="5" fill={C.accent} />
        <rect x="44" y="22" width="30" height="40" rx="5" fill={C.accentDeep} />
        <rect x="26" y="6" width="32" height="20" rx="5" fill="#ffcfa6" />
      </g>
    )}
    {icon === "tag" && (
      <g>
        <path d="M10 14 h34 l30 30 l-22 22 l-30 -30 z" fill={C.accent} />
        <circle cx="26" cy="28" r="6" fill={C.bgSoft} />
      </g>
    )}
    {icon === "blocks" && (
      <g>
        <rect x="8" y="10" width="68" height="14" rx="5" fill={C.accent} />
        <rect x="8" y="30" width="44" height="14" rx="5" fill="#ffcfa6" />
        <rect x="8" y="50" width="56" height="14" rx="5" fill={C.accentDeep} />
      </g>
    )}
  </svg>
);

const Tile: React.FC<{ i: number }> = ({ i }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const t = TOOLS[i];
  const p = spring({ frame: frame - (30 + i * 10), fps, config: { damping: 14 } });
  const dim = ramp(frame, 150, 180);
  const gone = ramp(frame, 262, 290);
  const pulse = Math.max(0, Math.sin((frame - i * 12) / 9)) * (1 - dim);
  return (
    <div
      style={{
        position: "absolute",
        left: TX[i] - 170,
        top: 470,
        width: 340,
        height: 200,
        borderRadius: 26,
        background: `linear-gradient(170deg, #2a1c12, ${C.bgSoft})`,
        border: `2px solid rgba(224,143,80,${0.35 + pulse * 0.5})`,
        boxShadow: `${slab(14, "#0a0603")}, 0 0 ${pulse * 50}px rgba(224,143,80,0.4)`,
        opacity: p * lerp(1, 0.25, dim) * (1 - gone),
        transform: `translate3d(0, ${(1 - p) * 160 + dim * 80}px, ${-dim * 300}px)`,
        display: "flex",
        alignItems: "center",
        gap: 18,
        padding: "0 28px",
      }}
    >
      <ToolIcon icon={t.icon} />
      <div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 30, color: C.text, whiteSpace: "nowrap" }}>{t.name}</div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 26, color: C.textMuted }}>{t.sub}</div>
      </div>
    </div>
  );
};

const Links: React.FC = () => {
  const frame = useFrame();
  const dim = ramp(frame, 150, 180);
  return (
    <>
      {[0, 1, 2].map((k) => {
        const draw = ramp(frame, 60 + k * 12, 90 + k * 12);
        return (
          <div
            key={k}
            style={{
              position: "absolute",
              left: TX[k] + 170,
              top: 568,
              width: 80 * draw,
              height: 6,
              borderRadius: 3,
              backgroundImage: `repeating-linear-gradient(90deg, ${C.accent} 0 12px, transparent 12px 20px)`,
              backgroundPosition: `${frame * 2}px 0`,
              opacity: 1 - dim,
            }}
          />
        );
      })}
    </>
  );
};

// Model chips multiplying in the background: more and more work...
const ModelRain: React.FC = () => {
  const frame = useFrame();
  const gone = ramp(frame, 262, 290);
  return (
    <>
      {Array.from({ length: 150 }, (_, i) => {
        const t = 160 + 110 * Math.pow(i / 150, 0.6);
        if (frame < t) return null;
        const a = ramp(frame, t, t + 12);
        const x = 80 + rnd(i, 11) * 1760;
        const y = 400 + rnd(i, 12) * 470;
        const z = -900 + rnd(i, 13) * 700;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: x,
              top: y,
              opacity: a * 0.75 * (1 - gone),
              transform: `translateZ(${z}px) rotateY(${(rnd(i, 14) - 0.5) * 40}deg)`,
              fontFamily: FONT.mono,
              fontWeight: 500,
              fontSize: 30,
              color: C.text,
              background: C.bgSoft,
              border: `1.5px solid ${C.accent}55`,
              borderRadius: 12,
              padding: "8px 16px",
              whiteSpace: "nowrap",
              boxShadow: "5px 5px 0 #0a0603",
            }}
          >
            {MODEL_LIST[i % MODEL_LIST.length]}
          </div>
        );
      })}
    </>
  );
};

// ...while the user's side stays one button.
const OneClick: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - 175, fps, config: { damping: 13 } });
  const gone = ramp(frame, 262, 290);
  const tap = Math.max(0, Math.sin((frame - 175) / 6)) > 0.97 ? 1 : 0;
  if (frame < 175) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - 180,
        top: 560,
        width: 360,
        height: 96,
        borderRadius: 24,
        background: `linear-gradient(170deg, ${C.accent}, ${C.accentDeep})`,
        boxShadow: `${slab(tap ? 3 : 10, "#7a3f17")}, 0 0 60px rgba(224,143,80,0.45)`,
        opacity: p * (1 - gone),
        transform: `translate3d(${tap * 6}px, ${(1 - p) * 80 + tap * 6}px, 200px)`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: FONT.sans,
        fontWeight: 700,
        fontSize: 38,
        color: "#fff",
      }}
    >
      Generate
    </div>
  );
};

const rise = (p: number) => `translateY(${(1 - p) * 26}px)`;

// Final card: darkened living-room photo, left-aligned headline, orange sub line, URL pill.
const EndCard: React.FC = () => {
  const frame = useFrame();
  const bg = ramp(frame, 270, 320);
  const zoom = 1.03 + 0.07 * ramp(frame, 270, 486, (t) => t);
  const at = (a: number) => ramp(frame, a, a + 22, Easing.out(Easing.cubic));
  const mark = at(296);
  const h = at(304);
  const sub = at(324);
  const line = at(340);
  const pill = at(356);
  return (
    <AbsoluteFill style={{ opacity: bg }}>
      <Img
        src={staticFile("room-dark.jpg")}
        style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(${zoom})`, filter: "brightness(0.62)" }}
      />
      <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(14,8,4,0.78) 0%, rgba(14,8,4,0.35) 60%, rgba(14,8,4,0.1) 100%)" }} />
      <div style={{ position: "absolute", left: 140, top: 110, display: "flex", alignItems: "center", gap: 18, opacity: mark, transform: rise(mark) }}>
        <div
          style={{
            width: 62,
            height: 62,
            borderRadius: 18,
            background: "linear-gradient(135deg, #e0903f, #c06a24)",
            boxShadow: "0 8px 20px rgba(120,60,10,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: FONT.display,
            fontWeight: 800,
            fontSize: 28,
            color: "#fff",
          }}
        >
          AI
        </div>
        <div style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 38, color: "#fff" }}>HMLG AI Tools</div>
      </div>
      <div
        style={{
          position: "absolute",
          left: 140,
          top: 320,
          fontFamily: FONT.display,
          fontWeight: 760,
          fontSize: 118,
          lineHeight: 1.04,
          letterSpacing: "-0.03em",
          color: "#fff",
          opacity: h,
          transform: rise(h),
          textShadow: "0 8px 40px rgba(0,0,0,0.6)",
        }}
      >
        Photo to listing.
        <br />
        One click.
      </div>
      <div
        style={{
          position: "absolute",
          left: 140,
          top: 600,
          fontFamily: FONT.display,
          fontWeight: 700,
          fontSize: 50,
          color: "#f0a266",
          letterSpacing: "-0.01em",
          opacity: sub,
          transform: rise(sub),
        }}
      >
        More models. More marketplaces. Same effort.
      </div>
      <div
        style={{
          position: "absolute",
          left: 140,
          top: 688,
          fontFamily: FONT.display,
          fontWeight: 500,
          fontSize: 34,
          color: "#e8dccf",
          opacity: line,
          transform: rise(line),
        }}
      >
        Photo upload · Wholesale and Listing generators · Prompt assistant
      </div>
      <div
        style={{
          position: "absolute",
          left: 140,
          top: 800,
          padding: "22px 46px",
          borderRadius: 60,
          background: "linear-gradient(135deg, #e0903f, #c06a24)",
          boxShadow: "0 14px 34px rgba(120,60,10,0.5)",
          fontFamily: FONT.display,
          fontWeight: 760,
          fontSize: 42,
          color: "#fff",
          opacity: pill,
          transform: rise(pill),
        }}
      >
        ai.homelegance.work
      </div>
    </AbsoluteFill>
  );
};

export const Closing: React.FC = () => {
  const frame = useFrame();
  const h1 = interpolate(frame, [16, 36, 140, 156], [0, 1, 1, 0], clamp);
  const h2 = interpolate(frame, [160, 180, 258, 274], [0, 1, 1, 0], clamp);
  const fadeOut = ramp(frame, 456, 486);
  const head: React.CSSProperties = {
    position: "absolute",
    left: 0,
    right: 0,
    top: 150,
    textAlign: "center",
    fontFamily: FONT.display,
    fontWeight: 760,
    fontSize: 100,
    lineHeight: 1.06,
    color: "#fff",
    letterSpacing: "-0.03em",
    textShadow: "0 10px 40px rgba(0,0,0,0.7)",
  };
  return (
    <AbsoluteFill style={{ opacity: 1 - fadeOut }}>
      <Backdrop glowY={50} />
      <World rx={12} ry={interpolate(frame, [0, 360], [-5, 4], clamp)}>
        <ModelRain />
        <Links />
        {TOOLS.map((_, i) => (
          <Tile key={i} i={i} />
        ))}
        <OneClick />
      </World>
      <div style={{ ...head, opacity: h1, transform: `translateY(${(1 - h1) * 30}px)` }}>
        One click.
        <br />
        <span style={{ color: C.accent }}>Then walk away.</span>
      </div>
      <div style={{ ...head, opacity: h2, transform: `translateY(${(1 - h2) * 30}px)` }}>
        More models. More marketplaces.
        <br />
        <span style={{ color: C.accent }}>Same effort.</span>
      </div>
      <EndCard />
    </AbsoluteFill>
  );
};
