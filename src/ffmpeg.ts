import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { ClipSchema } from "./types.js";
import type { z } from "zod";

type Clip = z.infer<typeof ClipSchema>;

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
 * Normalizes one camera clip segment into 9:16 bt709 H.264 mp4 for fast Remotion OffthreadVideo playback.
 */
export function trimNormalizeClip(
  src: string,
  startSec: number,
  durationSec: number,
  width: number,
  height: number,
  fps: number,
  outPath: string,
): void {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-ss",
      String(startSec),
      "-t",
      String(durationSec),
      "-i",
      src,
      "-vf",
      `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS`,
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

/**
 * Mixes VO + looped BGM (auto-ducked via sidechaincompress when VO speaks) + SFX cues,
 * then normalizes final stereo track to -16.0 LUFS post-AAC.
 */
export function finalizeMultiTrackVideo(
  remotionMp4: string,
  voAudioPath: string,
  totalDurSec: number,
  outMp4: string,
  bgm?: BgmMixOptions,
  sfx: SfxMixItem[] = [],
): void {
  const inputs: string[] = ["-i", remotionMp4, "-i", voAudioPath];
  const filters: string[] = [];
  let nextInputIdx = 2;

  // Input 1 = VO padded to full video duration
  filters.push(
    `[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${totalDurSec.toFixed(3)}[vo_main]`,
  );

  const mixInputs: string[] = [];

  if (bgm) {
    const bgmIdx = nextInputIdx++;
    inputs.push("-stream_loop", "-1", "-i", bgm.src);
    const fadeStart = Math.max(0, totalDurSec - bgm.fadeOutSec);
    // Split VO so one copy acts as sidechain trigger for ducking BGM
    filters.push(`[vo_main]asplit=2[vo_mix][vo_sc]`);
    mixInputs.push("[vo_mix]");

    const duckRatio = bgm.volume > 0 ? Math.max(1.5, Math.min(12, bgm.volume / Math.max(0.03, bgm.duckVolume))) : 4;
    filters.push(
      `[${bgmIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${totalDurSec.toFixed(3)},asetpts=PTS-STARTPTS,volume=${bgm.volume},afade=t=out:st=${fadeStart.toFixed(3)}:d=${bgm.fadeOutSec.toFixed(3)}[bgm_raw]`,
    );
    filters.push(
      `[bgm_raw][vo_sc]sidechaincompress=threshold=0.02:ratio=${duckRatio.toFixed(2)}:attack=25:release=320[bgm_ducked]`,
    );
    mixInputs.push("[bgm_ducked]");
  } else {
    mixInputs.push("[vo_main]");
  }

  sfx.forEach((item, idx) => {
    const sfxInputIdx = nextInputIdx++;
    inputs.push("-i", item.src);
    const delayMs = Math.max(0, Math.round(item.atSec * 1000));
    const lbl = `sfx_${idx}`;
    filters.push(
      `[${sfxInputIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${item.volume},adelay=${delayMs}|${delayMs}[${lbl}]`,
    );
    mixInputs.push(`[${lbl}]`);
  });

  if (mixInputs.length > 1) {
    filters.push(
      `${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:normalize=0,loudnorm=I=-16.0:TP=-2.2:LRA=7[aout]`,
    );
  } else {
    filters.push(`${mixInputs[0]}loudnorm=I=-16.0:TP=-2.2:LRA=7[aout]`);
  }

  const remotionMiB = statSync(remotionMp4).size / (1024 * 1024);
  const videoCodecArgs =
    remotionMiB > 145
      ? [
          "-c:v",
          "libx264",
          "-preset",
          "fast",
          "-profile:v",
          "high",
          "-crf",
          "18",
          "-maxrate",
          "20000k",
          "-bufsize",
          "40000k",
          "-pix_fmt",
          "yuv420p",
          "-colorspace",
          "bt709",
          "-color_primaries",
          "bt709",
          "-color_trc",
          "bt709",
        ]
      : ["-c:v", "copy"];

  execFileSync(
    "ffmpeg",
    [
      "-y",
      ...inputs,
      "-filter_complex",
      filters.join(";"),
      "-map",
      "0:v",
      "-map",
      "[aout]",
      ...videoCodecArgs,
      "-c:a",
      "aac",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      "-shortest",
      outMp4,
    ],
    { stdio: "inherit" },
  );

  const sizeMiB = statSync(outMp4).size / (1024 * 1024);
  if (sizeMiB >= 150) {
    throw new Error(`Output exceeds 150 MiB upload limit (${sizeMiB.toFixed(2)} MiB)`);
  }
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
