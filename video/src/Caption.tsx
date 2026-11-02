import React from "react";
import { Easing, interpolate } from "remotion";
import { C, FONT } from "./theme";
import { useFrame } from "./ui";

// One subtitle line: slides up and fades in at `from`, fades out at `to`
// (frames, relative to the enclosing Sequence).
export const Caption: React.FC<{
  text: string;
  from: number;
  to: number;
  bottom?: number;
}> = ({ text, from, to, bottom = 96 }) => {
  const frame = useFrame();
  const inP = interpolate(frame, [from, from + 14], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
  const outP = interpolate(frame, [to - 10, to], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const o = Math.min(inP, outP);
  if (o <= 0) return null;
  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom,
        display: "flex",
        justifyContent: "center",
        opacity: o,
        transform: `translateY(${(1 - inP) * 24}px)`,
      }}
    >
      <div
        style={{
          fontFamily: FONT.sans,
          fontWeight: 600,
          fontSize: 46,
          color: C.text,
          background: "rgba(18,11,6,0.78)",
          border: `1px solid rgba(224,143,80,0.35)`,
          borderRadius: 18,
          padding: "16px 36px",
          maxWidth: 1500,
          textAlign: "center",
          lineHeight: 1.25,
        }}
      >
        {text}
      </div>
    </div>
  );
};
