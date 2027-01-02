import React from "react";
import { AbsoluteFill, Img, spring, useCurrentFrame, useVideoConfig } from "remotion";
import type { CropAnchor } from "../../types";
import { resolveMediaSrc } from "./mediaSrc";
import { WhatsAppIcon } from "./WhatsAppIcon";

function anchorToObjectPosition(anchor: CropAnchor = "center"): string {
  if (anchor === "bottom") return "center bottom";
  if (anchor === "top") return "center top";
  return "center center";
}

export const OutroCard: React.FC<{
  bgImageSrc: string;
  logoSrc: string;
  headline: string;
  ctaText: string;
  locationFooter?: string;
  primaryColor: string;
  fontFamily: string;
  cropAnchor?: CropAnchor;
  safeZoom?: number;
}> = ({
  bgImageSrc,
  logoSrc,
  headline,
  ctaText,
  locationFooter,
  primaryColor,
  fontFamily,
  cropAnchor = "center",
  safeZoom = 1,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const fadeIn = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 150 },
  });

  const objPos = anchorToObjectPosition(cropAnchor);
  const zoom = Math.max(1, safeZoom);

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
          objectPosition: objPos,
          transform: zoom > 1 ? `scale(${zoom})` : undefined,
          transformOrigin: objPos,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "linear-gradient(180deg, rgba(17,17,19,0.18) 0%, rgba(17,17,19,0.08) 40%, rgba(17,17,19,0.92) 70%, #111113 100%)",
        }}
      />
      {logoSrc ? (
        <div
          style={{
            position: "absolute",
            top: 108,
            left: 54,
            backgroundColor: "rgba(255, 255, 255, 0.96)",
            borderRadius: 12,
            padding: "10px 18px",
            boxShadow: "0 10px 26px rgba(0, 0, 0, 0.36)",
            display: "inline-flex",
            alignItems: "center",
          }}
        >
          <Img
            src={resolveMediaSrc(logoSrc)}
            style={{
              height: 44,
              width: "auto",
              display: "block",
            }}
          />
        </div>
      ) : null}
      <div
        style={{
          position: "absolute",
          left: 54,
          right: 54,
          bottom: 206,
          transform: `translateY(${(1 - fadeIn) * 26}px)`,
        }}
      >
        <div
          style={{
            fontFamily,
            fontSize: 60,
            fontWeight: 800,
            lineHeight: 1.1,
            letterSpacing: "-0.025em",
            color: "#FFFFFF",
            marginBottom: 32,
            textWrap: "balance",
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
            borderRadius: 14,
            padding: "22px 30px",
            fontFamily,
            fontSize: 30,
            fontWeight: 700,
            boxShadow: "0 14px 34px rgba(0, 0, 0, 0.44)",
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
              color: "rgba(255, 255, 255, 0.84)",
            }}
          >
            {locationFooter}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
