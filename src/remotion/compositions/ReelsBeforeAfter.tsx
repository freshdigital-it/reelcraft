import React from "react";
import { AbsoluteFill, OffthreadVideo, Sequence, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { DynamicSubtitle } from "../components/DynamicSubtitle";
import { HookCard } from "../components/HookCard";
import { LogoBadge } from "../components/LogoBadge";
import { resolveMediaSrc } from "../components/mediaSrc";
import { OutroCard } from "../components/OutroCard";
import type { ReelCompositionProps } from "./ReelsShowcase";

export const ReelsBeforeAfter: React.FC<ReelCompositionProps> = ({
  baseVideoSrc,
  outroBgSrc,
  logoSrc,
  brand,
  spec,
  chunks,
  baseDurSec,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const baseFrames = Math.round(baseDurSec * fps);
  const outroFrames = Math.round(spec.outro.durationSec * fps);
  const splitSec = spec.beforeAfter?.splitAtSec ?? baseDurSec / 2;
  const isAfter = frame / fps >= splitSec;
  const badgeLabel = isAfter
    ? (spec.beforeAfter?.afterLabel ?? "SESUDAH")
    : (spec.beforeAfter?.beforeLabel ?? "SEBELUM");

  const pop = spring({
    frame: Math.max(0, frame - (isAfter ? Math.round(splitSec * fps) : 0)),
    fps,
    config: { damping: 14, stiffness: 200 },
  });

  return (
    <AbsoluteFill style={{ backgroundColor: brand.backgroundColor }}>
      <Sequence from={0} durationInFrames={baseFrames}>
        <OffthreadVideo src={resolveMediaSrc(baseVideoSrc)} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        <LogoBadge logoSrc={logoSrc} />
        <div
          style={{
            position: "absolute",
            top: 112,
            right: 54,
            backgroundColor: isAfter ? brand.primaryColor : "rgba(17,17,19,0.82)",
            color: "#FFFFFF",
            fontFamily: brand.fontFamily,
            fontSize: 28,
            fontWeight: 800,
            letterSpacing: "0.04em",
            padding: "12px 24px",
            borderRadius: 12,
            transform: `scale(${0.88 + 0.12 * pop})`,
          }}
        >
          {badgeLabel}
        </div>
        <HookCard
          text={spec.hook.text}
          durationSec={spec.hook.durationSec}
          accentColor={brand.accentColor}
          fontFamily={brand.fontFamily}
        />
      </Sequence>

      <Sequence from={baseFrames} durationInFrames={outroFrames}>
        <OutroCard
          bgImageSrc={outroBgSrc}
          logoSrc={logoSrc}
          headline={spec.outro.headline}
          ctaText={spec.outro.ctaText ?? brand.whatsappCtaLabel}
          locationFooter={brand.locationFooter}
          primaryColor={brand.primaryColor}
          fontFamily={brand.fontFamily}
        />
      </Sequence>

      <DynamicSubtitle
        chunks={chunks}
        accentColor={spec.subtitle.highlightColor ?? brand.accentColor}
        fontFamily={brand.fontFamily}
        outroStartSec={baseDurSec}
      />
    </AbsoluteFill>
  );
};
