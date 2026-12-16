import React from "react";
import { AbsoluteFill, OffthreadVideo, Sequence, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { DynamicSubtitle } from "../components/DynamicSubtitle";
import { HookCard } from "../components/HookCard";
import { LogoBadge } from "../components/LogoBadge";
import { resolveMediaSrc } from "../components/mediaSrc";
import { OutroCard } from "../components/OutroCard";
import type { ReelCompositionProps } from "./ReelsShowcase";

const ListCallout: React.FC<{
  number: string;
  title: string;
  accentColor: string;
  fontFamily: string;
}> = ({ number, title, accentColor, fontFamily }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 15, stiffness: 200 } });

  return (
    <div
      style={{
        position: "absolute",
        left: 54,
        right: 54,
        top: 230,
        display: "flex",
        alignItems: "center",
        gap: 18,
        backgroundColor: "rgba(17,17,19,0.84)",
        borderRadius: 16,
        padding: "18px 24px",
        opacity: enter,
        transform: `translateX(${(1 - enter) * -32}px)`,
      }}
    >
      <div
        style={{
          backgroundColor: accentColor,
          color: "#FFFFFF",
          fontFamily,
          fontSize: 36,
          fontWeight: 900,
          borderRadius: 12,
          padding: "8px 18px",
        }}
      >
        {number}
      </div>
      <div
        style={{
          color: "#FFFFFF",
          fontFamily,
          fontSize: 40,
          fontWeight: 800,
          lineHeight: 1.15,
        }}
      >
        {title}
      </div>
    </div>
  );
};

export const ReelsListicle: React.FC<ReelCompositionProps> = ({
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
        {(spec.listItems ?? []).map((item, idx) => (
          <Sequence
            key={`${idx}-${item.number}`}
            from={Math.round(item.startSec * fps)}
            durationInFrames={Math.round(item.durationSec * fps)}
          >
            <ListCallout
              number={item.number}
              title={item.title}
              accentColor={brand.accentColor}
              fontFamily={brand.fontFamily}
            />
          </Sequence>
        ))}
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
