import React from "react";
import { Composition, Still } from "remotion";
import { Film, FILM_FRAMES } from "./Film";
import { Thumbnail } from "./Thumbnail";
import { FPS, H, W } from "./theme";

export const Root: React.FC = () => (
  <>
    <Composition id="Film" component={Film} durationInFrames={FILM_FRAMES} fps={FPS} width={W} height={H} />
    <Still id="Thumbnail" component={Thumbnail} width={W} height={H} />
  </>
);
