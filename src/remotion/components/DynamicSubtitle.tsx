import React from "react";
import { spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { SubtitleChunk } from "../../types";

export const DynamicSubtitle: React.FC<{
  chunks: SubtitleChunk[];
  accentColor: string;
  fontFamily: string;
  outroStartSec: number;
  yOffset?: number;
}> = ({ chunks, accentColor, fontFamily, outroStartSec, yOffset = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const currentSec = frame / fps;

  // Never bleed subtitle into Outro card
  if (currentSec >= outroStartSec - 0.04) return null;

  const activeChunk = chunks.find(
    (c) => currentSec >= c.startSec && currentSec <= c.endSec,
  );
  if (!activeChunk) return null;

  const chunkStartFrame = Math.floor(activeChunk.startSec * fps);
  const pop = spring({
    frame: Math.max(0, frame - chunkStartFrame),
    fps,
    config: { damping: 18, stiffness: 230, mass: 0.55 },
  });

  return (
    <div
      style={{
        position: "absolute",
        left: 56,
        right: 56,
        bottom: Math.max(80, 332 + yOffset),
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        transform: `translateY(${(1 - pop) * 10}px)`,
        opacity: Math.min(1, 0.35 + pop * 0.85),
      }}
    >
      <div
        style={{
          maxWidth: 900,
          backgroundColor: "rgba(14, 15, 18, 0.86)",
          borderRadius: 14,
          padding: "16px 26px",
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignItems: "center",
          gap: "8px 10px",
          boxShadow: "0 12px 30px rgba(0, 0, 0, 0.42)",
        }}
      >
        {activeChunk.words.map((w, idx) => {
          const isCurrent = currentSec >= w.startSec && currentSec <= w.endSec + 0.12;
          const isSpoken = currentSec >= w.startSec;
          return (
            <span
              key={`${idx}-${w.word}`}
              style={{
                fontFamily,
                fontSize: 44,
                fontWeight: 800,
                lineHeight: 1.24,
                letterSpacing: "-0.02em",
                color: isSpoken ? "#FFFFFF" : "rgba(255, 255, 255, 0.82)",
                backgroundColor: isCurrent ? `${accentColor}38` : "transparent",
                borderRadius: 8,
                padding: "2px 6px",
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
