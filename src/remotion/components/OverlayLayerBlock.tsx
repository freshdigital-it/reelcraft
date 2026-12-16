import React from "react";
import { Img, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { BrandKit, OverlayLayer } from "../../types";
import { evaluateKeyframes } from "./keyframeEval";
import { resolveMediaSrc } from "./mediaSrc";

export const OverlayLayerBlock: React.FC<{
  layer: OverlayLayer;
  resolvedMedia?: string;
  brand: BrandKit;
}> = ({ layer, resolvedMedia, brand }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const progress = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;

  const enter = spring({ frame, fps, config: { damping: 15, stiffness: 200 } });
  const kf = evaluateKeyframes(layer.keyframes, progress, {
    x: layer.x,
    y: layer.y,
    scale: layer.scale,
    rotation: layer.rotation,
    opacity: 1,
  });

  const media = resolvedMedia ?? layer.mediaSrc;

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        top: 520,
        opacity: enter * kf.opacity,
        transform: `translate(${kf.x}px, ${kf.y}px) scale(${kf.scale * (0.92 + 0.08 * enter)}) rotate(${kf.rotation}deg)`,
        transformOrigin: "center center",
        pointerEvents: "none",
      }}
    >
      {layer.kind === "pip-image" && media ? (
        <div
          style={{
            width: 340,
            height: 340,
            borderRadius: 24,
            overflow: "hidden",
            border: `4px solid ${brand.accentColor}`,
            boxShadow: "0 18px 44px rgba(0,0,0,0.5)",
          }}
        >
          <Img src={resolveMediaSrc(media)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </div>
      ) : (
        <div
          style={{
            backgroundColor: layer.kind === "badge" ? brand.primaryColor : "rgba(17,17,19,0.86)",
            borderLeft: layer.kind === "badge" ? "none" : `6px solid ${brand.accentColor}`,
            borderRadius: 16,
            padding: "16px 24px",
            boxShadow: "0 14px 36px rgba(0,0,0,0.45)",
            maxWidth: 880,
          }}
        >
          {layer.title ? (
            <div
              style={{
                fontFamily: brand.fontFamily,
                fontSize: 36,
                fontWeight: 800,
                color: "#FFFFFF",
                lineHeight: 1.15,
              }}
            >
              {layer.title}
            </div>
          ) : null}
          {layer.subtitle ? (
            <div
              style={{
                marginTop: 6,
                fontFamily: brand.fontFamily,
                fontSize: 24,
                fontWeight: 600,
                color: "rgba(255,255,255,0.78)",
              }}
            >
              {layer.subtitle}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};
