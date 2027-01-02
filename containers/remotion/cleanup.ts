import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { isVideoFile } from "../../src/ffmpeg.js";
import { FFMPEG_TIMEOUT_MS, downloadToFile, readJson, sendJson } from "./validate.js";

export function probeMedia(filePath: string): { durationSec: number; width: number; height: number } {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height:format=duration",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8", timeout: FFMPEG_TIMEOUT_MS },
  );
  const parsed = JSON.parse(out) as {
    streams?: Array<{ width?: number; height?: number }>;
    format?: { duration?: string };
  };
  const stream = parsed.streams?.[0] ?? {};
  return {
    durationSec: Number.parseFloat(parsed.format?.duration ?? "0") || 0,
    width: stream.width ?? 0,
    height: stream.height ?? 0,
  };
}

export function probeDetailedMedia(filePath: string): {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
} {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,width,height,r_frame_rate:format=duration",
      "-of",
      "json",
      filePath,
    ],
    { encoding: "utf8", timeout: FFMPEG_TIMEOUT_MS },
  );
  const parsed = JSON.parse(out) as {
    streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string }>;
    format?: { duration?: string };
  };
  const vStream = parsed.streams?.find((s) => s.codec_type === "video") ?? {};
  const hasAudio = Boolean(parsed.streams?.some((s) => s.codec_type === "audio"));
  let fps = 30;
  if (vStream.r_frame_rate && vStream.r_frame_rate.includes("/")) {
    const [num, den] = vStream.r_frame_rate.split("/").map(Number);
    if (num > 0 && den > 0) fps = Number((num / den).toFixed(2));
  }
  return {
    durationSec: Number.parseFloat(parsed.format?.duration ?? "0") || 0,
    width: vStream.width ?? 0,
    height: vStream.height ?? 0,
    fps,
    hasAudio,
  };
}

export function detectBlackIntervals(filePath: string): Array<{ startSec: number; endSec: number }> {
  const proc = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      filePath,
      "-vf",
      "blackdetect=d=0.25:pix_th=0.10",
      "-an",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const stderr = proc.stderr ?? "";
  const intervals: Array<{ startSec: number; endSec: number }> = [];
  const re = /black_start:([\d.]+)\s+black_end:([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    intervals.push({
      startSec: Number.parseFloat(m[1]),
      endSec: Number.parseFloat(m[2]),
    });
  }
  return intervals;
}

export function measureAudioRmsDb(filePath: string): number | null {
  const proc = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", filePath, "-af", "volumedetect", "-vn", "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const stderr = proc.stderr ?? "";
  const match = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
  return match ? Number.parseFloat(match[1]) : null;
}

export async function handleInspect(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<{
    mediaUrl: string;
    authToken?: string;
    authOrigin?: string;
    fileName?: string;
  }>(req);
  const workDir = `/tmp/inspect-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  mkdirSync(workDir, { recursive: true });

  try {
    const ext = extname(body.fileName || new URL(body.mediaUrl).pathname) || ".mp4";
    const localFile = resolve(workDir, `input${ext}`);
    await downloadToFile(body.mediaUrl, localFile, body.authToken, body.authOrigin);

    const meta = probeMedia(localFile);
    const sheetPath = resolve(workDir, "sheet.png");

    if (isVideoFile(localFile)) {
      const fpsRate = meta.durationSec > 24 ? (24 / meta.durationSec).toFixed(3) : "1";
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-i",
          localFile,
          "-vf",
          `fps=${fpsRate},scale=270:-1,tile=4x6`,
          "-frames:v",
          "1",
          sheetPath,
        ],
        { stdio: "pipe" },
      );
    } else {
      execFileSync(
        "ffmpeg",
        ["-y", "-i", localFile, "-vf", "scale=540:-1", "-frames:v", "1", sheetPath],
        { stdio: "pipe" },
      );
    }

    const contactSheetBase64 = existsSync(sheetPath)
      ? readFileSync(sheetPath).toString("base64")
      : undefined;

    sendJson(res, 200, {
      ok: true,
      durationSec: Number(meta.durationSec.toFixed(2)),
      width: meta.width,
      height: meta.height,
      contactSheetBase64,
    });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      durationSec: 0,
      width: 0,
      height: 0,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
