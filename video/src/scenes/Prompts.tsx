import React from "react";
import { AbsoluteFill, Easing, interpolate, spring, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { C, FONT } from "../theme";
import { Backdrop, Cursor, Furniture, Kind, World, clamp, lerp, ramp, slab, useFrame } from "../ui";

const TAXA: { name: string; kind: Kind; focus: string; attrs: string }[] = [
  { name: "Sofa", kind: "sofa", focus: "Seat comfort, cushion fill", attrs: "Seat height · Fill" },
  { name: "Recliner", kind: "chair", focus: "Recline type, power", attrs: "Recline · Power" },
  { name: "Dining Table", kind: "table", focus: "Seating, top, extension", attrs: "Seats · Leaf" },
  { name: "Accent Chair", kind: "chair", focus: "Shape, fabric, comfort", attrs: "Seat depth · Swivel" },
  { name: "King Bed", kind: "bed", focus: "Size, headboard, support", attrs: "Size · Slats" },
];
const CARD_W = 290;
const CARD_TOP = 200;
const CX = [340, 650, 960, 1270, 1580];
const EDIT_AT = 290;
const WAVE_AT = 330;
const PUSH_AT = 476;

// Phase A: one prompt keeps getting better (v1 -> v3), then fans out to every taxonomy.
const VERSIONS = [
  { v: "v1", score: 0.42, hot: 2, note: "First draft" },
  { v: "v2", score: 0.68, hot: 4, note: "Attributes fixed" },
  { v: "v3", score: 0.92, hot: 0, note: "Tone tuned" },
];
const VER_AT = [18, 50, 82];
const GHOSTS = [0, 1, 2, 3, 4, 5, 6, 7];

const Refine: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 15 } });
  const idx = frame >= VER_AT[2] ? 2 : frame >= VER_AT[1] ? 1 : 0;
  const cur = VERSIONS[idx];
  const prev = VERSIONS[Math.max(0, idx - 1)];
  const since = frame - VER_AT[idx];
  const score = idx === 0 ? lerp(0.1, cur.score, ramp(frame, 8, 40)) : lerp(prev.score, cur.score, ramp(since, 0, 24));
  const flash = interpolate(since, [0, 4, 24], [0, 1, 0], clamp) * (idx === 0 ? 0 : 1);
  const out = ramp(frame, 108, 134, Easing.in(Easing.cubic));
  const fan = ramp(frame, 96, 128, Easing.out(Easing.cubic));
  if (out >= 1 && fan >= 1) return null;
  const rows = ["Brand voice", "Format rules", "Seat comfort, cushion fill", "{{dimensions}} {{materials}}", "Required: Seat height · Fill"];
  return (
    <>
      {GHOSTS.map((g) => {
        const tx = lerp(960, 160 + g * 230, fan);
        const ty = lerp(220, 200 + (g % 2) * 40, fan);
        return (
          <div
            key={g}
            style={{
              position: "absolute",
              left: tx - 130,
              top: ty,
              width: 260,
              height: 300,
              borderRadius: 22,
              background: C.panel,
              boxShadow: slab(10, "#a88a6c"),
              opacity: fan * (1 - ramp(frame, 104, 126)) * 0.95,
              transform: `translateZ(${-60 - g * 8}px) rotateY(${(g - 3.5) * -7}deg) scale(${0.5 + fan * 0.25})`,
              padding: "22px 20px",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ height: 14, width: "55%", borderRadius: 7, background: C.ink, opacity: 0.8 }} />
            {[0, 1, 2, 3].map((b) => (
              <div key={b} style={{ height: 34, borderRadius: 10, background: b < 2 ? C.accentSoft : "#efe7dc", border: `2px solid ${b < 2 ? C.accent : C.panelLine}` }} />
            ))}
            <div style={{ height: 12, borderRadius: 6, background: C.ok, width: "80%", marginTop: 6 }} />
          </div>
        );
      })}
      <div
        style={{
          position: "absolute",
          left: 960 - 270,
          top: 150,
          width: 540,
          borderRadius: 28,
          background: C.panel,
          boxShadow: slab(16, "#a88a6c"),
          padding: "26px 30px 28px",
          opacity: enter * (1 - out),
          transform: `translate3d(0, ${(1 - enter) * 140}px, ${60 - fan * 120}px) rotateY(${-6 + fan * 6}deg)`,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 32, color: C.ink }}>Sofa prompt</div>
          <div
            style={{
              fontFamily: FONT.mono,
              fontWeight: 500,
              fontSize: 30,
              color: "#fff",
              background: C.accentDeep,
              borderRadius: 14,
              padding: "4px 18px",
              boxShadow: `3px 3px 0 #7a3f17, 0 0 ${flash * 40}px rgba(224,143,80,${flash})`,
              transform: `scale(${1 + flash * 0.18})`,
            }}
          >
            {cur.v}
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 18 }}>
          {rows.map((r, i) => {
            const hot = i === cur.hot && idx > 0;
            const shared = i < 2;
            return (
              <div
                key={r}
                style={{
                  padding: "10px 14px",
                  borderRadius: 12,
                  background: hot && flash > 0.05 ? "#e4f1e6" : shared ? C.accentSoft : i === 3 ? "#efe7dc" : "#fff",
                  border: `2px solid ${hot && flash > 0.05 ? C.ok : shared ? C.accent : C.panelLine}`,
                  fontFamily: i === 3 ? FONT.mono : FONT.sans,
                  fontWeight: i === 3 ? 500 : 700,
                  fontSize: 21,
                  color: C.ink,
                }}
              >
                {shared ? "⛓ " : ""}
                {r}
              </div>
            );
          })}
        </div>
        <div style={{ marginTop: 22, display: "flex", alignItems: "center", gap: 16 }}>
          <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 24, color: C.muted }}>Quality</div>
          <div style={{ flex: 1, height: 20, borderRadius: 10, background: C.panelLine, overflow: "hidden" }}>
            <div style={{ width: `${score * 100}%`, height: "100%", borderRadius: 10, background: `linear-gradient(90deg, ${C.accentDeep}, ${score > 0.8 ? C.ok : C.accent})` }} />
          </div>
          <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 24, color: score > 0.8 ? C.ok : C.accentDeep, minWidth: 70, textAlign: "right" }}>
            {Math.round(score * 100)}%
          </div>
        </div>
        <div style={{ marginTop: 8, fontFamily: FONT.sans, fontWeight: 600, fontSize: 22, color: C.muted }}>{cur.note}</div>
      </div>
    </>
  );
};

const Block: React.FC<{ label: string; tone: "shared" | "own" | "var"; p: number; flash?: number; tag?: string }> = ({
  label,
  tone,
  p,
  flash = 0,
  tag,
}) => {
  const bg = tone === "shared" ? C.accentSoft : tone === "var" ? "#efe7dc" : "#fff";
  const bd = tone === "shared" ? C.accent : tone === "var" ? "#c9b39b" : C.panelLine;
  return (
    <div
      style={{
        position: "relative",
        padding: "10px 14px",
        borderRadius: 12,
        background: bg,
        border: `2px solid ${flash > 0.05 ? C.ok : bd}`,
        boxShadow: `3px 3px 0 ${bd}, 0 0 ${flash * 30}px rgba(111,174,120,${flash * 0.8})`,
        fontFamily: tone === "var" ? FONT.mono : FONT.sans,
        fontWeight: tone === "var" ? 500 : 700,
        fontSize: 19,
        color: tone === "shared" ? "#7a3f17" : C.ink,
        lineHeight: 1.25,
        opacity: Math.min(1, p),
        transform: `translate3d(0, ${(1 - p) * -60}px, ${(1 - p) * 220}px)`,
      }}
    >
      {tone === "shared" ? "⛓ " : ""}
      {label}
      {tag ? (
        <span
          style={{
            position: "absolute",
            right: -10,
            top: -14,
            fontFamily: FONT.sans,
            fontWeight: 700,
            fontSize: 15,
            color: "#fff",
            background: C.ok,
            borderRadius: 10,
            padding: "2px 8px",
          }}
        >
          {tag}
        </span>
      ) : null}
    </div>
  );
};

const PromptCard: React.FC<{ i: number }> = ({ i }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const t = TAXA[i];
  const enter = spring({ frame: frame - (124 + i * 7), fps, config: { damping: 15 } });
  if (frame < 120) return null;
  const bp = (j: number) => spring({ frame: frame - (150 + i * 7 + j * 9), fps, config: { damping: 13 } });
  const flash = interpolate(frame, [WAVE_AT + i * 7, WAVE_AT + i * 7 + 5, WAVE_AT + i * 7 + 30], [0, 1, 0.15], clamp);
  const updated = frame >= WAVE_AT + i * 7 + 4;
  const check = spring({ frame: frame - (430 + i * 7), fps, config: { damping: 11 } });
  const leave = ramp(frame, PUSH_AT + 14 + i * 4, PUSH_AT + 44 + i * 4, Easing.in(Easing.cubic));
  const live = frame >= PUSH_AT + 4;
  const off = i - 2;
  return (
    <div
      style={{
        position: "absolute",
        left: CX[i] - CARD_W / 2,
        top: CARD_TOP,
        width: CARD_W,
        borderRadius: 24,
        background: C.panel,
        padding: "18px 16px 20px",
        boxShadow: `${slab(12, "#a88a6c")}, 0 0 ${live ? 50 : 0}px rgba(224,143,80,0.5)`,
        opacity: enter * (1 - leave),
        transform: `translate3d(${leave * 900}px, ${(1 - enter) * 200 - leave * 300}px, ${-Math.abs(off) * 70 + leave * 200}px) rotateY(${-off * 9}deg)`,
        display: "flex",
        flexDirection: "column",
        gap: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div
          style={{
            width: 56,
            height: 44,
            borderRadius: 10,
            background: C.accentSoft,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Furniture kind={t.kind} color="#8a4f25" width={44} />
        </div>
        <div style={{ flex: 1, fontFamily: FONT.sans, fontWeight: 700, fontSize: 25, color: C.ink, whiteSpace: "nowrap" }}>{t.name}</div>
        {check > 0.01 ? (
          <svg width="34" height="34" viewBox="0 0 34 34" style={{ transform: `scale(${check})` }}>
            <circle cx="17" cy="17" r="16" fill={C.ok} />
            <path d="M9 17.5l5.5 5.5L25 11.5" stroke="#fff" strokeWidth="3.4" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        ) : null}
      </div>
      <Block label="Brand voice" tone="shared" p={bp(0)} flash={flash} tag={updated && !live ? "Updated" : undefined} />
      <Block label="Format rules" tone="shared" p={bp(1)} />
      <Block label={`${t.name}: ${t.focus}`} tone="own" p={bp(2)} />
      <Block label="{{dimensions}} {{materials}}" tone="var" p={bp(3)} />
      <Block label={`Required: ${t.attrs}`} tone="own" p={bp(4)} />
    </div>
  );
};

// The shared block being edited once, above the row of prompts.
const SharedEditor: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - 262, fps, config: { damping: 14 } });
  const out = ramp(frame, 410, 430);
  if (frame < 262 || out >= 1) return null;
  const typed = "Warm, plain, no filler.";
  const n = Math.max(0, Math.min(typed.length, Math.floor((frame - EDIT_AT) * 0.9)));
  const caret = Math.floor(frame / 8) % 2 === 0;
  const ring = ramp(frame, WAVE_AT - 4, WAVE_AT + 26, Easing.out(Easing.cubic));
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - 330,
        top: 48,
        width: 660,
        padding: "16px 26px",
        borderRadius: 20,
        background: C.accentSoft,
        border: `3px solid ${C.accent}`,
        boxShadow: `${slab(10, "#7a3f17")}, 0 0 ${ring > 0 && ring < 1 ? 70 * (1 - ring) : 0}px rgba(224,143,80,0.9)`,
        opacity: p * (1 - out),
        transform: `translate3d(0, ${(1 - p) * -80}px, 160px)`,
        display: "flex",
        alignItems: "center",
        gap: 16,
      }}
    >
      <div style={{ fontFamily: FONT.sans, fontWeight: 700, fontSize: 26, color: "#7a3f17", whiteSpace: "nowrap" }}>⛓ Brand voice</div>
      <div
        style={{
          flex: 1,
          fontFamily: FONT.sans,
          fontWeight: 600,
          fontSize: 24,
          color: C.ink,
          background: "#fff",
          borderRadius: 10,
          padding: "6px 12px",
          whiteSpace: "nowrap",
          overflow: "hidden",
        }}
      >
        {typed.slice(0, n)}
        <span style={{ opacity: caret && frame < WAVE_AT + 40 ? 1 : 0, color: C.accentDeep }}>|</span>
      </div>
    </div>
  );
};

const PushButton: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = spring({ frame: frame - 440, fps, config: { damping: 14 } });
  const pressed = interpolate(frame, [PUSH_AT - 2, PUSH_AT + 2, PUSH_AT + 10], [0, 1, 0], clamp);
  if (frame < 440) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 960 - 140,
        top: 760,
        width: 280,
        height: 78,
        borderRadius: 20,
        background: `linear-gradient(170deg, ${C.accent}, ${C.accentDeep})`,
        boxShadow: slab(Math.round(lerp(9, 2, pressed)), "#7a3f17", "rgba(0,0,0,0.3)"),
        opacity: p,
        transform: `translate(${pressed * 7}px, ${(1 - p) * 60 + pressed * 7}px)`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: FONT.sans,
        fontWeight: 700,
        fontSize: 32,
        color: "#fff",
      }}
    >
      {frame >= PUSH_AT + 4 ? "✓ Pushed" : "Push"}
    </div>
  );
};

export const Prompts: React.FC = () => {
  const frame = useFrame();
  const ry = interpolate(frame, [0, 540], [-4, 4], clamp);
  return (
    <AbsoluteFill>
      <Backdrop />
      <World rx={6} ry={ry}>
        <Refine />
        {TAXA.map((_, i) => (
          <PromptCard key={i} i={i} />
        ))}
        <SharedEditor />
      </World>
      <PushButton />
      <Cursor
        keys={[
          { f: 448, x: 1500, y: 1000 },
          { f: 470, x: 990, y: 800 },
          { f: 500, x: 990, y: 800 },
          { f: 530, x: 1500, y: 1080 },
        ]}
        clickAt={PUSH_AT}
      />
      <Caption text="Keep refining one prompt." from={10} to={92} />
      <Caption text="Then scale it to every taxonomy." from={96} to={136} />
      <Caption text="So each taxonomy gets its own prompt." from={140} to={256} />
      <Caption text="Built from shared blocks." from={262} to={330} />
      <Caption text="Edit a shared block once. Every prompt that uses it follows." from={334} to={430} />
      <Caption text="Check. Push. Done." from={436} to={536} />
    </AbsoluteFill>
  );
};
