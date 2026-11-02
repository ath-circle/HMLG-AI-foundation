import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { C, FONT } from "./theme";
import { slab } from "./ui";
import { ToolIcon } from "./scenes/Closing";

const TILES = [
  { name: "Photo Upload", sub: "to Cloud", icon: "cloud" },
  { name: "Wholesale", sub: "Generator", icon: "box" },
  { name: "Listing", sub: "Generator", icon: "tag" },
  { name: "Prompt", sub: "Assistant", icon: "blocks" },
] as const;

// Still cover image for the film (1920x1080).
export const Thumbnail: React.FC = () => (
  <AbsoluteFill style={{ background: "#120b06" }}>
    <Img src={staticFile("room-dark.jpg")} style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scale(1.06)", filter: "brightness(0.55)" }} />
    <AbsoluteFill style={{ background: "linear-gradient(90deg, rgba(14,8,4,0.9) 0%, rgba(14,8,4,0.55) 55%, rgba(14,8,4,0.25) 100%)" }} />

    <div style={{ position: "absolute", left: 100, top: 90, display: "flex", alignItems: "center", gap: 18 }}>
      <div
        style={{
          width: 70,
          height: 70,
          borderRadius: 20,
          background: "linear-gradient(135deg, #e0903f, #c06a24)",
          boxShadow: "0 8px 20px rgba(120,60,10,0.45)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: FONT.display,
          fontWeight: 800,
          fontSize: 32,
          color: "#fff",
        }}
      >
        AI
      </div>
      <div style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 44, color: "#fff" }}>HMLG AI Tools</div>
    </div>

    <div
      style={{
        position: "absolute",
        left: 100,
        top: 290,
        fontFamily: FONT.display,
        fontWeight: 780,
        letterSpacing: "-0.035em",
        lineHeight: 1.02,
        textShadow: "0 10px 50px rgba(0,0,0,0.7)",
      }}
    >
      <div style={{ fontSize: 124, color: "#fff" }}>Photo to listing.</div>
      <div style={{ fontSize: 176, color: "#f0a266" }}>One click.</div>
    </div>

    <div
      style={{
        position: "absolute",
        left: 100,
        top: 800,
        padding: "20px 44px",
        borderRadius: 60,
        background: "linear-gradient(135deg, #e0903f, #c06a24)",
        boxShadow: "0 14px 34px rgba(120,60,10,0.5)",
        fontFamily: FONT.display,
        fontWeight: 760,
        fontSize: 40,
        color: "#fff",
      }}
    >
      See how it works
    </div>

    <div style={{ position: "absolute", left: 1290, top: 250, width: 560, perspective: 1600 }}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 24,
          transform: "rotateY(-22deg) rotateX(8deg) rotateZ(2deg)",
          transformStyle: "preserve-3d",
        }}
      >
        {TILES.map((t) => (
          <div
            key={t.name}
            style={{
              height: 210,
              borderRadius: 26,
              background: `linear-gradient(170deg, #2e2016, ${C.bgSoft})`,
              border: "2px solid rgba(224,143,80,0.55)",
              boxShadow: `${slab(14, "#0a0603")}, 0 0 50px rgba(224,143,80,0.25)`,
              display: "flex",
              flexDirection: "column",
              justifyContent: "center",
              alignItems: "center",
              gap: 6,
            }}
          >
            <ToolIcon icon={t.icon} />
            <div style={{ fontFamily: FONT.display, fontWeight: 700, fontSize: 30, color: "#fff", lineHeight: 1.1 }}>{t.name}</div>
            <div style={{ fontFamily: FONT.display, fontWeight: 600, fontSize: 24, color: C.textMuted, lineHeight: 1.1 }}>{t.sub}</div>
          </div>
        ))}
      </div>
    </div>
  </AbsoluteFill>
);
