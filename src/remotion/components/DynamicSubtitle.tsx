import React from "react";
import { spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { SubtitleChunk } from "../../types";

export const DynamicSubtitle: React.FC<{
  chunks: SubtitleChunk[];
  accentColor: string;
  fontFamily: string;
  outroStartSec: number;
}> = ({ chunks, accentColor, fontFamily, outroStartSec }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const currentSec = frame / fps;

  const activeChunk = chunks.find(
    (c) => currentSec >= c.startSec && currentSec <= c.endSec,
  );
  if (!activeChunk) return null;

  const chunkStartFrame = Math.floor(activeChunk.startSec * fps);
  const pop = spring({
    frame: Math.max(0, frame - chunkStartFrame),
    fps,
    config: { damping: 16, stiffness: 220, mass: 0.6 },
  });

  const bottomPx = currentSec >= outroStartSec - 0.1 ? 585 : 340;

  return (
    <div
      style={{
        position: "absolute",
        left: 56,
        right: 56,
        bottom: bottomPx,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        transform: `scale(${0.92 + 0.08 * pop})`,
        opacity: Math.min(1, pop * 1.4),
      }}
    >
      <div
        style={{
          backgroundColor: "rgba(17, 17, 19, 0.78)",
          backdropFilter: "blur(8px)",
          borderRadius: 18,
          padding: "16px 26px",
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          gap: "8px 12px",
          boxShadow: "0 10px 28px rgba(0,0,0,0.45)",
        }}
      >
        {activeChunk.words.map((w, idx) => {
          const isSpoken = currentSec >= w.startSec;
          return (
            <span
              key={`${idx}-${w.word}`}
              style={{
                fontFamily,
                fontSize: 44,
                fontWeight: 800,
                lineHeight: 1.2,
                letterSpacing: "-0.02em",
                color: isSpoken ? "#FFFFFF" : "rgba(255,255,255,0.62)",
                textShadow: isSpoken ? `0 2px 14px ${accentColor}55` : "none",
              }}
            >
              {w.word}
            </span>
          );
        })}
      </div>
    </div>
  );
};
