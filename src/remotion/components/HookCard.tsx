import React from "react";
import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";

export const HookCard: React.FC<{
  text: string;
  durationSec: number;
  accentColor: string;
  fontFamily: string;
}> = ({ text, durationSec, accentColor, fontFamily }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const totalFrames = Math.round(durationSec * fps);

  if (frame > totalFrames) return null;

  const enter = spring({
    frame,
    fps,
    config: { damping: 15, stiffness: 180 },
  });
  const exitOpacity = interpolate(
    frame,
    [Math.max(0, totalFrames - 8), totalFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        right: 54,
        top: 230,
        opacity: Math.min(0.25 + 0.75 * enter, exitOpacity),
        transform: `translateY(${(1 - enter) * 26}px)`,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          display: "inline-block",
          backgroundColor: "rgba(17, 17, 19, 0.82)",
          borderLeft: `8px solid ${accentColor}`,
          borderRadius: 16,
          padding: "20px 28px",
          boxShadow: "0 14px 36px rgba(0,0,0,0.45)",
        }}
      >
        <div
          style={{
            fontFamily,
            fontSize: 54,
            fontWeight: 900,
            lineHeight: 1.12,
            letterSpacing: "-0.025em",
            color: "#FFFFFF",
          }}
        >
          {text}
        </div>
      </div>
    </div>
  );
};
