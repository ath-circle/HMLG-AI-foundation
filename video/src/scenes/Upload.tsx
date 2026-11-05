import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, spring, staticFile, useVideoConfig } from "remotion";
import { Caption } from "../Caption";
import { C, FONT } from "../theme";
import { Backdrop, Cursor, Kind, PhotoCard, StepBadge, World, clamp, lerp, ramp, rnd, slab, useFrame } from "../ui";

const MODELS = ["1234", "2210", "3350", "4471", "5520", "6630", "7718", "8802"];
const KINDS: Kind[] = ["sofa", "bed", "table", "chair"];
const PHOTOS = Array.from({ length: 16 }, (_, i) => {
  const m = MODELS[Math.floor(i / 2)];
  return { name: `${m}-${(i % 2) + 1}.jpg`, model: m, kind: KINDS[Math.floor(i / 2) % 4], hue: 14 + ((i * 7) % 30) };
});

const CARD_W = 160;
const FOLDER = { x: 960, y: 620 };
const CLOUD = { x: 960, y: 130 };
const OUT_AT = 84; // photos start leaving the folder
const UP_AT = 300; // photos start flying to the cloud
const SCAN = [170, 262];

const gridPos = (i: number) => {
  const col = i % 8;
  const row = Math.floor(i / 8);
  return { x: 229 + col * 186 + CARD_W / 2, y: 280 + row * 226 + 100, col, row };
};
const upStart = (i: number) => {
  const g = gridPos(i);
  return UP_AT + (g.col * 2 + g.row) * 5;
};
const ALL_UP = upStart(15) + 30;

const Folder3D: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 15 } });
  const squash = interpolate(frame, [58, 62, 72], [0, 1, 0], clamp);
  const open = ramp(frame, 64, 90, Easing.out(Easing.back(1.4)));
  const sink = ramp(frame, 120, 160, Easing.in(Easing.cubic));
  return (
    <div
      style={{
        position: "absolute",
        left: FOLDER.x - 200,
        top: FOLDER.y - 150,
        width: 400,
        height: 300,
        perspective: 900,
        opacity: enter * (1 - sink),
        transform: `translateY(${sink * 260 + (1 - enter) * 220}px) scale(${1 - squash * 0.07})`,
      }}
    >
      {/* back panel with tab */}
      <div style={{ position: "absolute", left: 0, top: -36, width: 160, height: 60, borderRadius: 18, background: C.accentDeep }} />
      <div
        style={{
          position: "absolute",
          inset: 0,
          borderRadius: 24,
          background: C.accentDeep,
          boxShadow: slab(10, "#6b3a17"),
        }}
      />
      {/* photos peeking out until they fly */}
      {[0, 1, 2].map((k) => (
        <div
          key={k}
          style={{
            position: "absolute",
            left: 60 + k * 50,
            top: -10 - k * 6 - open * 30,
            width: 180,
            height: 150,
            borderRadius: 10,
            background: `linear-gradient(160deg, hsl(${20 + k * 10} 50% 92%), hsl(${20 + k * 10} 38% 78%))`,
            border: `6px solid ${C.panel}`,
            transform: `rotate(${(k - 1) * 8}deg)`,
            opacity: frame < OUT_AT + 6 ? 1 : 0,
          }}
        />
      ))}
      {/* front flap hinges open at its bottom edge */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 56,
          width: 400,
          height: 244,
          borderRadius: 22,
          background: `linear-gradient(170deg, ${C.accent}, #c96f30)`,
          transformOrigin: "50% 100%",
          transform: `rotateX(${-open * 62}deg)`,
          boxShadow: "inset 0 2px 0 rgba(255,255,255,0.35), 0 18px 40px rgba(0,0,0,0.35)",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        }}
      >
        <div style={{ fontFamily: FONT.mono, fontWeight: 500, fontSize: 30, color: "#fff8f0" }}>wholesale_photos/</div>
        <div style={{ fontFamily: FONT.sans, fontWeight: 600, fontSize: 24, color: "rgba(255,248,240,0.8)" }}>120 photos</div>
      </div>
    </div>
  );
};

const Photo: React.FC<{ i: number }> = ({ i }) => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const p = PHOTOS[i];
  const g = gridPos(i);
  const out = spring({ frame: frame - (OUT_AT + i * 3), fps, config: { damping: 15, stiffness: 90 } });
  if (frame < OUT_AT + i * 3) return null;
  const s = upStart(i);
  const up = ramp(frame, s, s + 30, Easing.in(Easing.quad));
  if (up >= 1) return null;

  // Folder -> grid, arcing towards the camera.
  let x = lerp(FOLDER.x, g.x, out);
  let y = lerp(FOLDER.y - 40, g.y, out);
  let z = 220 * Math.sin(Math.PI * Math.min(out, 1));
  const ry = (rnd(i, 1) - 0.5) * 90 * (1 - out);
  const rz = (rnd(i, 2) - 0.5) * 50 * (1 - out);
  let scale = 0.35 + 0.65 * out;

  // Grid -> cloud.
  x = lerp(x, CLOUD.x, up);
  y = lerp(y, CLOUD.y, up);
  z += 160 * Math.sin(Math.PI * up);
  scale *= lerp(1, 0.12, up);
  const opacity = interpolate(up, [0.7, 1], [1, 0], clamp);

  // Matched when the scan beam passes over the card.
  const matchAt = interpolate(g.x, [180, 1740], SCAN, clamp);
  const badgeP = frame >= matchAt ? spring({ frame: frame - matchAt, fps, config: { damping: 12 } }) : 0;

  return (
    <div
      style={{
        position: "absolute",
        left: x - CARD_W / 2,
        top: y - 100,
        opacity,
        transform: `translateZ(${z}px) rotateY(${ry}deg) rotateZ(${rz}deg) scale(${scale})`,
      }}
    >
      <PhotoCard kind={p.kind} hue={p.hue} name={p.name} w={CARD_W} badge={p.model} badgeP={badgeP} />
    </div>
  );
};

const Cloud: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const appear = spring({ frame: frame - 270, fps, config: { damping: 13 } });
  let arrived = 0;
  let pulse = 0;
  for (let i = 0; i < 16; i++) {
    const end = upStart(i) + 30;
    if (frame >= end) {
      arrived++;
      pulse = Math.max(pulse, Math.exp(-(frame - end) / 6));
    }
  }
  const done = spring({ frame: frame - ALL_UP, fps, config: { damping: 11 } });
  // Once everything is up, the cloud settles centre stage.
  const settle = ramp(frame, ALL_UP + 4, ALL_UP + 34);
  const shape = (fill: string) => (
    <g fill={fill}>
      <circle cx="110" cy="112" r="58" />
      <circle cx="172" cy="84" r="74" />
      <circle cx="238" cy="116" r="54" />
      <rect x="56" y="110" width="236" height="62" rx="31" />
    </g>
  );
  if (appear <= 0.001) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: CLOUD.x - 175,
        top: CLOUD.y - 110,
        width: 350,
        height: 220,
        opacity: appear,
        transform: `translate3d(${-settle * 170}px, ${settle * 290}px, 40px) scale(${(0.6 + appear * 0.4) * (1 + pulse * 0.05) * (1 + settle * 0.4)})`,
        filter: `drop-shadow(0 0 ${40 + pulse * 50}px rgba(224,143,80,${0.35 + pulse * 0.4}))`,
      }}
    >
      <svg width="350" height="220" viewBox="0 0 350 220" style={{ position: "absolute", inset: 0 }}>
        <g transform="translate(12 14)">{shape("#6b3a17")}</g>
        <defs>
          <linearGradient id="cloudg" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ffd9b8" />
            <stop offset="1" stopColor={C.accent} />
          </linearGradient>
        </defs>
        {shape("url(#cloudg)")}
        {done > 0.01 ? (
          <path
            d="M138 118 l26 26 l50 -56"
            stroke="#fff"
            strokeWidth="16"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="140"
            strokeDashoffset={140 * (1 - Math.min(done, 1))}
          />
        ) : (
          <g transform={`translate(0 ${-((frame / 2) % 10)})`}>
            <path d="M174 152 V96 M150 118 l24 -24 l24 24" stroke="#fff" strokeWidth="14" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        )}
      </svg>
      <div
        style={{
          position: "absolute",
          left: 380,
          top: 70,
          whiteSpace: "nowrap",
          fontFamily: FONT.sans,
          fontWeight: 700,
          fontSize: 54,
          color: done > 0.01 ? C.ok : C.text,
        }}
      >
        {done > 0.01 ? "120 photos uploaded" : `${Math.round((arrived / 16) * 120)} / 120`}
      </div>
    </div>
  );
};

const ScanBeam: React.FC = () => {
  const frame = useFrame();
  const x = interpolate(frame, SCAN, [180, 1740], clamp);
  const o = interpolate(frame, [SCAN[0] - 6, SCAN[0], SCAN[1], SCAN[1] + 8], [0, 1, 1, 0], clamp);
  return (
    <div
      style={{
        position: "absolute",
        left: x - 3,
        top: 240,
        width: 6,
        height: 500,
        borderRadius: 3,
        background: C.ok,
        opacity: o,
        transform: "translateZ(80px)",
        boxShadow: `0 0 30px 10px rgba(111,174,120,0.55), 0 0 120px 40px rgba(111,174,120,0.25)`,
      }}
    />
  );
};

// ---- Right half: the product sheet goes into the AI system database ----
const PORTAL = { x: 1050, y: 240, w: 740 };
const PORTAL_H = PORTAL.w / (1912 / 948);
const BTN = { x: PORTAL.x + 0.417 * PORTAL.w, y: PORTAL.y + 0.3 * PORTAL_H }; // "Product Sheet Download"
const DB = { x: 1440, y: 655 };
const FILL = [172, 262];

const SheetFile: React.FC<{ label?: boolean }> = ({ label = true }) => (
  <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
    <svg width="64" height="76" viewBox="0 0 64 76">
      <path d="M6 4 h38 l14 14 v54 a4 4 0 0 1 -4 4 h-48 a4 4 0 0 1 -4 -4 v-64 a4 4 0 0 1 4 -4z" fill="#fff" />
      <path d="M44 4 l14 14 h-14z" fill="#cfd8d2" />
      <rect x="6" y="30" width="52" height="30" fill="#1d6b45" />
      {[0, 1].map((r) => [0, 1, 2].map((c) => <rect key={`${r}${c}`} x={10 + c * 16} y={35 + r * 12} width="12" height="8" fill="#fff" opacity="0.85" />))}
    </svg>
    {label ? <div style={{ fontFamily: FONT.mono, fontWeight: 500, fontSize: 24, color: "#fff" }}>Product Sheet.xlsx</div> : null}
  </div>
);

const ProductSide: React.FC = () => {
  const frame = useFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame: frame - 8, fps, config: { damping: 16 } });
  const dim = ramp(frame, 110, 150);
  const ring = interpolate(frame, [44, 56, 84], [0, 1, 0], clamp);
  const pulse = 1 + 0.12 * Math.sin(frame / 4);
  // The file leaves the page and settles above the database.
  const go = ramp(frame, 84, 150, Easing.inOut(Easing.cubic));
  const fx = lerp(BTN.x, DB.x - 150, go);
  const fy = lerp(BTN.y, DB.y - 90, go) - Math.sin(Math.PI * go) * 90;
  const fileO = frame >= 84 ? 1 - ramp(frame, 232, 262) : 0;
  const level = ramp(frame, FILL[0], FILL[1], Easing.linear);
  const lit = Math.floor(level * 4 + 0.001);
  const done = frame >= FILL[1] + 6;
  const dbP = spring({ frame: frame - 100, fps, config: { damping: 14 } });
  const ok = spring({ frame: frame - (FILL[1] + 6), fps, config: { damping: 11 } });
  const discs = [3, 2, 1, 0];
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: PORTAL.x,
          top: PORTAL.y,
          width: PORTAL.w,
          height: PORTAL_H,
          borderRadius: 18,
          overflow: "hidden",
          background: "#fff",
          boxShadow: slab(12, "#a88a6c"),
          opacity: enter * (1 - dim * 0.65),
          transform: `perspective(1600px) rotateY(${-7 * enter}deg) translateY(${(1 - enter) * 80}px)`,
        }}
      >
        <Img src={staticFile("portal.png")} style={{ width: "100%", height: "100%", display: "block" }} />
      </div>
      {ring > 0.01 ? (
        <div
          style={{
            position: "absolute",
            left: BTN.x - 95,
            top: BTN.y - 30,
            width: 190,
            height: 60,
            borderRadius: 14,
            border: `5px solid ${C.accent}`,
            boxShadow: `0 0 36px 8px rgba(224,143,80,0.7)`,
            opacity: ring,
            transform: `scale(${pulse}) perspective(1600px) rotateY(-7deg)`,
          }}
        />
      ) : null}
      {frame >= 84 && fileO > 0.01 ? (
        <div
          style={{
            position: "absolute",
            left: fx - 32,
            top: fy - 38,
            opacity: fileO,
            transform: `scale(${lerp(0.6, 1, ramp(go, 0, 0.4))})`,
            filter: "drop-shadow(0 16px 14px rgba(0,0,0,0.5))",
          }}
        >
          <SheetFile label={go > 0.3} />
        </div>
      ) : null}
      {Array.from({ length: 10 }, (_, i) => {
        const s = FILL[0] + i * 8;
        const t = ramp(frame, s, s + 22, Easing.in(Easing.quad));
        if (frame < s || t >= 1) return null;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: DB.x - 150 + (i % 3) * 30 - 30 + lerp(0, 150 - ((i % 3) * 30 - 30), t),
              top: lerp(DB.y - 80, DB.y + 30, t),
              width: 64,
              height: 10,
              borderRadius: 5,
              background: i % 3 === 0 ? C.accent : "#9fb9a6",
              opacity: 1 - t * 0.6,
            }}
          />
        );
      })}
      <div style={{ position: "absolute", left: DB.x - 100, top: DB.y, width: 200, height: 190, opacity: dbP, transform: `scale(${0.7 + dbP * 0.3})` }}>
        <svg width="200" height="190" viewBox="0 0 130 124">
          {discs.map((d) => (
            <g key={d} transform={`translate(0 ${d * 26 + 2})`}>
              <path d="M12 20 v22 a53 14 0 0 0 106 0 v-22" fill={3 - d < lit ? "#c76f2a" : "#3a2a1e"} />
              <ellipse cx="65" cy="20" rx="53" ry="14" fill={3 - d < lit ? C.accent : "#4a3626"} />
            </g>
          ))}
        </svg>
      </div>
      <div style={{ position: "absolute", left: DB.x + 125, top: DB.y + 40, opacity: dbP }}>
        <div style={{ fontFamily: FONT.display, fontWeight: 760, fontSize: 36, color: "#fff", whiteSpace: "nowrap" }}>AI system database</div>
        <div
          style={{
            fontFamily: FONT.display,
            fontWeight: 650,
            fontSize: 27,
            color: done ? C.ok : C.textMuted,
            marginTop: 4,
            transform: `scale(${done ? 0.92 + ok * 0.08 : 1})`,
            transformOrigin: "left center",
          }}
        >
          {done ? "✓ Product data ready" : frame >= FILL[0] ? "Reading product data…" : "Waiting for the sheet"}
        </div>
      </div>
    </>
  );
};

const SideTag: React.FC<{ x: number; text: string }> = ({ x, text }) => {
  const frame = useFrame();
  const o = ramp(frame, 14, 34);
  return (
    <div
      style={{
        position: "absolute",
        left: x - 300,
        width: 600,
        top: 168,
        textAlign: "center",
        fontFamily: FONT.display,
        fontWeight: 700,
        fontSize: 32,
        color: C.accent,
        letterSpacing: "0.02em",
        opacity: o,
      }}
    >
      {text}
    </div>
  );
};

export const Upload: React.FC = () => {
  const frame = useFrame();
  const ry = interpolate(frame, [0, 510], [-9, 5], clamp);
  return (
    <AbsoluteFill>
      <Backdrop />
      {/* left half: the photo flow, shrunk into half the frame */}
      <div style={{ position: "absolute", inset: 0, transform: "translate(-480px, 60px) scale(0.55)" }}>
        <World rx={12} ry={ry}>
          <Folder3D />
          {PHOTOS.map((_, i) => (
            <Photo key={i} i={i} />
          ))}
          <ScanBeam />
          <Cloud />
        </World>
      </div>
      <div style={{ position: "absolute", left: 958, top: 190, width: 4, height: 660, borderRadius: 2, background: "rgba(224,143,80,0.22)" }} />
      <SideTag x={480} text="Photos → Cloud" />
      <SideTag x={1440} text="Product sheet → AI database" />
      <ProductSide />
      <StepBadge n={1} text="Upload data" to={500} />
      <Cursor
        keys={[
          { f: 12, x: 860, y: 900 },
          { f: 50, x: 500, y: 650 },
          { f: 76, x: 500, y: 650 },
          { f: 110, x: 880, y: 930 },
        ]}
        clickAt={60}
      />
      <Caption text="Drop in the photos and the product sheet." from={14} to={100} />
      <Caption text="A whole folder, all at once." from={104} to={176} />
      <Caption text="Photos matched to model numbers. Product data read in." from={180} to={292} />
      <Caption text="Photos to the cloud. Data to the AI database." from={300} to={500} />
    </AbsoluteFill>
  );
};
