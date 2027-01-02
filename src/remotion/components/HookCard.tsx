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
    config: { damping: 16, stiffness: 190 },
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
        top: 214,
        opacity: Math.min(0.3 + 0.7 * enter, exitOpacity),
        transform: `translateY(${(1 - enter) * 20}px)`,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          display: "inline-flex",
          alignItems: "flex-start",
          gap: 18,
          maxWidth: 920,
          backgroundColor: "rgba(15, 16, 19, 0.88)",
          borderRadius: 14,
          padding: "22px 28px",
          boxShadow: "0 14px 34px rgba(0, 0, 0, 0.44)",
        }}
      >
        <span
          style={{
            width: 12,
            height: 12,
            borderRadius: 999,
            backgroundColor: accentColor,
            marginTop: 22,
            flexShrink: 0,
          }}
        />
        <div
          style={{
            fontFamily,
            fontSize: 52,
            fontWeight: 800,
            lineHeight: 1.14,
            letterSpacing: "-0.025em",
            color: "#FFFFFF",
            textWrap: "balance",
          }}
        >
          {text}
        </div>
      </div>
    </div>
  );
};
