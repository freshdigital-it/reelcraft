import React from "react";
import { Img } from "remotion";
import { resolveMediaSrc } from "./mediaSrc";

export const LogoBadge: React.FC<{ logoSrc: string }> = ({ logoSrc }) => (
  <div
    style={{
      position: "absolute",
      top: 110,
      left: 54,
      pointerEvents: "none",
    }}
  >
    <Img
      src={resolveMediaSrc(logoSrc)}
      style={{
        height: 64,
        borderRadius: 14,
        boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
      }}
    />
  </div>
);
