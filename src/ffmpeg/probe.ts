import { execFileSync, spawnSync } from "node:child_process";
import {
  ClipHygieneError,
  subtractIntervals,
  type CleanInterval,
  type ClipHygieneAnalysis,
  type LoudnormStats,
} from "./args.js";

export function probeDuration(filePath: string): number {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ],
    { encoding: "utf8" },
  ).trim();
  const dur = Number.parseFloat(out);
  if (!Number.isFinite(dur) || dur <= 0) {
    throw new Error(`Invalid duration from ffprobe for ${filePath}: ${out}`);
  }
  return dur;
}

export function isVideoFile(filePath: string): boolean {
  return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(filePath);
}

/**
 * Fast downscaled FFmpeg pass to detect dark/logo frames (YAVG < 24), blown-out flash transitions (YAVG > 208),
 * and internal jump-cuts (scdet >= 22), plus optimal hero-frame timestamp.
 */
export function probeClipHygiene(src: string): ClipHygieneAnalysis {
  const totalDurationSec = probeDuration(src);
  const res = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      src,
      "-vf",
      "scale=160:-2,scdet=t=22,signalstats,metadata=print:file=-",
      "-an",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );

  if (res.error || res.status !== 0) {
    throw new Error(`FFmpeg clip hygiene analysis failed for ${src}: ${res.error?.message ?? res.stderr ?? res.status}`);
  }

  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  const lines = combined.split(/\r?\n/);

  let curT = 0;
  let yavgSamples = 0;
  const hardCutsSec: number[] = [];
  const hazardIntervals: Array<{ startSec: number; endSec: number; reason: "dark_frame" | "flash_frame" }> = [];
  let bestHeroTimestampSec = Number((totalDurationSec * 0.5).toFixed(2));
  let bestHeroScore = -Infinity;

  for (const line of lines) {
    const ptsMatch = line.match(/pts_time:([0-9.]+)/);
    if (ptsMatch) {
      curT = Number.parseFloat(ptsMatch[1]);
    }
    const scdMatch = line.match(/lavfi\.scd\.time=([0-9.]+)/);
    if (scdMatch) {
      const cutT = Number.parseFloat(scdMatch[1]);
      if (cutT > 0.12 && cutT < totalDurationSec - 0.12) {
        hardCutsSec.push(Number(cutT.toFixed(3)));
      }
    }
    const yavgMatch = line.match(/lavfi\.signalstats\.YAVG=([0-9.]+)/);
    if (yavgMatch) {
      yavgSamples += 1;
      const yavg = Number.parseFloat(yavgMatch[1]);
      if (yavg < 24) {
        hazardIntervals.push({
          startSec: Math.max(0, curT - 0.08),
          endSec: Math.min(totalDurationSec, curT + 0.1),
          reason: "dark_frame",
        });
      } else if (yavg > 208) {
        hazardIntervals.push({
          startSec: Math.max(0, curT - 0.12),
          endSec: Math.min(totalDurationSec, curT + 0.14),
          reason: "flash_frame",
        });
      } else if (curT >= totalDurationSec * 0.15 && curT <= totalDurationSec * 0.88) {
        // Favor balanced studio exposure (~105 YAVG) away from clip edges
        const exposureScore = 100 - Math.abs(yavg - 105);
        if (exposureScore > bestHeroScore) {
          bestHeroScore = exposureScore;
          bestHeroTimestampSec = Number(curT.toFixed(3));
        }
      }
    }
  }

  if (yavgSamples === 0) {
    throw new Error(`FFmpeg clip hygiene decoded 0 video frames for ${src}`);
  }

  const hazardFreeWindows = subtractIntervals(totalDurationSec, hazardIntervals);
  const cutBarriers = [
    ...hazardIntervals,
    ...hardCutsSec.map((t) => ({ startSec: Math.max(0, t - 0.06), endSec: Math.min(totalDurationSec, t + 0.06) })),
  ];
  const uncutCleanWindows = subtractIntervals(totalDurationSec, cutBarriers);

  return {
    totalDurationSec,
    hardCutsSec,
    hazardIntervals,
    uncutCleanWindows,
    hazardFreeWindows,
    bestHeroTimestampSec,
  };
}

/**
 * Selects a clean [startSec, startSec + durationSec] window free of flash/dark frames (and internal cuts where possible).
 * Shifts clipStartSec automatically to the nearest clean window; throws ClipHygieneError (Hard-Reject) if none fits.
 */
export function selectCleanClipWindow(
  hygiene: ClipHygieneAnalysis,
  requestedStartSec: number,
  durationSec: number,
  srcLabel: string,
  allowInternalCuts = false,
): { startSec: number; shifted: boolean; usedUncutWindow: boolean } {
  const pickFrom = (windows: CleanInterval[]): { startSec: number; shifted: boolean } | null => {
    const viable = windows.filter((w) => w.durationSec + 0.03 >= durationSec);
    if (viable.length === 0) return null;

    // 1. Check if requested [start, start + dur] already fits cleanly inside one window
    for (const w of viable) {
      if (requestedStartSec >= w.startSec - 0.02 && requestedStartSec + durationSec <= w.endSec + 0.03) {
        const clamped = Math.max(w.startSec, Math.min(requestedStartSec, w.endSec - durationSec));
        return { startSec: Number(clamped.toFixed(3)), shifted: Math.abs(clamped - requestedStartSec) > 0.05 };
      }
    }

    // 2. Otherwise shift to nearest viable clean window
    let bestStart = viable[0].startSec;
    let bestDist = Infinity;
    for (const w of viable) {
      const candidate =
        requestedStartSec < w.startSec
          ? w.startSec
          : Math.max(w.startSec, w.endSec - durationSec);
      const dist = Math.abs(candidate - requestedStartSec);
      if (dist < bestDist) {
        bestDist = dist;
        bestStart = candidate;
      }
    }
    return { startSec: Number(bestStart.toFixed(3)), shifted: true };
  };

  // Prefer single continuous shot with zero internal jump cuts / whip-pans
  const uncut = pickFrom(hygiene.uncutCleanWindows);
  if (uncut) {
    return { ...uncut, usedUncutWindow: true };
  }

  if (allowInternalCuts) {
    const hazardFree = pickFrom(hygiene.hazardFreeWindows);
    if (hazardFree) {
      return { ...hazardFree, usedUncutWindow: false };
    }
  }

  const maxUncut = Math.max(0, ...hygiene.uncutCleanWindows.map((w) => w.durationSec));
  const maxHazardFree = Math.max(0, ...hygiene.hazardFreeWindows.map((w) => w.durationSec));
  throw new ClipHygieneError(
    `Clip hygiene Hard-Reject on "${srcLabel}": needs ${durationSec.toFixed(2)}s continuous clean shot (free of internal cuts/whip-pans/flash/dark frames), but longest uncut clean shot is ${maxUncut.toFixed(2)}s (hazard-free=${maxHazardFree.toFixed(2)}s, total=${hygiene.totalDurationSec.toFixed(2)}s). Condense VO or choose an unedited raw camera clip.`,
  );
}

export function measureAudioLoudnorm(mediaPath: string): LoudnormStats {
  const res = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      mediaPath,
      "-af",
      "loudnorm=I=-16.0:TP=-2.2:LRA=7:print_format=json",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );
  const stderr = res.stderr || "";
  const match = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!match) {
    throw new Error(`Unable to parse loudnorm stats for ${mediaPath}`);
  }
  return JSON.parse(match[0]) as LoudnormStats;
}
