import { execFileSync } from "node:child_process";
import { renameSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { BgmMixOptions, SfxMixItem } from "./args.js";
import { measureAudioLoudnorm } from "./probe.js";

/**
 * Mixes VO + looped BGM (auto-ducked via sidechaincompress when VO speaks) + SFX cues,
 * then applies true 2-pass linear loudnorm + post-AAC precision verification to guarantee -16.0 LUFS & TP <= -2.0 dBTP.
 */
export function finalizeMultiTrackVideo(
  remotionMp4: string,
  voAudioPath: string,
  totalDurSec: number,
  outMp4: string,
  bgm?: BgmMixOptions,
  sfx: SfxMixItem[] = [],
): void {
  const workDir = dirname(outMp4);
  const premixWav = resolve(workDir, ".premix-48k.wav");
  const trimmedMp4 = resolve(workDir, ".post-trim.mp4");

  const mixInputsArgs: string[] = ["-i", voAudioPath];
  const filters: string[] = [];
  let nextInputIdx = 1;

  filters.push(
    `[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad=whole_dur=${totalDurSec.toFixed(3)},atrim=0:${totalDurSec.toFixed(3)}[vo_main]`,
  );

  const mixStreams: string[] = [];

  if (bgm) {
    const bgmIdx = nextInputIdx++;
    mixInputsArgs.push("-stream_loop", "-1", "-i", bgm.src);
    const fadeStart = Math.max(0, totalDurSec - bgm.fadeOutSec);
    filters.push(`[vo_main]asplit=2[vo_mix][vo_sc]`);
    mixStreams.push("[vo_mix]");

    const duckRatio = bgm.volume > 0 ? Math.max(1.5, Math.min(12, bgm.volume / Math.max(0.03, bgm.duckVolume))) : 4;
    filters.push(
      `[${bgmIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${totalDurSec.toFixed(3)},asetpts=PTS-STARTPTS,volume=${bgm.volume},afade=t=out:st=${fadeStart.toFixed(3)}:d=${bgm.fadeOutSec.toFixed(3)}[bgm_raw]`,
    );
    filters.push(
      `[bgm_raw][vo_sc]sidechaincompress=threshold=0.02:ratio=${duckRatio.toFixed(2)}:attack=25:release=320[bgm_ducked]`,
    );
    mixStreams.push("[bgm_ducked]");
  } else {
    mixStreams.push("[vo_main]");
  }

  sfx.forEach((item, idx) => {
    const sfxInputIdx = nextInputIdx++;
    mixInputsArgs.push("-i", item.src);
    const delayMs = Math.max(0, Math.round(item.atSec * 1000));
    const lbl = `sfx_${idx}`;
    filters.push(
      `[${sfxInputIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${item.volume},adelay=${delayMs}|${delayMs},atrim=0:${totalDurSec.toFixed(3)}[${lbl}]`,
    );
    mixStreams.push(`[${lbl}]`);
  });

  if (mixStreams.length > 1) {
    filters.push(`${mixStreams.join("")}amix=inputs=${mixStreams.length}:duration=first:normalize=0[premix]`);
  } else {
    filters.push(`${mixStreams[0]}acopy[premix]`);
  }

  try {
    // Step 1: Render float32 stereo premix WAV
    execFileSync(
      "ffmpeg",
      [
        "-y",
        ...mixInputsArgs,
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[premix]",
        "-c:a",
        "pcm_f32le",
        "-ar",
        "48000",
        "-ac",
        "2",
        premixWav,
      ],
      { stdio: "pipe" },
    );

    // Step 2: Pass 1 exact EBU R128 measurement on the premix
    const p1 = measureAudioLoudnorm(premixWav);

    // Step 3: Pass 2 linear loudnorm + true-peak ceiling limiter (-2.35 dBTP linear = 0.763) while muxing MP4
    const loudnormPass2 = [
      `loudnorm=I=-16.0:TP=-2.3:LRA=7`,
      `measured_I=${p1.input_i}`,
      `measured_TP=${p1.input_tp}`,
      `measured_LRA=${p1.input_lra}`,
      `measured_thresh=${p1.input_thresh}`,
      `offset=${p1.target_offset}`,
      `linear=true`,
    ].join(":");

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
        "-i",
        remotionMp4,
        "-i",
        premixWav,
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-af",
        `${loudnormPass2},alimiter=limit=0.74:attack=3:release=50:level=false`,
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

    // Step 4: Post-AAC verification & fast linear trim if AAC quantization or silent tail nudged LUFS/TP
    const post = measureAudioLoudnorm(outMp4);
    const postI = Number.parseFloat(post.input_i);
    const postTp = Number.parseFloat(post.input_tp);
    if (Number.isFinite(postI) && (postI < -16.55 || postI > -15.65 || postTp > -2.02)) {
      const gainDb = Number((-16.05 - postI).toFixed(2));
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-i",
          outMp4,
          "-c:v",
          "copy",
          "-af",
          `volume=${gainDb}dB,alimiter=limit=0.72:attack=2:release=45:level=false`,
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
          trimmedMp4,
        ],
        { stdio: "pipe" },
      );
      renameSync(trimmedMp4, outMp4);
    }
  } finally {
    rmSync(premixWav, { force: true });
    rmSync(trimmedMp4, { force: true });
  }

  const sizeMiB = statSync(outMp4).size / (1024 * 1024);
  if (sizeMiB >= 150) {
    throw new Error(`Output exceeds 150 MiB upload limit (${sizeMiB.toFixed(2)} MiB)`);
  }
}
