import type { CropAnchor } from "../types.js";

export class ClipHygieneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClipHygieneError";
  }
}

export interface CleanInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface ClipHygieneAnalysis {
  totalDurationSec: number;
  hardCutsSec: number[];
  hazardIntervals: Array<{ startSec: number; endSec: number; reason: "dark_frame" | "flash_frame" }>;
  uncutCleanWindows: CleanInterval[];
  hazardFreeWindows: CleanInterval[];
  bestHeroTimestampSec: number;
}

export interface BgmMixOptions {
  src: string;
  volume: number;
  duckVolume: number;
  fadeOutSec: number;
}

export interface SfxMixItem {
  src: string;
  atSec: number;
  volume: number;
}

export interface LoudnormStats {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

export function subtractIntervals(
  totalDur: number,
  blocked: Array<{ startSec: number; endSec: number }>,
): CleanInterval[] {
  if (totalDur <= 0) return [];
  const sorted = [...blocked]
    .map((b) => ({ startSec: Math.max(0, b.startSec), endSec: Math.min(totalDur, b.endSec) }))
    .filter((b) => b.endSec > b.startSec)
    .sort((a, b) => a.startSec - b.startSec);

  const merged: Array<{ startSec: number; endSec: number }> = [];
  for (const iv of sorted) {
    const last = merged[merged.length - 1];
    if (last && iv.startSec <= last.endSec + 0.05) {
      last.endSec = Math.max(last.endSec, iv.endSec);
    } else {
      merged.push({ ...iv });
    }
  }

  const clean: CleanInterval[] = [];
  let cursor = 0;
  for (const b of merged) {
    if (b.startSec - cursor >= 0.3) {
      const startSec = Number(cursor.toFixed(3));
      const endSec = Number(b.startSec.toFixed(3));
      clean.push({ startSec, endSec, durationSec: Number((endSec - startSec).toFixed(3)) });
    }
    cursor = Math.max(cursor, b.endSec);
  }
  if (totalDur - cursor >= 0.3) {
    const startSec = Number(cursor.toFixed(3));
    const endSec = Number(totalDur.toFixed(3));
    clean.push({ startSec, endSec, durationSec: Number((endSec - startSec).toFixed(3)) });
  }
  return clean;
}

export function buildSafeScaleCropFilter(
  width: number,
  height: number,
  cropAnchor: CropAnchor = "center",
  safeZoom = 1,
): string {
  const z = Math.max(1, Math.min(1.15, safeZoom));
  const scaledW = Math.round(width * z);
  const scaledH = Math.round(height * z);
  const yExpr =
    cropAnchor === "bottom"
      ? "ih-oh"
      : cropAnchor === "top"
        ? "0"
        : "(ih-oh)/2";
  return `scale=${scaledW}:${scaledH}:force_original_aspect_ratio=increase,crop=${width}:${height}:(iw-ow)/2:${yExpr}`;
}
