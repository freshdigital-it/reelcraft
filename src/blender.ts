import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BlenderSpecSchema, type BlenderSpec } from "./types.js";
export {
  BUILTIN_BLENDER_PRESETS,
  getBuiltinBlenderPreset,
  resolveBlenderSpecWithPreset,
} from "./blender-presets.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_BLENDER_SCRIPT = resolve(__dirname, "..", "containers", "blender", "default_scene.py");
const CONTACT_SHEET_SCRIPT = resolve(__dirname, "..", "containers", "blender", "presets", "contact_sheet.py");

export function generateBlenderContactSheet(opts: {
  framesDir: string;
  outputPath: string;
  cellWidth?: number;
}): { outputPath: string; cellWidth: number } {
  const cellWidth = Math.min(1024, Math.max(128, Math.round(opts.cellWidth ?? 512)));
  if (!existsSync(CONTACT_SHEET_SCRIPT)) {
    throw new Error(`Blender contact sheet script missing: ${CONTACT_SHEET_SCRIPT}`);
  }
  execFileSync(
    "python3",
    [
      CONTACT_SHEET_SCRIPT,
      "--frames-dir",
      opts.framesDir,
      "--output",
      opts.outputPath,
      "--cell-width",
      String(cellWidth),
    ],
    { stdio: "pipe" },
  );
  if (!existsSync(opts.outputPath) || statSync(opts.outputPath).size < 256) {
    throw new Error(`Blender contact sheet output missing or empty: ${opts.outputPath}`);
  }
  return { outputPath: opts.outputPath, cellWidth };
}

export function findBlenderBinary(): string | null {
  const candidates = [
    process.env.BLENDER_BIN,
    "/Applications/Blender.app/Contents/MacOS/Blender",
    "/opt/homebrew/bin/blender",
    "blender",
  ].filter(Boolean) as string[];

  for (const bin of candidates) {
    if (bin.startsWith("/") && existsSync(bin)) return bin;
    const probe = spawnSync("which", [bin], { encoding: "utf8" });
    if (probe.status === 0 && probe.stdout.trim()) return probe.stdout.trim();
  }
  return null;
}

export interface RenderBlenderAssetOptions {
  sceneId: string;
  blender: BlenderSpec;
  workDir: string;
  outPathBase: string; // without extension; produces .png, .mp4, or .webm (when transparentBg=true)
  resolvedSceneBlendPath?: string;
  resolvedModelPath?: string;
  resolvedScriptPath?: string;
  accentHex?: string;
  device?: "METAL" | "CPU";
}

export interface RenderBlenderAssetResult {
  outputPath: string;
  format: "png" | "mp4" | "webm";
  framesRendered: number;
}

/**
 * Verifies rendered 3D still/video output is non-empty, not pitch-black (unless transparent alpha),
 * and carries genuine alpha channel when transparentBg=true.
 */
export function verifyBlenderOutputHygiene(
  outputPath: string,
  transparentBg: boolean,
): void {
  if (!existsSync(outputPath) || statSync(outputPath).size < 256) {
    throw new Error(`Blender 3D output missing or empty: ${outputPath}`);
  }

  if (transparentBg) {
    const fmtOut = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=pix_fmt",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        outputPath,
      ],
      { encoding: "utf8" },
    ).trim();
    // Note: VP9 alpha in WebM stores alpha in side_data (yuv420p + alpha_mode=1) or yuva420p, PNG uses rgba
    const tagsOut = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream_tags=alpha_mode",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        outputPath,
      ],
      { encoding: "utf8" },
    ).trim();
    const hasAlpha =
      fmtOut.includes("rgba") ||
      fmtOut.includes("yuva") ||
      fmtOut.includes("argb") ||
      tagsOut === "1";
    if (!hasAlpha) {
      throw new Error(
        `Blender 3D transparentBg=true output lost alpha channel (pix_fmt=${fmtOut}, alpha_mode=${tagsOut})`,
      );
    }
  } else {
    const stats = spawnSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-i",
        outputPath,
        "-vf",
        "scale=160:-2,signalstats,metadata=print:file=-",
        "-frames:v",
        "3",
        "-f",
        "null",
        "-",
      ],
      { encoding: "utf8" },
    );
    if (stats.error || stats.status !== 0) {
      throw new Error(`Blender 3D output hygiene probe failed for ${outputPath}: ${stats.error?.message ?? stats.stderr ?? stats.status}`);
    }
    const combined = `${stats.stdout || ""}\n${stats.stderr || ""}`;
    const yMatches = [...combined.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map((m) =>
      Number.parseFloat(m[1]),
    );
    if (yMatches.length === 0) {
      throw new Error(`Blender 3D output decoded 0 frames: ${outputPath}`);
    }
    if (Math.max(...yMatches) < 6) {
      throw new Error(
        `Blender 3D render is completely dark/unlit (max YAVG=${Math.max(...yMatches).toFixed(1)} < 6). Check lights/camera in Blender scene.`,
      );
    }
  }
}

export function computeBlenderCacheKey(opts: RenderBlenderAssetOptions): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        blender: opts.blender,
        accentHex: opts.accentHex ?? null,
        sceneBlend: opts.resolvedSceneBlendPath ?? null,
        modelPath: opts.resolvedModelPath ?? null,
        scriptPath: opts.resolvedScriptPath ?? null,
      }),
    )
    .digest("hex")
    .slice(0, 20);
}

/**
 * Renders a Blender 3D scene (still PNG, opaque H.264 MP4, or transparent-alpha VP9 WebM)
 * using Apple Silicon Metal GPU on macOS or software OpenGL/CPU in Linux containers.
 */
export function renderBlenderAsset(opts: RenderBlenderAssetOptions): RenderBlenderAssetResult {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(opts.sceneId)) {
    throw new Error(`Invalid Blender sceneId "${opts.sceneId}": must be 1-64 alphanumeric/dash/underscore chars`);
  }
  const spec = BlenderSpecSchema.parse(opts.blender);
  const targetExt: "png" | "webm" | "mp4" =
    spec.outputKind === "png" ? "png" : spec.transparentBg ? "webm" : "mp4";
  const cacheDir = resolve(opts.workDir, ".blender-cache");
  mkdirSync(cacheDir, { recursive: true });
  const cacheKey = computeBlenderCacheKey({ ...opts, blender: spec });
  const cachedFile = resolve(cacheDir, `${cacheKey}.${targetExt}`);
  const finalOut = `${opts.outPathBase}.${targetExt}`;
  const totalFrames =
    spec.outputKind === "png" ? 1 : Math.max(2, Math.round(spec.durationSec * spec.fps));

  if (existsSync(cachedFile)) {
    copyFileSync(cachedFile, finalOut);
    verifyBlenderOutputHygiene(finalOut, spec.transparentBg);
    return { outputPath: finalOut, format: targetExt, framesRendered: totalFrames };
  }

  const blenderBin = findBlenderBinary();
  if (!blenderBin) {
    throw new Error(
      "Blender binary not found. Install Blender (/opt/homebrew/bin/blender or /Applications/Blender.app) or set BLENDER_BIN.",
    );
  }

  const bDir = resolve(opts.workDir, `.blender-tmp-${opts.sceneId}-${Date.now()}`);
  const framesDir = resolve(bDir, "frames");
  mkdirSync(framesDir, { recursive: true });

  const useDevice = opts.device ?? (process.platform === "darwin" ? "METAL" : "CPU");

  try {
    const args: string[] = ["--background"];
    const hasSceneBlend = Boolean(opts.resolvedSceneBlendPath && existsSync(opts.resolvedSceneBlendPath));
    if (hasSceneBlend) {
      args.push(opts.resolvedSceneBlendPath!);
    } else {
      args.push("--factory-startup");
    }

    const scriptPath =
      opts.resolvedScriptPath && existsSync(opts.resolvedScriptPath)
        ? opts.resolvedScriptPath
        : DEFAULT_BLENDER_SCRIPT;

    const totalFrames =
      spec.outputKind === "png" ? 1 : Math.max(2, Math.round(spec.durationSec * spec.fps));
    const frameStart = spec.frameStart ?? 1;
    const frameEnd = spec.outputKind === "png" ? frameStart : (spec.frameEnd ?? frameStart + totalFrames - 1);

    const cfgPath = resolve(bDir, "render-config.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        preset: spec.preset,
        colorTransform: spec.colorTransform,
        engine: spec.engine,
        samples: spec.samples,
        width: spec.width,
        height: spec.height,
        fps: spec.fps,
        outputKind: spec.outputKind,
        transparentBg: spec.transparentBg,
        frameStart,
        frameEnd,
        outDir: framesDir,
        device: useDevice,
        hasSceneBlend,
        modelPath: opts.resolvedModelPath,
        params: {
          accentHex: opts.accentHex,
          ...(spec.params ?? {}),
        },
      }),
    );

    args.push("--python", scriptPath, "--", cfgPath);

    const env = { ...process.env };
    if (process.platform !== "darwin" && useDevice === "CPU") {
      env.LIBGL_ALWAYS_SOFTWARE = "1";
    }

    execFileSync(blenderBin, args, { stdio: "pipe", env });

    const framesRendered = Math.max(1, frameEnd - frameStart + 1);

    if (spec.outputKind === "png") {
      const candidate = resolve(framesDir, `frame_${String(frameStart).padStart(4, "0")}.png`);
      if (!existsSync(candidate)) {
        throw new Error(`Expected Blender PNG frame not produced: ${candidate}`);
      }
      const outPng = `${opts.outPathBase}.png`;
      copyFileSync(candidate, outPng);
      verifyBlenderOutputHygiene(outPng, spec.transparentBg);
      copyFileSync(outPng, cachedFile);
      return { outputPath: outPng, format: "png", framesRendered: 1 };
    }

    if (spec.transparentBg) {
      // Encode RGBA PNG sequence to VP9 WebM with alpha channel so Remotion overlays 3D cleanly over real footage
      const outWebm = `${opts.outPathBase}.webm`;
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-framerate",
          String(spec.fps),
          "-start_number",
          String(frameStart),
          "-i",
          resolve(framesDir, "frame_%04d.png"),
          "-c:v",
          "libvpx-vp9",
          "-pix_fmt",
          "yuva420p",
          "-b:v",
          "0",
          "-crf",
          "22",
          "-auto-alt-ref",
          "0",
          "-an",
          outWebm,
        ],
        { stdio: "pipe" },
      );
      verifyBlenderOutputHygiene(outWebm, true);
      copyFileSync(outWebm, cachedFile);
      return { outputPath: outWebm, format: "webm", framesRendered };
    }

    const outMp4 = `${opts.outPathBase}.mp4`;
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-framerate",
        String(spec.fps),
        "-start_number",
        String(frameStart),
        "-i",
        resolve(framesDir, "frame_%04d.png"),
        "-c:v",
        "libx264",
        "-preset",
        "fast",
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
        "-movflags",
        "+faststart",
        "-an",
        outMp4,
      ],
      { stdio: "pipe" },
    );
    verifyBlenderOutputHygiene(outMp4, false);
    copyFileSync(outMp4, cachedFile);
    return { outputPath: outMp4, format: "mp4", framesRendered };
  } finally {
    rmSync(bDir, { recursive: true, force: true });
  }
}
