import React from "react";
import { AbsoluteFill, OffthreadVideo, Sequence, useVideoConfig } from "remotion";
import type { BrandKit, SubtitleChunk, VideoSpec } from "../../types";
import { DynamicSubtitle } from "../components/DynamicSubtitle";
import { HookCard } from "../components/HookCard";
import { LogoBadge } from "../components/LogoBadge";
import { resolveMediaSrc } from "../components/mediaSrc";
import { OutroCard } from "../components/OutroCard";

export interface ReelCompositionProps {
  baseVideoSrc: string;
  outroBgSrc: string;
  logoSrc: string;
  brand: BrandKit;
  spec: VideoSpec;
  chunks: SubtitleChunk[];
  baseDurSec: number;
}

export const ReelsShowcase: React.FC<ReelCompositionProps> = ({
  baseVideoSrc,
  outroBgSrc,
  logoSrc,
  brand,
  spec,
  chunks,
  baseDurSec,
}) => {
  const { fps } = useVideoConfig();
  const baseFrames = Math.round(baseDurSec * fps);
  const outroFrames = Math.round(spec.outro.durationSec * fps);

  return (
    <AbsoluteFill style={{ backgroundColor: brand.backgroundColor }}>
      <Sequence from={0} durationInFrames={baseFrames}>
        <OffthreadVideo src={resolveMediaSrc(baseVideoSrc)} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        <LogoBadge logoSrc={logoSrc} />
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
