import React from "react";
import { AbsoluteFill, Audio, Series, interpolate, staticFile, useCurrentFrame } from "remotion";
import { C } from "./theme";
import { Speed, clamp } from "./ui";
import { Thumbnail } from "./Thumbnail";
import { Hook } from "./scenes/Hook";
import { Overview } from "./scenes/Overview";
import { Upload } from "./scenes/Upload";
import { Generate } from "./scenes/Generate";
import { Pipeline } from "./scenes/Pipeline";
import { ExcelOut } from "./scenes/ExcelOut";
import { Prompts } from "./scenes/Prompts";
import { Closing } from "./scenes/Closing";

// Each scene fades in over the tail of the one before it.
const XF = 12;
// [scene, length in scene frames, playback speed]. A scene lasts length / speed real frames.
const SCENES: [React.FC, number, number][] = [
  [Thumbnail, 24, 1], // the cover image is the very first frame
  [Hook, 250, 1],
  [Overview, 330, 1],
  [Upload, 510, 1.3],
  [Generate, 300, 1.2],
  [Pipeline, 540, 1.25],
  [ExcelOut, 300, 1.2],
  [Prompts, 540, 1.25],
  [Closing, 486, 1.2],
];
const dur = (len: number, k: number) => Math.round(len / k);
export const FILM_FRAMES = SCENES.reduce((s, [, len, k]) => s + dur(len, k), 0) - XF * (SCENES.length - 1);

const FadeIn: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: interpolate(frame, [0, XF], [0, 1], clamp) }}>{children}</AbsoluteFill>;
};

export const Film: React.FC = () => (
  <AbsoluteFill style={{ background: C.bg }}>
    <Series>
      {SCENES.map(([Scene, len, k], i) => (
        <Series.Sequence key={i} durationInFrames={dur(len, k)} offset={i === 0 ? 0 : -XF}>
          <Speed k={k}>{i === 0 ? <Scene /> : <FadeIn><Scene /></FadeIn>}</Speed>
        </Series.Sequence>
      ))}
    </Series>
    <Audio
      src={staticFile("music.wav")}
      volume={(f) => interpolate(f, [0, 20, FILM_FRAMES - 60, FILM_FRAMES], [0, 0.8, 0.8, 0], clamp)}
    />
  </AbsoluteFill>
);
