import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { probeDuration } from "./ffmpeg.js";

export interface QcReport {
  file: string;
  durationSec: number;
  sizeMiB: number;
  integratedLufs: number;
  truePeakDb: number;
  passed: boolean;
  reasons: string[];
}

export function verifyFinalOutput(mp4Path: string): QcReport {
  const sizeMiB = Number((statSync(mp4Path).size / (1024 * 1024)).toFixed(2));
  const durationSec = Number(probeDuration(mp4Path).toFixed(2));

  const res = spawnSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-i",
      mp4Path,
      "-af",
      "loudnorm=I=-16.0:TP=-2.0:LRA=7:print_format=json",
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8" },
  );

  const stderr = res.stderr || "";
  const jsonMatch = stderr.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!jsonMatch) {
    throw new Error(`Unable to parse loudnorm QC output for ${mp4Path}`);
  }
  const metrics = JSON.parse(jsonMatch[0]) as { input_i: string; input_tp: string };
  const integratedLufs = Number.parseFloat(metrics.input_i);
  const truePeakDb = Number.parseFloat(metrics.input_tp);

  const reasons: string[] = [];
  if (sizeMiB >= 150) reasons.push(`File size ${sizeMiB} MiB >= 150 MiB`);
  if (integratedLufs < -16.8 || integratedLufs > -15.5) {
    reasons.push(`Loudness ${integratedLufs} LUFS outside [-16.8, -15.5]`);
  }
  if (truePeakDb > -2.0) {
    reasons.push(`True Peak ${truePeakDb} dBTP > -2.0 dBTP`);
  }

  return {
    file: mp4Path,
    durationSec,
    sizeMiB,
    integratedLufs,
    truePeakDb,
    passed: reasons.length === 0,
    reasons,
  };
}
