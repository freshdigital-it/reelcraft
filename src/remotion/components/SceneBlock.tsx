import React from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  OffthreadVideo,
  spring,
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
  Video,
} from "remotion";
import type { BrandKit, CropAnchor, SceneSpec } from "../../types";
import { evaluateKeyframes } from "./keyframeEval";
import { resolveMediaSrc } from "./mediaSrc";

function isVideoSrc(src: string | undefined): boolean {
  if (!src) return false;
  return /\.(mp4|mov|m4v|webm)(\?.*)?$/i.test(src);
}

function anchorToObjectPosition(anchor: CropAnchor = "center"): string {
  if (anchor === "bottom") return "center bottom";
  if (anchor === "top") return "center top";
  return "center center";
}

const MediaElement: React.FC<{
  src: string;
  cropAnchor?: CropAnchor;
  safeZoom?: number;
  style?: React.CSSProperties;
}> = ({ src, cropAnchor = "center", safeZoom = 1, style }) => {
  const { isRendering } = useRemotionEnvironment();
  const resolved = resolveMediaSrc(src);
  const objPos = anchorToObjectPosition(cropAnchor);

  if (isVideoSrc(src)) {
    // Video segments are already normalized & safe-cropped by FFmpeg trimNormalizeClip
    const VideoTag = isRendering ? OffthreadVideo : Video;
    return (
      <VideoTag
        src={resolved}
        muted
        style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: objPos, ...style }}
      />
    );
  }

  return (
    <Img
      src={resolved}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        objectPosition: objPos,
        transform: safeZoom > 1 ? `scale(${safeZoom})` : undefined,
        transformOrigin: objPos,
        ...style,
      }}
    />
  );
};

export const SceneBlock: React.FC<{
  scene: SceneSpec;
  resolvedMedia?: string;
  resolvedSecondary?: string;
  brand: BrandKit;
  isFirstScene?: boolean;
  hasOpeningHook?: boolean;
  sceneStartFrame?: number;
  hookEndFrame?: number;
}> = ({
  scene,
  resolvedMedia,
  resolvedSecondary,
  brand,
  isFirstScene = false,
  hasOpeningHook = false,
  sceneStartFrame = 0,
  hookEndFrame = 0,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const progress = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;

  const enterSpring = spring({
    frame: isFirstScene ? frame + 12 : frame,
    fps,
    config: { damping: 16, stiffness: 180 },
  });

  let transOpacity = 1;
  let transTransform = "";
  if (scene.transition === "fade" && !isFirstScene) {
    transOpacity = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: "clamp" });
  } else if (scene.transition === "slide-left" && !isFirstScene) {
    const tx = interpolate(enterSpring, [0, 1], [96, 0]);
    transTransform = `translateX(${tx}px)`;
  } else if (scene.transition === "zoom" && !isFirstScene) {
    const zs = interpolate(enterSpring, [0, 1], [1.06, 1]);
    transTransform = `scale(${zs})`;
  }

  const kf = evaluateKeyframes(scene.keyframes, progress);
  const media = resolvedMedia ?? scene.mediaSrc ?? "";
  const secondary = resolvedSecondary ?? scene.secondarySrc ?? "";
  const baseZoom = Math.max(1, scene.safeZoom ?? 1);

  const panScale =
    scene.type === "image-pan"
      ? scene.panDirection === "out"
        ? interpolate(progress, [0, 1], [baseZoom * 1.12, baseZoom])
        : interpolate(progress, [0, 1], [baseZoom, baseZoom * 1.12])
      : baseZoom;
  const panTranslateX =
    scene.type === "image-pan" && (scene.panDirection === "left" || scene.panDirection === "right")
      ? interpolate(progress, [0, 1], scene.panDirection === "left" ? [20, -20] : [-20, 20])
      : 0;

  // Clean Footage-First callout visibility:
  // 1) Never overlap with HookCard on ANY scene while global frame <= hookEndFrame
  // 2) Appear briefly (~calloutDurationSec, default 2.2s) after hook clears, then fade out so footage breathes
  const globalFrame = sceneStartFrame + frame;
  const localWaitFrames = hasOpeningHook ? Math.max(0, hookEndFrame - sceneStartFrame + 2) : 0;
  const activeCalloutFrame = Math.max(0, frame - localWaitFrames);
  const calloutFrames = Math.min(
    Math.max(1, durationInFrames - localWaitFrames),
    Math.max(24, Math.round((scene.calloutDurationSec ?? 2.2) * fps)),
  );
  const calloutEnter = spring({
    frame: activeCalloutFrame,
    fps,
    config: { damping: 16, stiffness: 180 },
  });
  const calloutExit = interpolate(
    activeCalloutFrame,
    [Math.max(0, calloutFrames - 9), calloutFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const showCallout =
    scene.type !== "motion-card" &&
    scene.type !== "kinetic-text" &&
    !(isFirstScene && hasOpeningHook) &&
    (!hasOpeningHook || globalFrame > hookEndFrame) &&
    Boolean(scene.headline || scene.badge) &&
    activeCalloutFrame <= calloutFrames;

  const objPos = anchorToObjectPosition(scene.cropAnchor);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: brand.backgroundColor,
        opacity: transOpacity * kf.opacity,
        transform: `${transTransform} translate(${kf.x}px, ${kf.y}px) scale(${kf.scale}) rotate(${kf.rotation}deg)`,
      }}
    >
      {(scene.type === "footage" || scene.type === "blender-3d") && media ? (
        <MediaElement src={media} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
      ) : null}

      {scene.type === "image-pan" && media ? (
        <MediaElement
          src={media}
          cropAnchor={scene.cropAnchor}
          style={{
            transform: `scale(${panScale}) translateX(${panTranslateX}px)`,
            transformOrigin: objPos,
          }}
        />
      ) : null}

      {scene.type === "split-screen" && media && secondary ? (
        <AbsoluteFill style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ flex: 1, overflow: "hidden", borderBottom: `4px solid ${brand.primaryColor}` }}>
            <MediaElement src={media} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
          </div>
          <div style={{ flex: 1, overflow: "hidden" }}>
            <MediaElement src={secondary} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
          </div>
        </AbsoluteFill>
      ) : null}

      {scene.type === "before-after" && media && secondary ? (
        <AbsoluteFill>
          <MediaElement src={media} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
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
            <MediaElement src={secondary} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
          </div>
          <div
            style={{
              position: "absolute",
              top: 112,
              right: 54,
              backgroundColor: progress >= 0.45 ? brand.primaryColor : "rgba(15, 16, 19, 0.86)",
              color: "#FFFFFF",
              fontFamily: brand.fontFamily,
              fontSize: 26,
              fontWeight: 800,
              padding: "10px 22px",
              borderRadius: 12,
              boxShadow: "0 10px 24px rgba(0, 0, 0, 0.36)",
            }}
          >
            {progress >= 0.45 ? "SESUDAH" : "SEBELUM"}
          </div>
        </AbsoluteFill>
      ) : null}

      {scene.type === "motion-card" || scene.type === "kinetic-text" ? (
        <AbsoluteFill
          style={{
            background: `radial-gradient(circle at 20% 20%, ${brand.primaryColor}38 0%, ${brand.backgroundColor} 70%)`,
            justifyContent: "center",
            alignItems: "center",
            padding: "0 72px",
          }}
        >
          {media ? (
            <div style={{ position: "absolute", inset: 0, opacity: 0.24 }}>
              <MediaElement src={media} cropAnchor={scene.cropAnchor} safeZoom={baseZoom} />
            </div>
          ) : null}
          <div
            style={{
              position: "relative",
              width: "100%",
              backgroundColor: scene.type === "motion-card" ? "rgba(20, 21, 25, 0.92)" : "transparent",
              borderRadius: 16,
              padding: scene.type === "motion-card" ? "44px 40px" : 0,
              transform: `scale(${0.94 + 0.06 * enterSpring})`,
              boxShadow: scene.type === "motion-card" ? "0 20px 48px rgba(0, 0, 0, 0.48)" : "none",
            }}
          >
            {scene.badge ? (
              <div
                style={{
                  display: "inline-block",
                  backgroundColor: brand.primaryColor,
                  color: "#FFFFFF",
                  fontFamily: brand.fontFamily,
                  fontSize: 26,
                  fontWeight: 800,
                  borderRadius: 10,
                  padding: "8px 18px",
                  marginBottom: 20,
                }}
              >
                {scene.badge}
              </div>
            ) : null}
            {scene.headline ? (
              <div
                style={{
                  fontFamily: brand.fontFamily,
                  fontSize: scene.type === "kinetic-text" ? 74 : 58,
                  fontWeight: 900,
                  lineHeight: 1.1,
                  letterSpacing: "-0.025em",
                  color: "#FFFFFF",
                  textWrap: "balance",
                }}
              >
                {scene.headline}
              </div>
            ) : null}
            {scene.body && !(brand.visualPolicy?.forbidDarkMotionCards) ? (
              <div
                style={{
                  marginTop: 20,
                  fontFamily: brand.fontFamily,
                  fontSize: 32,
                  fontWeight: 600,
                  lineHeight: 1.4,
                  color: "rgba(255, 255, 255, 0.86)",
                }}
              >
                {scene.body}
              </div>
            ) : null}
          </div>
        </AbsoluteFill>
      ) : null}

      {showCallout ? (
        <div
          style={{
            position: "absolute",
            left: 54,
            right: 54,
            top: 214,
            transform: `translateY(${(1 - calloutEnter) * 18}px)`,
            opacity: Math.min(calloutEnter, calloutExit),
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 14,
              maxWidth: 900,
              backgroundColor: "rgba(15, 16, 19, 0.86)",
              borderRadius: 14,
              padding: "14px 22px",
              boxShadow: "0 12px 28px rgba(0, 0, 0, 0.4)",
            }}
          >
            {scene.badge ? (
              <span
                style={{
                  backgroundColor: brand.primaryColor,
                  color: "#FFFFFF",
                  fontFamily: brand.fontFamily,
                  fontSize: 25,
                  fontWeight: 800,
                  padding: "5px 12px",
                  borderRadius: 8,
                  flexShrink: 0,
                }}
              >
                {scene.badge}
              </span>
            ) : (
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: 999,
                  backgroundColor: brand.accentColor,
                  flexShrink: 0,
                }}
              />
            )}
            {scene.headline ? (
              <span
                style={{
                  fontFamily: brand.fontFamily,
                  fontSize: 36,
                  fontWeight: 800,
                  lineHeight: 1.18,
                  letterSpacing: "-0.02em",
                  color: "#FFFFFF",
                  textWrap: "balance",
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
