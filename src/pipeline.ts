import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { renderBlenderAsset } from "./blender.js";
import { prepareVoiceover, type PrepareVoiceoverOptions } from "./elevenlabs.js";
import {
  buildBaseVideo,
  extractBestHeroFrame,
  finalizeMultiTrackVideo,
  generateContactSheet,
  isVideoFile,
  probeDuration,
  trimNormalizeClip,
  type BgmMixOptions,
  type SfxMixItem,
} from "./ffmpeg.js";
import { verifyFinalOutput, type QcReport, type VerifyFinalOutputOptions } from "./qc.js";
import { BlenderSpecSchema, type BrandKit } from "./types.js";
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
    const res = await fetch(resolved, { headers, signal: AbortSignal.timeout(120_000) });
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
    voOptions?: Omit<PrepareVoiceoverOptions, "brand">;
    visionCriticFn?: VerifyFinalOutputOptions["visionCriticFn"];
    visionAttestationPath?: string;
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

  // [1/5] Prepare Voiceover FIRST so beat-synced scene timings drive exact clip cuts (0% VO overflow into Outro)
  log("[1/5] Preparing Dual-Layer Voiceover, word timestamps & ASR Gate...");
  const voAudioPath = resolve(jobDir, "vo.mp3");
  const alignmentPath = resolve(jobDir, "vo-alignment.json");
  const voMetaPath = resolve(jobDir, "vo-meta.json");
  const resolvedVoSpec = spec.vo.audioSrc
    ? {
        ...spec,
        scenes,
        vo: {
          ...spec.vo,
          audioSrc: await materializeAsset(spec.vo.audioSrc, specDir, assetsDir, "vo-input", matOpts),
          alignmentJson: spec.vo.alignmentJson
            ? resolveAssetPath(spec.vo.alignmentJson, specDir)
            : undefined,
        },
      }
    : { ...spec, scenes };

  const voResult = await prepareVoiceover(resolvedVoSpec, voAudioPath, alignmentPath, {
    brand,
    ...opts.voOptions,
  });
  if (voResult.cacheHit) {
    log("  -> Reused cached VO & alignment");
  }

  // Apply beat-synced scene durations automatically when per-scene scenes[].voText is used
  if (voResult.sceneTimings.length === scenes.length) {
    for (let i = 0; i < scenes.length; i++) {
      scenes[i] = {
        ...scenes[i],
        durationSec: voResult.sceneTimings[i].recommendedDurationSec,
      };
    }
    log(
      `  -> Beat-synced ${scenes.length} scene cuts to single-take VO timestamps: [${scenes.map((s) => `${s.durationSec}s`).join(", ")}]`,
    );
  }

  const lastChunk = voResult.chunks[voResult.chunks.length - 1];
  const voSpokenEndSec = lastChunk
    ? lastChunk.words[lastChunk.words.length - 1]?.endSec ?? voResult.durationSec
    : voResult.durationSec;

  // [2/5] Stage & normalize media scenes with FFmpeg sub-shot hygiene + Smart Safe-Crop
  log("[2/5] Staging & normalizing media scenes (sub-shot hygiene & safe-crop)...");
  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};
  const stagedRawVideos: string[] = [];
  const stagedPhotos: string[] = [];

  if (spec.template === "SceneComposer") {
    for (const [i, sc] of scenes.entries()) {
      const entry: { primary?: string; secondary?: string } = {};
      if ((sc.type === "blender-3d" || sc.blender) && !sc.mediaSrc) {
        const bSpec = BlenderSpecSchema.parse({
          fps: spec.fps,
          width: spec.width,
          height: spec.height,
          ...(sc.blender ?? {}),
          durationSec: sc.durationSec,
        });
        const resolvedSceneBlendPath = bSpec.sceneSrc
          ? await materializeAsset(bSpec.sceneSrc, specDir, assetsDir, `scene-${i}-blend`, matOpts)
          : undefined;
        const resolvedModelPath = bSpec.modelSrc
          ? await materializeAsset(bSpec.modelSrc, specDir, assetsDir, `scene-${i}-model`, matOpts)
          : undefined;
        const resolvedScriptPath = bSpec.scriptSrc
          ? await materializeAsset(bSpec.scriptSrc, specDir, assetsDir, `scene-${i}-bscript`, matOpts)
          : undefined;
        log(`  -> Rendering Blender 3D scene ${sc.id} (${bSpec.engine}, ${bSpec.preset}, ${sc.durationSec}s)...`);
        const bOut = renderBlenderAsset({
          sceneId: sc.id,
          blender: bSpec,
          workDir: assetsDir,
          outPathBase: resolve(publicDir, `scene-${i}-p`),
          resolvedSceneBlendPath,
          resolvedModelPath,
          resolvedScriptPath,
          accentHex: brand.primaryColor,
        });
        entry.primary = basename(bOut.outputPath);
      } else if (sc.mediaSrc) {
        const localRaw = await materializeAsset(sc.mediaSrc, specDir, assetsDir, `scene-${i}-p`, matOpts);
        if (isVideoFile(localRaw)) {
          if (sc.type !== "blender-3d") stagedRawVideos.push(localRaw);
          const isAlphaWebm = /\.webm$/i.test(localRaw);
          if (isAlphaWebm) {
            const stagedWebm = await materializeAsset(localRaw, specDir, publicDir, `scene-${i}-p`, matOpts);
            entry.primary = basename(stagedWebm);
          } else {
            const normName = `scene-${i}-p.mp4`;
            const trimRes = trimNormalizeClip(
              localRaw,
              sc.clipStartSec ?? 0,
              sc.durationSec,
              spec.width,
              spec.height,
              spec.fps,
              resolve(publicDir, normName),
              {
                cropAnchor: sc.cropAnchor,
                safeZoom: sc.safeZoom,
                enforceHygiene: sc.type !== "blender-3d",
              },
            );
            if (trimRes.shifted) {
              log(
                `  -> Auto-shifted ${sc.id} clipStartSec ${(sc.clipStartSec ?? 0).toFixed(2)}s -> ${trimRes.appliedStartSec.toFixed(2)}s (avoided flash/dark/cut hazard)`,
              );
            }
            entry.primary = normName;
          }
        } else {
          if (sc.type !== "blender-3d") stagedPhotos.push(localRaw);
          const staged = await materializeAsset(localRaw, specDir, publicDir, `scene-${i}-p`, matOpts);
          entry.primary = basename(staged);
        }
      }
      if (sc.secondarySrc) {
        const localRaw2 = await materializeAsset(sc.secondarySrc, specDir, assetsDir, `scene-${i}-s`, matOpts);
        if (isVideoFile(localRaw2)) {
          stagedRawVideos.push(localRaw2);
          const normName2 = `scene-${i}-s.mp4`;
          trimNormalizeClip(
            localRaw2,
            sc.secondaryClipStartSec ?? 0,
            sc.durationSec,
            spec.width,
            spec.height,
            spec.fps,
            resolve(publicDir, normName2),
            {
              cropAnchor: sc.cropAnchor,
              safeZoom: sc.safeZoom,
              enforceHygiene: true,
            },
          );
          entry.secondary = normName2;
        } else {
          stagedPhotos.push(localRaw2);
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
      if (isVideoFile(localSrc)) stagedRawVideos.push(localSrc);
      localClips.push({ src: localSrc, startSec: sc.clipStartSec ?? 0, durationSec: sc.durationSec });
    }
    buildBaseVideo(localClips, spec.width, spec.height, spec.fps, resolve(publicDir, "base-video.mp4"));
  }

  const overlayMediaMap: Record<string, string> = {};
  for (const [i, ov] of spec.overlays.entries()) {
    if (ov.kind === "pip-3d" && ov.blender && !ov.mediaSrc) {
      const bSpec = BlenderSpecSchema.parse({
        ...ov.blender,
        fps: spec.fps,
        transparentBg: ov.blender.transparentBg ?? true,
        durationSec: ov.durationSec,
      });
      const resolvedSceneBlendPath = bSpec.sceneSrc
        ? await materializeAsset(bSpec.sceneSrc, specDir, assetsDir, `ov-${i}-blend`, matOpts)
        : undefined;
      const resolvedModelPath = bSpec.modelSrc
        ? await materializeAsset(bSpec.modelSrc, specDir, assetsDir, `ov-${i}-model`, matOpts)
        : undefined;
      const resolvedScriptPath = bSpec.scriptSrc
        ? await materializeAsset(bSpec.scriptSrc, specDir, assetsDir, `ov-${i}-bscript`, matOpts)
        : undefined;
      log(`  -> Rendering transparent Blender 3D overlay ${ov.id} (${bSpec.preset}, ${ov.durationSec}s)...`);
      const bOut = renderBlenderAsset({
        sceneId: ov.id,
        blender: bSpec,
        workDir: assetsDir,
        outPathBase: resolve(publicDir, `overlay-${i}`),
        resolvedSceneBlendPath,
        resolvedModelPath,
        resolvedScriptPath,
        accentHex: brand.primaryColor,
      });
      overlayMediaMap[ov.id] = basename(bOut.outputPath);
    } else if (ov.mediaSrc) {
      const staged = await materializeAsset(ov.mediaSrc, specDir, publicDir, `overlay-${i}`, matOpts);
      overlayMediaMap[ov.id] = basename(staged);
    }
  }

  let outroPath: string;
  let outroAlreadyPreCropped = false;
  if (spec.outro.bgImage && spec.outro.bgImage.trim().length > 0) {
    outroPath = await materializeAsset(spec.outro.bgImage, specDir, publicDir, "outro-bg", matOpts);
  } else if (stagedPhotos.length > 0) {
    outroPath = await materializeAsset(
      stagedPhotos[stagedPhotos.length - 1],
      specDir,
      publicDir,
      "outro-bg",
      matOpts,
    );
    log("  -> Reused same-subject still photo for Outro background");
  } else if (stagedRawVideos.length > 0) {
    const heroVideo = stagedRawVideos[stagedRawVideos.length - 1];
    outroPath = extractBestHeroFrame(heroVideo, resolve(publicDir, "outro-bg.jpg"), {
      width: spec.width,
      height: spec.height,
      cropAnchor: spec.outro.cropAnchor,
      safeZoom: spec.outro.safeZoom,
    });
    outroAlreadyPreCropped = true;
    log(`  -> Extracted clean hero still frame from same-subject video for Outro background`);
  } else {
    throw new Error("Unable to resolve Outro background visual");
  }

  const logoPath = await materializeAsset(brand.logoSrc, REPO_ROOT, publicDir, "brand-logo", matOpts);

  const baseDurSec =
    spec.template === "SceneComposer"
      ? Number(scenes.reduce((acc, s) => acc + s.durationSec, 0).toFixed(2))
      : probeDuration(resolve(publicDir, "base-video.mp4"));
  const totalDurSec = Number((baseDurSec + spec.outro.durationSec).toFixed(2));

  // Strict guard: VO speech MUST finish before OutroCard begins (no spillover into Outro!)
  if (voSpokenEndSec > baseDurSec + 0.15) {
    throw new Error(
      `VO speech end (${voSpokenEndSec.toFixed(2)}s) overflows scene footage duration (${baseDurSec.toFixed(2)}s) into Outro! Use scenes[].voText beat-sync, shorten VO, or add scene duration.`,
    );
  }

  log("[3/5] Bundling & rendering Remotion composition...");
  const bundleLocation = await bundle({
    entryPoint: resolve(REPO_ROOT, "src/remotion/index.ts"),
    publicDir,
  });

  const remotionSpec = outroAlreadyPreCropped
    ? { ...spec, outro: { ...spec.outro, cropAnchor: "center" as const, safeZoom: 1 } }
    : spec;

  const inputProps =
    remotionSpec.template === "SceneComposer"
      ? {
          scenes,
          sceneMediaMap,
          overlayMediaMap,
          outroBgSrc: basename(outroPath),
          logoSrc: basename(logoPath),
          brand,
          spec: remotionSpec,
          chunks: voResult.chunks,
        }
      : {
          baseVideoSrc: "base-video.mp4",
          outroBgSrc: basename(outroPath),
          logoSrc: basename(logoPath),
          brand,
          spec: remotionSpec,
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

  log("[4/5] Mixing multi-track audio (VO + BGM ducking + SFX) & 2-pass normalizing (-16.0 LUFS)...");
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
    const clampedAt = Math.min(Math.max(0, baseDurSec - 0.1), item.atSec);
    sfxList.push({ src: localSfx, atSec: clampedAt, volume: item.volume });
  }

  const finalMp4 = resolve(jobDir, `${spec.jobId}.mp4`);
  finalizeMultiTrackVideo(remotionOut, voResult.audioPath, totalDurSec, finalMp4, bgmOpts, sfxList);

  log("[5/5] Generating 1 fps contact sheet & running 2-Layer QC (Loudness + Frame Hygiene + Vision Critic)...");
  const contactSheet = resolve(jobDir, `${spec.jobId}-contact-sheet.png`);
  generateContactSheet(finalMp4, contactSheet);

  const qcReport = await verifyFinalOutput(finalMp4, {
    contactSheetPath: contactSheet,
    brand,
    spec,
    scenes,
    baseDurSec,
    voSpokenEndSec,
    voAsrReport: voResult.asrReport,
    visionCriticFn: opts.visionCriticFn,
    visionAttestationPath: opts.visionAttestationPath,
  });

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
