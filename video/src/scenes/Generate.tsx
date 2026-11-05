import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { C, FONT } from "../theme";
import { Backdrop, Cursor, StepBadge, World, clamp, lerp, ramp, slab, useFrame } from "../ui";

import { MODEL_LIST } from "../models";

const PASTE_AT = 44;
const CLICK_AT = 140;
const MARKETS = ["Wayfair", "Amazon", "Home Depot", "Overstock", "Walmart"];

const Pill: React.FC<{ on?: boolean; children: React.ReactNode; big?: boolean }> = ({ on, children, big }) => (
  <div
    style={{
      fontFamily: FONT.sans,
      fontWeight: 600,
      fontSize: big ? 26 : 22,
      padding: big ? "10px 24px" : "8px 20px",
      borderRadius: 30,
      color: on ? "#fff" : C.muted,
      background: on ? C.accentDeep : "#f1e6d9",
      boxShadow: on ? "3px 3px 0 #8a4a1c" : "none",
    }}
  >
    {children}
  </div>
);

const Panel: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 16 } });
  const back = ramp(frame, 196, 256);
  const pressed = interpolate(frame, [CLICK_AT - 2, CLICK_AT + 2, CLICK_AT + 10], [0, 1, 0], clamp);
  const running = frame >= CLICK_AT + 4;
  const flash = interpolate(frame, [PASTE_AT, PASTE_AT + 4, PASTE_AT + 30], [0, 1, 0], clamp);
  const shown = Math.max(0, Math.min(30, Math.floor((frame - PASTE_AT) * 1.4)));
  return (
    <div
      style={{
        position: "absolute",
        left: 400,
        top: 100,
        width: 1120,
        height: 690,
        borderRadius: 28,
        background: C.panel,
        boxShadow: slab(16, "#a88a6c"),
        padding: "36px 44px",
        opacity: enter * lerp(1, 0.5, back),
        transform: `translate3d(${-back * 360}px, ${(1 - enter) * 120}px, ${-back * 700}px) rotateY(${lerp(16, 34, back)}deg) rotateX(6deg)`,
      }}
    >
      <div style={{ display: "flex", gap: 14 }}>
        <Pill big>Wholesale Generator</Pill>
        <Pill big on>
          Listing Generator
        </Pill>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 26 }}>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 22, color: C.muted, width: 150 }}>Marketplace</div>
        {MARKETS.map((m, i) => (
          <Pill key={m} on={i === 0}>
            {m}
          </Pill>
        ))}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 26 }}>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 22, color: C.muted }}>Model numbers</div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 26, color: C.accentDeep, opacity: shown ? 1 : 0 }}>
          {shown * 5} models
        </div>
      </div>
      <div
        style={{
          marginTop: 10,
          height: 300,
          borderRadius: 16,
          background: "#fff",
          border: `2px solid ${flash > 0 ? C.accent : C.panelLine}`,
          boxShadow: `inset 0 3px 8px rgba(0,0,0,0.06), 0 0 ${flash * 40}px rgba(224,143,80,${flash * 0.6})`,
          padding: "18px 24px",
          display: "grid",
          gridTemplateColumns: "repeat(5, 1fr)",
          gridAutoRows: 44,
          position: "relative",
          fontFamily: FONT.mono,
          fontWeight: 500,
          fontSize: 26,
          color: C.ink,
        }}
      >
        {MODEL_LIST.slice(0, shown).map((m) => (
          <div key={m}>{m}</div>
        ))}
        {shown >= 30 ? (
          <div style={{ position: "absolute", right: 8, bottom: -44, fontFamily: FONT.sans, fontWeight: 700, fontSize: 28, color: C.accentDeep }}>
            + 120 more
          </div>
        ) : null}
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 30 }}>
        <div
          style={{
            width: 340,
            height: 84,
            borderRadius: 20,
            background: `linear-gradient(170deg, ${C.accent}, ${C.accentDeep})`,
            boxShadow: slab(Math.round(lerp(9, 2, pressed)), "#7a3f17", "rgba(0,0,0,0.3)"),
            transform: `translate(${pressed * 7}px, ${pressed * 7}px)`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 14,
            fontFamily: FONT.sans,
            fontWeight: 700,
            fontSize: 34,
            color: "#fff",
          }}
        >
          {running ? (
            <>
              <svg width="34" height="34" viewBox="0 0 34 34" style={{ transform: `rotate(${frame * 12}deg)` }}>
                <circle cx="17" cy="17" r="13" stroke="rgba(255,255,255,0.35)" strokeWidth="4" fill="none" />
                <path d="M17 4a13 13 0 0 1 13 13" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" />
              </svg>
              Generating…
            </>
          ) : (
            "Generate"
          )}
        </div>
      </div>
    </div>
  );
};

// A floating keycap pair, so the paste reads at a glance.
const PasteKeys: React.FC = () => {
  const frame = useFrame();
  const o = interpolate(frame, [22, 30, 56, 66], [0, 1, 1, 0], clamp);
  const press = interpolate(frame, [PASTE_AT - 4, PASTE_AT, PASTE_AT + 6], [0, 1, 0], clamp);
  const key = (label: string, w: number) => (
    <div
      style={{
        width: w,
        height: 90,
        borderRadius: 16,
        background: C.bgSoft,
        border: `2px solid ${C.accent}88`,
        boxShadow: slab(Math.round(lerp(10, 3, press)), "#0a0603"),
        transform: `translate(${press * 7}px, ${press * 7}px)`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: FONT.sans,
        fontWeight: 700,
        fontSize: 36,
        color: C.text,
      }}
    >
      {label}
    </div>
  );
  return (
    <div
      style={{
        position: "absolute",
        left: 1540,
        top: 380,
        display: "flex",
        alignItems: "center",
        gap: 16,
        opacity: o,
        transform: "rotateY(-16deg)",
      }}
    >
      {key("Ctrl", 140)}
      <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 40, color: C.textMuted }}>+</div>
      {key("V", 100)}
    </div>
  );
};

const Background: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - 206, fps, config: { damping: 14 } });
  if (p <= 0.001) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 1080,
        top: 380,
        opacity: p,
        transform: `translateZ(${lerp(-200, 120, p)}px) rotateY(-12deg)`,
        display: "flex",
        alignItems: "center",
        gap: 22,
        padding: "26px 40px",
        borderRadius: 24,
        background: C.bgSoft,
        border: `2px solid ${C.accent}66`,
        boxShadow: `${slab(12, "#0a0603")}, 0 0 60px rgba(224,143,80,0.25)`,
      }}
    >
      <svg width="48" height="48" viewBox="0 0 34 34" style={{ transform: `rotate(${frame * 10}deg)` }}>
        <circle cx="17" cy="17" r="13" stroke={C.accent + "44"} strokeWidth="4" fill="none" />
        <path d="M17 4a13 13 0 0 1 13 13" stroke={C.accent} strokeWidth="4" fill="none" strokeLinecap="round" />
      </svg>
      <div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 38, color: C.text }}>Running in the background</div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 26, color: C.textMuted }}>150 models · Wayfair</div>
      </div>
    </div>
  );
};

export const Generate: React.FC = () => {
  return (
    <AbsoluteFill>
      <Backdrop />
      <World rx={4} ry={0}>
        <Panel />
        <PasteKeys />
        <Background />
      </World>
      <Cursor
        keys={[
          { f: 86, x: 1720, y: 1010 },
          { f: 128, x: 1300, y: 712 },
          { f: 190, x: 1300, y: 712 },
          { f: 250, x: 1900, y: 1100 },
        ]}
        clickAt={CLICK_AT}
      />
      <StepBadge n={2} text="Click generate" to={290} />
      <Caption text="Paste your model numbers." from={18} to={102} />
      <Caption text="Click Generate." from={108} to={182} />
      <Caption text="Then walk away." from={190} to={296} />
    </AbsoluteFill>
  );
};
