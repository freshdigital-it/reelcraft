import React from "react";
import { AbsoluteFill, Img, interpolate, OffthreadVideo, spring, useCurrentFrame, useRemotionEnvironment, useVideoConfig, Video } from "remotion";
import type { BrandKit, SceneSpec } from "../../types";
import { evaluateKeyframes } from "./keyframeEval";
import { resolveMediaSrc } from "./mediaSrc";

function isVideoSrc(src: string | undefined): boolean {
  if (!src) return false;
  return /\.(mp4|mov|m4v|webm)(\?.*)?$/i.test(src);
}

const MediaElement: React.FC<{ src: string; style?: React.CSSProperties }> = ({ src, style }) => {
  const { isRendering } = useRemotionEnvironment();
  const resolved = resolveMediaSrc(src);
  if (isVideoSrc(src)) {
    const VideoTag = isRendering ? OffthreadVideo : Video;
    return <VideoTag src={resolved} muted style={{ width: "100%", height: "100%", objectFit: "cover", ...style }} />;
  }
  return <Img src={resolved} style={{ width: "100%", height: "100%", objectFit: "cover", ...style }} />;
};

export const SceneBlock: React.FC<{
  scene: SceneSpec;
  resolvedMedia?: string;
  resolvedSecondary?: string;
  brand: BrandKit;
  isFirstScene?: boolean;
}> = ({ scene, resolvedMedia, resolvedSecondary, brand, isFirstScene = false }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const progress = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;

  const enterSpring = spring({
    frame: isFirstScene ? frame + 12 : frame,
    fps,
    config: { damping: 16, stiffness: 180 },
  });

  // Scene entrance transition (skip initial fade-from-0 on first scene so frame 0 is immediately visible)
  let transOpacity = 1;
  let transTransform = "";
  if (scene.transition === "fade" && !isFirstScene) {
    transOpacity = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: "clamp" });
  } else if (scene.transition === "slide-left" && !isFirstScene) {
    const tx = interpolate(enterSpring, [0, 1], [120, 0]);
    transTransform = `translateX(${tx}px)`;
  } else if (scene.transition === "zoom" && !isFirstScene) {
    const zs = interpolate(enterSpring, [0, 1], [1.08, 1]);
    transTransform = `scale(${zs})`;
  }

  const kf = evaluateKeyframes(scene.keyframes, progress);
  const media = resolvedMedia ?? scene.mediaSrc ?? "";
  const secondary = resolvedSecondary ?? scene.secondarySrc ?? "";

  const panScale =
    scene.type === "image-pan"
      ? scene.panDirection === "out"
        ? interpolate(progress, [0, 1], [1.14, 1.0])
        : interpolate(progress, [0, 1], [1.0, 1.14])
      : 1;
  const panTranslateX =
    scene.type === "image-pan" && (scene.panDirection === "left" || scene.panDirection === "right")
      ? interpolate(progress, [0, 1], scene.panDirection === "left" ? [24, -24] : [-24, 24])
      : 0;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: brand.backgroundColor,
        opacity: transOpacity * kf.opacity,
        transform: `${transTransform} translate(${kf.x}px, ${kf.y}px) scale(${kf.scale}) rotate(${kf.rotation}deg)`,
      }}
    >
      {(scene.type === "footage" || scene.type === "blender-3d") && media ? <MediaElement src={media} /> : null}

      {scene.type === "image-pan" && media ? (
        <MediaElement
          src={media}
          style={{
            transform: `scale(${panScale}) translateX(${panTranslateX}px)`,
          }}
        />
      ) : null}

      {scene.type === "split-screen" && media && secondary ? (
        <AbsoluteFill style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ flex: 1, overflow: "hidden", borderBottom: `4px solid ${brand.primaryColor}` }}>
            <MediaElement src={media} />
          </div>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <MediaElement src={secondary} />
          </div>
        </AbsoluteFill>
      ) : null}

      {scene.type === "before-after" && media && secondary ? (
        <AbsoluteFill>
          <MediaElement src={media} />
          <div
            style={{
              position: "absolute",
              inset: 0,
              clipPath: `inset(0 0 0 ${interpolate(progress, [0.15, 0.75], [100, 0], {
                extrapolateLeft: "clamp",
                extrapolateRight: "clamp",
              })}%)`,
            }}
          >
            <MediaElement src={secondary} />
          </div>
          <div
            style={{
              position: "absolute",
              top: 112,
              right: 54,
              backgroundColor: progress >= 0.45 ? brand.primaryColor : "rgba(17,17,19,0.82)",
              color: "#FFFFFF",
              fontFamily: brand.fontFamily,
              fontSize: 28,
              fontWeight: 800,
              padding: "12px 24px",
              borderRadius: 12,
            }}
          >
            {progress >= 0.45 ? "SESUDAH" : "SEBELUM"}
          </div>
        </AbsoluteFill>
      ) : null}

      {(scene.type === "motion-card" || scene.type === "kinetic-text") ? (
        <AbsoluteFill
          style={{
            background: `radial-gradient(circle at 20% 20%, ${brand.primaryColor}44 0%, ${brand.backgroundColor} 68%)`,
            justifyContent: "center",
            alignItems: "center",
            padding: "0 72px",
          }}
        >
          {media ? (
            <div style={{ position: "absolute", inset: 0, opacity: 0.22 }}>
              <MediaElement src={media} />
            </div>
          ) : null}
          <div
            style={{
              position: "relative",
              width: "100%",
              backgroundColor: scene.type === "motion-card" ? "rgba(22,22,26,0.9)" : "transparent",
              border: scene.type === "motion-card" ? `2px solid ${brand.accentColor}55` : "none",
              borderRadius: 28,
              padding: scene.type === "motion-card" ? "48px 42px" : 0,
              transform: `scale(${0.92 + 0.08 * enterSpring})`,
              boxShadow: scene.type === "motion-card" ? "0 24px 60px rgba(0,0,0,0.5)" : "none",
            }}
          >
            {scene.badge ? (
              <div
                style={{
                  display: "inline-block",
                  backgroundColor: brand.primaryColor,
                  color: "#FFFFFF",
                  fontFamily: brand.fontFamily,
                  fontSize: 28,
                  fontWeight: 800,
                  borderRadius: 12,
                  padding: "8px 20px",
                  marginBottom: 24,
                }}
              >
                {scene.badge}
              </div>
            ) : null}
            {scene.headline ? (
              <div
                style={{
                  fontFamily: brand.fontFamily,
                  fontSize: scene.type === "kinetic-text" ? 78 : 60,
                  fontWeight: 900,
                  lineHeight: 1.08,
                  letterSpacing: "-0.03em",
                  color: "#FFFFFF",
                }}
              >
                {scene.headline}
              </div>
            ) : null}
            {scene.body ? (
              <div
                style={{
                  marginTop: 22,
                  fontFamily: brand.fontFamily,
                  fontSize: 34,
                  fontWeight: 600,
                  lineHeight: 1.35,
                  color: "rgba(255,255,255,0.84)",
                }}
              >
                {scene.body}
              </div>
            ) : null}
          </div>
        </AbsoluteFill>
      ) : null}

      {/* Optional lower-third callout on footage / image scenes */}
      {scene.type !== "motion-card" && scene.type !== "kinetic-text" && (scene.headline || scene.badge) ? (
        <div
          style={{
            position: "absolute",
            left: 54,
            right: 54,
            top: isFirstScene ? 365 : 230,
            transform: `translateY(${(1 - enterSpring) * 24}px)`,
            opacity: enterSpring,
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 16,
              backgroundColor: "rgba(17,17,19,0.82)",
              borderLeft: `8px solid ${brand.accentColor}`,
              borderRadius: 16,
              padding: "16px 24px",
            }}
          >
            {scene.badge ? (
              <span
                style={{
                  backgroundColor: brand.primaryColor,
                  color: "#FFFFFF",
                  fontFamily: brand.fontFamily,
                  fontSize: 28,
                  fontWeight: 900,
                  padding: "6px 14px",
                  borderRadius: 10,
                }}
              >
                {scene.badge}
              </span>
            ) : null}
            {scene.headline ? (
              <span
                style={{
                  fontFamily: brand.fontFamily,
                  fontSize: 40,
                  fontWeight: 800,
                  color: "#FFFFFF",
                }}
              >
                {scene.headline}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
