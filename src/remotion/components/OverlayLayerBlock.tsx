import React from "react";
import { Img, OffthreadVideo, spring, useCurrentFrame, useRemotionEnvironment, useVideoConfig, Video } from "remotion";
import type { BrandKit, OverlayLayer } from "../../types";
import { evaluateKeyframes } from "./keyframeEval";
import { resolveMediaSrc } from "./mediaSrc";

function isVideoMedia(src?: string): boolean {
  return Boolean(src && /\.(mp4|mov|m4v|webm)(\?.*)?$/i.test(src));
}

export const OverlayLayerBlock: React.FC<{
  layer: OverlayLayer;
  resolvedMedia?: string;
  brand: BrandKit;
}> = ({ layer, resolvedMedia, brand }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const progress = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;

  const enter = spring({ frame, fps, config: { damping: 16, stiffness: 200 } });
  const kf = evaluateKeyframes(layer.keyframes, progress, {
    x: layer.x,
    y: layer.y,
    scale: layer.scale,
    rotation: layer.rotation,
    opacity: 1,
  });

  const { isRendering } = useRemotionEnvironment();
  const media = resolvedMedia ?? layer.mediaSrc;
  const allowSubtitle = !(brand.visualPolicy?.forbidOverlaySubtitle ?? true);
  const VideoTag = isRendering ? OffthreadVideo : Video;

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        top: 520,
        opacity: enter * kf.opacity,
        transform: `translate(${kf.x}px, ${kf.y}px) scale(${kf.scale * (0.94 + 0.06 * enter)}) rotate(${kf.rotation}deg)`,
        transformOrigin: "center center",
        pointerEvents: "none",
      }}
    >
      {layer.kind === "pip-3d" && media ? (
        <div style={{ width: 460, height: 460 }}>
          {isVideoMedia(media) ? (
            <VideoTag
              src={resolveMediaSrc(media)}
              muted
              transparent
              style={{ width: "100%", height: "100%", objectFit: "contain" }}
            />
          ) : (
            <Img src={resolveMediaSrc(media)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
          )}
        </div>
      ) : layer.kind === "pip-image" && media ? (
        <div
          style={{
            width: 332,
            height: 332,
            borderRadius: 16,
            overflow: "hidden",
            boxShadow: "0 18px 42px rgba(0, 0, 0, 0.48)",
          }}
        >
          <Img src={resolveMediaSrc(media)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </div>
      ) : (
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 14,
            backgroundColor: layer.kind === "badge" ? brand.primaryColor : "rgba(15, 16, 19, 0.88)",
            borderRadius: 14,
            padding: "14px 22px",
            boxShadow: "0 12px 30px rgba(0, 0, 0, 0.42)",
            maxWidth: 880,
          }}
        >
          {layer.kind !== "badge" ? (
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 999,
                backgroundColor: brand.accentColor,
                flexShrink: 0,
              }}
            />
          ) : null}
          <div>
            {layer.title ? (
              <div
                style={{
                  fontFamily: brand.fontFamily,
                  fontSize: 34,
                  fontWeight: 800,
                  color: "#FFFFFF",
                  lineHeight: 1.18,
                  letterSpacing: "-0.02em",
                  textWrap: "balance",
                }}
              >
                {layer.title}
              </div>
            ) : null}
            {allowSubtitle && layer.subtitle ? (
              <div
                style={{
                  marginTop: 6,
                  fontFamily: brand.fontFamily,
                  fontSize: 24,
                  fontWeight: 600,
                  color: "rgba(255, 255, 255, 0.84)",
                }}
              >
                {layer.subtitle}
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};
