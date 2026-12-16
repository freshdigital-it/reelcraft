import React from "react";
import { AbsoluteFill, Img, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { resolveMediaSrc } from "./mediaSrc";
import { WhatsAppIcon } from "./WhatsAppIcon";

export const OutroCard: React.FC<{
  bgImageSrc: string;
  logoSrc: string;
  headline: string;
  ctaText: string;
  locationFooter?: string;
  primaryColor: string;
  fontFamily: string;
}> = ({
  bgImageSrc,
  logoSrc,
  headline,
  ctaText,
  locationFooter,
  primaryColor,
  fontFamily,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const fadeIn = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 140 },
  });

  return (
    <AbsoluteFill style={{ backgroundColor: "#111113", opacity: fadeIn }}>
      <Img
        src={resolveMediaSrc(bgImageSrc)}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "linear-gradient(180deg, rgba(17,17,19,0.25) 0%, rgba(17,17,19,0.12) 38%, rgba(17,17,19,0.94) 68%, #111113 100%)",
        }}
      />
      <Img
        src={resolveMediaSrc(logoSrc)}
        style={{
          position: "absolute",
          top: 120,
          left: 54,
          height: 66,
          borderRadius: 14,
          boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
        }}
      />
      <div
        style={{
          position: "absolute",
          left: 54,
          right: 54,
          bottom: 210,
          transform: `translateY(${(1 - fadeIn) * 32}px)`,
        }}
      >
        <div
          style={{
            fontFamily,
            fontSize: 64,
            fontWeight: 800,
            lineHeight: 1.08,
            letterSpacing: "-0.025em",
            color: "#FFFFFF",
            marginBottom: 36,
          }}
        >
          {headline}
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 16,
            backgroundColor: primaryColor,
            color: "#FFFFFF",
            borderRadius: 18,
            padding: "24px 32px",
            fontFamily,
            fontSize: 30,
            fontWeight: 700,
            boxShadow: `0 14px 36px ${primaryColor}66`,
          }}
        >
          <WhatsAppIcon size={34} />
          <span>{ctaText}</span>
        </div>
        {locationFooter ? (
          <div
            style={{
              textAlign: "center",
              marginTop: 22,
              fontFamily,
              fontSize: 24,
              fontWeight: 500,
              color: "rgba(255,255,255,0.72)",
            }}
          >
            {locationFooter}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
