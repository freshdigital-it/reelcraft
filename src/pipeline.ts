import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import {
  buildBaseVideo,
  finalizeMultiTrackVideo,
  generateContactSheet,
  isVideoFile,
  probeDuration,
  trimNormalizeClip,
  type BgmMixOptions,
  type SfxMixItem,
} from "./ffmpeg.js";
import { prepareVoiceover } from "./elevenlabs.js";
import { verifyFinalOutput, type QcReport } from "./qc.js";
import type { BrandKit } from "./types.js";
import { resolveAssetPath, validateVideoSpec } from "./validator.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, "..");

export interface MaterializeOptions {
  assetUrlMap?: Record<string, string>;
  authToken?: string;
  authOrigin?: string;
}

export function isSameOriginUrl(targetUrl: string, trustedOrigin?: string): boolean {
  if (!trustedOrigin) return false;
  try {
    return new URL(targetUrl).origin === new URL(trustedOrigin).origin;
  } catch {
    return false;
  }
}

export async function materializeAsset(
  src: string,
  baseDir: string,
  destDir: string,
  targetBase: string,
  opts: MaterializeOptions = {},
): Promise<string> {
  const mapped = opts.assetUrlMap?.[src] ?? src;
  const resolved = resolveAssetPath(mapped, baseDir);
  if (resolved.startsWith("gdrive:") || resolved.startsWith("r2:")) {
    throw new Error(`Remote reference (${resolved}) must be resolved to HTTPS URL before render`);
  }
  if (resolved.startsWith("http://") || resolved.startsWith("https://")) {
    const ext = extname(new URL(resolved).pathname) || ".bin";
    const dest = resolve(destDir, `${targetBase}${ext}`);
    const headers: Record<string, string> = {};
    if (opts.authToken && isSameOriginUrl(resolved, opts.authOrigin)) {
      headers.Authorization = `Bearer ${opts.authToken}`;
    }
    const res = await fetch(resolved, { headers });
    if (!res.ok) throw new Error(`Failed downloading ${resolved}: ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
    return dest;
  }
  const ext = extname(resolved) || extname(basename(resolved));
  const dest = resolve(destDir, `${targetBase}${ext}`);
  copyFileSync(resolved, dest);
  return dest;
}

export interface PipelineResult {
  jobId: string;
  finalMp4: string;
  contactSheet: string;
  qcReport: QcReport;
  voAudioPath: string;
  voAlignmentPath: string;
  voMetaPath: string;
  voCacheHit: boolean;
}

export async function runRenderPipeline(
  specPath: string,
  opts: {
    concurrency?: number;
    onProgress?: (msg: string) => void;
    brandOverride?: BrandKit;
    workDir?: string;
    assetUrlMap?: Record<string, string>;
    authToken?: string;
    authOrigin?: string;
  } = {},
): Promise<PipelineResult> {
  const log = opts.onProgress ?? ((m: string) => console.log(m));
  const concurrency = opts.concurrency ?? 2;
  const matOpts: MaterializeOptions = {
    assetUrlMap: opts.assetUrlMap,
    authToken: opts.authToken,
    authOrigin: opts.authOrigin,
  };

  const { spec, brand, scenes, errors } = validateVideoSpec(specPath, REPO_ROOT, opts.brandOverride);
  if (errors.length > 0) {
    throw new Error(`Validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  }

  const jobDir = opts.workDir ?? resolve(REPO_ROOT, "jobs", spec.jobId);
  const assetsDir = resolve(jobDir, "assets");
  const publicDir = resolve(jobDir, "public");
  mkdirSync(assetsDir, { recursive: true });
  mkdirSync(publicDir, { recursive: true });

  const specDir = dirname(specPath);

  log("[1/5] Staging & normalizing media scenes...");
  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};

  if (spec.template === "SceneComposer") {
    for (const [i, sc] of scenes.entries()) {
      const entry: { primary?: string; secondary?: string } = {};
      if (sc.mediaSrc) {
        const localRaw = await materializeAsset(sc.mediaSrc, specDir, assetsDir, `scene-${i}-p`, matOpts);
        if (isVideoFile(localRaw)) {
          const normName = `scene-${i}-p.mp4`;
          trimNormalizeClip(
            localRaw,
            sc.clipStartSec ?? 0,
            sc.durationSec,
            spec.width,
            spec.height,
            spec.fps,
            resolve(publicDir, normName),
          );
          entry.primary = normName;
        } else {
          const staged = await materializeAsset(localRaw, specDir, publicDir, `scene-${i}-p`, matOpts);
          entry.primary = basename(staged);
        }
      }
      if (sc.secondarySrc) {
        const localRaw2 = await materializeAsset(sc.secondarySrc, specDir, assetsDir, `scene-${i}-s`, matOpts);
        if (isVideoFile(localRaw2)) {
          const normName2 = `scene-${i}-s.mp4`;
          trimNormalizeClip(
            localRaw2,
            sc.secondaryClipStartSec ?? 0,
            sc.durationSec,
            spec.width,
            spec.height,
            spec.fps,
            resolve(publicDir, normName2),
          );
          entry.secondary = normName2;
        } else {
          const staged2 = await materializeAsset(localRaw2, specDir, publicDir, `scene-${i}-s`, matOpts);
          entry.secondary = basename(staged2);
        }
      }
      sceneMediaMap[sc.id] = entry;
    }
  } else {
    const localClips = [];
    for (const [i, sc] of scenes.entries()) {
      if (!sc.mediaSrc) continue;
      const localSrc = await materializeAsset(sc.mediaSrc, specDir, assetsDir, `clip-${i}`, matOpts);
      localClips.push({ src: localSrc, startSec: sc.clipStartSec ?? 0, durationSec: sc.durationSec });
    }
    buildBaseVideo(localClips, spec.width, spec.height, spec.fps, resolve(publicDir, "base-video.mp4"));
  }

  const overlayMediaMap: Record<string, string> = {};
  for (const [i, ov] of spec.overlays.entries()) {
    if (ov.mediaSrc) {
      const staged = await materializeAsset(ov.mediaSrc, specDir, publicDir, `overlay-${i}`, matOpts);
      overlayMediaMap[ov.id] = basename(staged);
    }
  }

  const outroPath = await materializeAsset(spec.outro.bgImage, specDir, publicDir, "outro-bg", matOpts);
  const logoPath = await materializeAsset(brand.logoSrc, REPO_ROOT, publicDir, "brand-logo", matOpts);

  log("[2/5] Preparing Voiceover & word timestamps...");
  const voAudioPath = resolve(jobDir, "vo.mp3");
  const alignmentPath = resolve(jobDir, "vo-alignment.json");
  const voMetaPath = resolve(jobDir, "vo-meta.json");
  const resolvedVoSpec = spec.vo.audioSrc
    ? {
        ...spec,
        vo: {
          ...spec.vo,
          audioSrc: await materializeAsset(spec.vo.audioSrc, specDir, assetsDir, "vo-input", matOpts),
          alignmentJson: spec.vo.alignmentJson
            ? resolveAssetPath(spec.vo.alignmentJson, specDir)
            : undefined,
        },
      }
    : spec;

  const voResult = await prepareVoiceover(resolvedVoSpec, voAudioPath, alignmentPath);
  if (voResult.cacheHit) {
    log("  -> Reused cached VO & alignment (ElevenLabs skipped)");
  }
  const baseDurSec =
    spec.template === "SceneComposer"
      ? scenes.reduce((acc, s) => acc + s.durationSec, 0)
      : probeDuration(resolve(publicDir, "base-video.mp4"));
  const totalDurSec = baseDurSec + spec.outro.durationSec;

  if (voResult.durationSec > totalDurSec + 0.25) {
    throw new Error(
      `VO duration (${voResult.durationSec.toFixed(2)}s) exceeds video duration (${totalDurSec.toFixed(2)}s)`,
    );
  }

  log("[3/5] Bundling & rendering Remotion composition...");
  const bundleLocation = await bundle({
    entryPoint: resolve(REPO_ROOT, "src/remotion/index.ts"),
    publicDir,
  });

  const inputProps =
    spec.template === "SceneComposer"
      ? {
          scenes,
          sceneMediaMap,
          overlayMediaMap,
          outroBgSrc: basename(outroPath),
          logoSrc: basename(logoPath),
          brand,
          spec,
          chunks: voResult.chunks,
        }
      : {
          baseVideoSrc: "base-video.mp4",
          outroBgSrc: basename(outroPath),
          logoSrc: basename(logoPath),
          brand,
          spec,
          chunks: voResult.chunks,
          baseDurSec,
        };

  const chromeMode =
    process.env.REELCRAFT_CHROME_MODE === "chrome-for-testing"
      ? ("chrome-for-testing" as const)
      : undefined;
  const chromiumOptions = chromeMode ? { gl: "swiftshader" as const } : undefined;

  const composition = await selectComposition({
    serveUrl: bundleLocation,
    id: spec.template,
    inputProps,
    ...(chromeMode ? { chromeMode, chromiumOptions } : {}),
  });

  const remotionOut = resolve(jobDir, "remotion-silent.mp4");
  await renderMedia({
    composition,
    serveUrl: bundleLocation,
    codec: "h264",
    outputLocation: remotionOut,
    inputProps,
    concurrency,
    ...(chromeMode ? { chromeMode, chromiumOptions } : {}),
  });

  log("[4/5] Mixing multi-track audio (VO + BGM ducking + SFX) & normalizing (-16.0 LUFS)...");
  let bgmOpts: BgmMixOptions | undefined;
  if (spec.audio?.bgm) {
    const localBgm = await materializeAsset(spec.audio.bgm.src, specDir, assetsDir, "bgm", matOpts);
    bgmOpts = {
      src: localBgm,
      volume: spec.audio.bgm.volume,
      duckVolume: spec.audio.bgm.duckVolume,
      fadeOutSec: spec.audio.bgm.fadeOutSec,
    };
  }
  const sfxList: SfxMixItem[] = [];
  for (const [i, item] of (spec.audio?.sfx ?? []).entries()) {
    const localSfx = await materializeAsset(item.src, specDir, assetsDir, `sfx-${i}`, matOpts);
    sfxList.push({ src: localSfx, atSec: item.atSec, volume: item.volume });
  }

  const finalMp4 = resolve(jobDir, `${spec.jobId}.mp4`);
  finalizeMultiTrackVideo(remotionOut, voResult.audioPath, totalDurSec, finalMp4, bgmOpts, sfxList);

  log("[5/5] Running QC & generating 1 fps contact sheet...");
  const qcReport = verifyFinalOutput(finalMp4);
  const contactSheet = resolve(jobDir, `${spec.jobId}-contact-sheet.png`);
  generateContactSheet(finalMp4, contactSheet);

  const reportPath = resolve(jobDir, "qc-report.json");
  writeFileSync(reportPath, JSON.stringify({ ...qcReport, contactSheet }, null, 2));

  if (!qcReport.passed) {
    throw new Error(`QC failed: ${qcReport.reasons.join("; ")}`);
  }

  return {
    jobId: spec.jobId,
    finalMp4,
    contactSheet,
    qcReport,
    voAudioPath,
    voAlignmentPath: alignmentPath,
    voMetaPath,
    voCacheHit: voResult.cacheHit,
  };
}
