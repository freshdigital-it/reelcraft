import React from "react";
import { Img } from "remotion";
import { resolveMediaSrc } from "./mediaSrc";

export const LogoBadge: React.FC<{ logoSrc: string }> = ({ logoSrc }) => {
  if (!logoSrc) return null;
  return (
    <div
      style={{
        position: "absolute",
        top: 108,
        left: 54,
        backgroundColor: "rgba(255, 255, 255, 0.96)",
        borderRadius: 12,
        padding: "10px 18px",
        boxShadow: "0 10px 26px rgba(0, 0, 0, 0.34)",
        display: "inline-flex",
        alignItems: "center",
        pointerEvents: "none",
      }}
    >
      <Img
        src={resolveMediaSrc(logoSrc)}
        style={{
          height: 42,
          width: "auto",
          display: "block",
        }}
      />
    </div>
  );
};
