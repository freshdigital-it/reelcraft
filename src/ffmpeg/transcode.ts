import { execFileSync } from "node:child_process";
import type { z } from "zod";
import { ClipSchema, type CropAnchor } from "../types.js";
import { buildSafeScaleCropFilter, type ClipHygieneAnalysis } from "./args.js";
import { probeClipHygiene, probeDuration, selectCleanClipWindow } from "./probe.js";

type Clip = z.infer<typeof ClipSchema>;

/**
 * Extracts sharpest/cleanest hero still frame from a subject's video clip when no dedicated outro JPG exists.
 */
export function extractBestHeroFrame(
  videoSrc: string,
  outJpgPath: string,
  opts: {
    width?: number;
    height?: number;
    cropAnchor?: CropAnchor;
    safeZoom?: number;
    hygiene?: ClipHygieneAnalysis;
  } = {},
): string {
  const width = opts.width ?? 1080;
  const height = opts.height ?? 1920;
  const hygiene = opts.hygiene ?? probeClipHygiene(videoSrc);
  const ts = hygiene.bestHeroTimestampSec;
  const vf = `${buildSafeScaleCropFilter(width, height, opts.cropAnchor ?? "center", opts.safeZoom ?? 1)},setsar=1`;

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-ss",
      String(ts),
      "-i",
      videoSrc,
      "-vf",
      vf,
      "-frames:v",
      "1",
      "-q:v",
      "2",
      outJpgPath,
    ],
    { stdio: "pipe" },
  );
  return outJpgPath;
}

/**
 * Normalizes one camera clip segment into 9:16 bt709 H.264 mp4 with automatic sub-shot hygiene & Smart Safe-Crop.
 */
export function trimNormalizeClip(
  src: string,
  startSec: number,
  durationSec: number,
  width: number,
  height: number,
  fps: number,
  outPath: string,
  opts: {
    cropAnchor?: CropAnchor;
    safeZoom?: number;
    enforceHygiene?: boolean;
  } = {},
): { appliedStartSec: number; shifted: boolean } {
  let appliedStartSec = startSec;
  let shifted = false;

  if (opts.enforceHygiene ?? true) {
    const hygiene = probeClipHygiene(src);
    const chosen = selectCleanClipWindow(hygiene, startSec, durationSec, src);
    appliedStartSec = chosen.startSec;
    shifted = chosen.shifted;
  }

  const cropVf = buildSafeScaleCropFilter(width, height, opts.cropAnchor ?? "center", opts.safeZoom ?? 1);

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-ss",
      String(appliedStartSec),
      "-t",
      String(durationSec),
      "-i",
      src,
      "-vf",
      `${cropVf},fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-an",
      outPath,
    ],
    { stdio: "inherit" },
  );

  return { appliedStartSec, shifted };
}

/**
 * Legacy helper for v1 single-video base concat.
 */
export function buildBaseVideo(
  clips: Clip[],
  width: number,
  height: number,
  fps: number,
  outPath: string,
): void {
  const inputs: string[] = [];
  const filters: string[] = [];
  const vLabels: string[] = [];

  clips.forEach((clip, i) => {
    inputs.push("-ss", String(clip.startSec), "-t", String(clip.durationSec), "-i", clip.src);
    const label = `v${i}`;
    filters.push(
      `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[${label}]`,
    );
    vLabels.push(`[${label}]`);
  });

  filters.push(`${vLabels.join("")}concat=n=${clips.length}:v=1:a=0[vout]`);

  execFileSync(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[vout]",
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-an",
      outPath,
    ],
    { stdio: "inherit" },
  );
}

export function generateContactSheet(mp4Path: string, outPng: string): void {
  const dur = probeDuration(mp4Path);
  const frames = Math.max(1, Math.ceil(dur));
  const cols = 5;
  const rows = Math.ceil(frames / cols);

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      mp4Path,
      "-vf",
      `fps=1,scale=324:-1,tile=${cols}x${rows}:padding=8:color=111113`,
      "-frames:v",
      "1",
      outPng,
    ],
    { stdio: "inherit" },
  );
}
