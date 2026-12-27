import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { validateSafeOutboundHttpsUrl } from "../../src/cloud/url-guard.js";
import { BlenderSpecSchema } from "../../src/types.js";

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number.parseInt(process.env.PORT ?? "8080", 10);
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const BLENDER_TIMEOUT_MS = 10 * 60_000;

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const c of req) {
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new Error("Request body exceeds maximum allowed size");
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return (text ? JSON.parse(text) : {}) as T;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function isSameOriginUrl(targetUrl: string, trustedOrigin?: string): boolean {
  if (!trustedOrigin) return false;
  try {
    return new URL(targetUrl).origin === new URL(trustedOrigin).origin;
  } catch {
    return false;
  }
}

async function downloadToFile(
  url: string,
  destPath: string,
  authToken?: string,
  trustedOrigin?: string,
): Promise<void> {
  const sameOrigin = isSameOriginUrl(url, trustedOrigin);
  if (!sameOrigin) {
    const check = validateSafeOutboundHttpsUrl(url);
    if (!check.valid) {
      throw new Error(`Blocked unsafe outbound URL: ${check.reason ?? "invalid"}`);
    }
  }
  const headers: Record<string, string> = {};
  if (authToken && sameOrigin) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`Download failed (${resp.status}): ${url}`);
  writeFileSync(destPath, Buffer.from(await resp.arrayBuffer()));
}

async function handleBlenderRender(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<{
    runId: string;
    jobId: string;
    sceneId: string;
    blender: unknown;
    sceneAssetUrl?: string;
    scriptAssetUrl?: string;
    callbackBaseUrl: string;
    callbackToken?: string;
  }>(req);

  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
  if (!SAFE_ID_RE.test(body.runId ?? "") || !SAFE_ID_RE.test(body.sceneId ?? "")) {
    sendJson(res, 400, { ok: false, error: "Invalid runId or sceneId format" });
    return;
  }

  const workDir = resolve("/tmp", `blender-${body.runId}-${body.sceneId}`);
  const framesDir = resolve(workDir, "frames");
  mkdirSync(framesDir, { recursive: true });

  try {
    const spec = BlenderSpecSchema.parse(body.blender);
    const args: string[] = ["--background"];

    let hasSceneBlend = false;
    if (body.sceneAssetUrl) {
      const blendPath = resolve(workDir, "scene.blend");
      await downloadToFile(body.sceneAssetUrl, blendPath, body.callbackToken, body.callbackBaseUrl);
      args.push(blendPath);
      hasSceneBlend = true;
    } else {
      args.push("--factory-startup");
    }

    let modelPath: string | undefined;
    if (spec.modelSrc && (spec.modelSrc.startsWith("http://") || spec.modelSrc.startsWith("https://"))) {
      const extMatch = new URL(spec.modelSrc).pathname.match(/\.(glb|gltf|obj|fbx)$/i);
      modelPath = resolve(workDir, `model${extMatch ? extMatch[0] : ".glb"}`);
      await downloadToFile(spec.modelSrc, modelPath, body.callbackToken, body.callbackBaseUrl);
    }

    let scriptPath = resolve(__dirname, "default_scene.py");
    if (body.scriptAssetUrl) {
      scriptPath = resolve(workDir, "render_script.py");
      await downloadToFile(body.scriptAssetUrl, scriptPath, body.callbackToken, body.callbackBaseUrl);
    }

    const totalFrames =
      spec.outputKind === "png"
        ? 1
        : Math.max(2, Math.round(spec.durationSec * spec.fps));
    const frameStart = spec.frameStart ?? 1;
    const frameEnd = spec.outputKind === "png" ? frameStart : (spec.frameEnd ?? frameStart + totalFrames - 1);

    const configPath = resolve(workDir, "render-config.json");
    writeFileSync(
      configPath,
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
        hasSceneBlend,
        modelPath,
        params: spec.params ?? {},
      }),
    );

    args.push("--python", scriptPath, "--", configPath);

    execFileSync("blender", args, {
      stdio: "pipe",
      timeout: BLENDER_TIMEOUT_MS,
      env: {
        ...process.env,
        LIBGL_ALWAYS_SOFTWARE: "1",
      },
    });

    const outExt = spec.outputKind === "png" ? "png" : spec.transparentBg ? "webm" : "mp4";
    const finalFile = resolve(workDir, `output.${outExt}`);

    if (spec.outputKind === "png") {
      const candidate = resolve(framesDir, `frame_${String(frameStart).padStart(4, "0")}.png`);
      if (!existsSync(candidate)) {
        throw new Error(`Expected Blender PNG frame not produced: ${candidate}`);
      }
      writeFileSync(finalFile, readFileSync(candidate));
    } else if (spec.transparentBg) {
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
          finalFile,
        ],
        { stdio: "pipe" },
      );
    } else {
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
          finalFile,
        ],
        { stdio: "pipe" },
      );
    }

    const artifact = `blender-${body.sceneId}.${outExt}`;
    const uploadUrl = `${body.callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(body.runId)}/upload?artifact=${encodeURIComponent(artifact)}`;
    const buf = readFileSync(finalFile);
    const contentType =
      outExt === "png" ? "image/png" : outExt === "webm" ? "video/webm" : "video/mp4";
    const uploadResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(buf.byteLength),
        ...(body.callbackToken ? { Authorization: `Bearer ${body.callbackToken}` } : {}),
      },
      body: buf,
    });
    if (!uploadResp.ok) {
      throw new Error(`Blender artifact upload failed (${uploadResp.status}): ${await uploadResp.text()}`);
    }
    const uploaded = (await uploadResp.json()) as { r2Key: string };
    sendJson(res, 200, { ok: true, r2Key: uploaded.r2Key });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function pickContactSheetFrameNumbers(start: number, end: number): number[] {
  const safeStart = Math.max(1, Math.round(start));
  const safeEnd = Math.max(safeStart, Math.round(end));
  if (safeStart === safeEnd) {
    return [safeStart];
  }
  const span = safeEnd - safeStart;
  const pcts = [0, 0.33, 0.66, 1];
  const unique: number[] = [];
  for (const p of pcts) {
    const f = safeStart + Math.round(span * p);
    if (!unique.includes(f)) unique.push(f);
  }
  return unique;
}

function isAllowedCallbackBaseUrl(raw: string): boolean {
  const check = validateSafeOutboundHttpsUrl(raw);
  if (check.valid) return true;
  if (process.env.ALLOW_DEV_LOOPBACK === "true") {
    try {
      const u = new URL(raw);
      return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost");
    } catch {
      return false;
    }
  }
  return false;
}

async function handleBlenderContactSheet(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<{
    runId: string;
    jobId: string;
    sceneId: string;
    blender: unknown;
    cellWidth?: number;
    sceneAssetUrl?: string;
    scriptAssetUrl?: string;
    callbackBaseUrl: string;
    callbackToken?: string;
  }>(req);

  const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
  if (!SAFE_ID_RE.test(body.runId ?? "") || !SAFE_ID_RE.test(body.sceneId ?? "")) {
    sendJson(res, 400, { ok: false, error: "Invalid runId or sceneId format" });
    return;
  }
  if (!body.callbackBaseUrl || !isAllowedCallbackBaseUrl(body.callbackBaseUrl)) {
    sendJson(res, 400, { ok: false, error: "Invalid callbackBaseUrl" });
    return;
  }

  const cellWidth = Math.min(1024, Math.max(128, Math.round(body.cellWidth ?? 512)));
  const workDir = resolve("/tmp", `blender-cs-${body.runId}-${body.sceneId}`);
  const framesDir = resolve(workDir, "frames");
  mkdirSync(framesDir, { recursive: true });

  try {
    const spec = BlenderSpecSchema.parse(body.blender);
    const args: string[] = ["--background"];

    let hasSceneBlend = false;
    if (body.sceneAssetUrl) {
      const blendPath = resolve(workDir, "scene.blend");
      await downloadToFile(body.sceneAssetUrl, blendPath, body.callbackToken, body.callbackBaseUrl);
      args.push(blendPath);
      hasSceneBlend = true;
    } else {
      args.push("--factory-startup");
    }

    let modelPath: string | undefined;
    if (spec.modelSrc && (spec.modelSrc.startsWith("http://") || spec.modelSrc.startsWith("https://"))) {
      const extMatch = new URL(spec.modelSrc).pathname.match(/\.(glb|gltf|obj|fbx)$/i);
      modelPath = resolve(workDir, `model${extMatch ? extMatch[0] : ".glb"}`);
      await downloadToFile(spec.modelSrc, modelPath, body.callbackToken, body.callbackBaseUrl);
    }

    let scriptPath = resolve(__dirname, "default_scene.py");
    if (body.scriptAssetUrl) {
      scriptPath = resolve(workDir, "render_script.py");
      await downloadToFile(body.scriptAssetUrl, scriptPath, body.callbackToken, body.callbackBaseUrl);
    }

    const totalFrames = Math.max(4, Math.round(spec.durationSec * spec.fps));
    const frameStart = spec.frameStart ?? 1;
    const frameEnd = spec.frameEnd ?? frameStart + totalFrames - 1;
    const targetFrames = pickContactSheetFrameNumbers(frameStart, frameEnd);
    const previewHeight = Math.max(128, Math.round((cellWidth * spec.height) / Math.max(1, spec.width)));

    // Single Blender invocation preserving real frameStart..frameEnd animation timeline (P0-2).
    const configPath = resolve(workDir, "cs-config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
        preset: spec.preset,
        colorTransform: spec.colorTransform,
        engine: spec.engine,
        samples: Math.min(spec.samples, 16),
        width: cellWidth,
        height: previewHeight,
        fps: spec.fps,
        outputKind: "png",
        transparentBg: false,
        frameStart,
        frameEnd,
        renderFrames: targetFrames,
        outDir: framesDir,
        hasSceneBlend,
        modelPath,
        params: spec.params ?? {},
      }),
    );

    await execFileAsync("blender", [...args, "--python", scriptPath, "--", configPath], {
      timeout: BLENDER_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        LIBGL_ALWAYS_SOFTWARE: "1",
      },
    });

    const contactSheetPath = resolve(workDir, "contact-sheet.png");
    const contactSheetScript = resolve(__dirname, "presets", "contact_sheet.py");
    await execFileAsync(
      "python3",
      [
        contactSheetScript,
        "--frames-dir",
        framesDir,
        "--output",
        contactSheetPath,
        "--cell-width",
        String(cellWidth),
      ],
      { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 },
    );

    const uploadUrl = `${body.callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(body.runId)}/upload?artifact=contact-sheet`;
    const buf = readFileSync(contactSheetPath);
    const uploadResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(buf.byteLength),
        ...(body.callbackToken ? { Authorization: `Bearer ${body.callbackToken}` } : {}),
      },
      body: buf,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!uploadResp.ok) {
      console.error(JSON.stringify({ event: "blender.contact_sheet_upload_failed", runId: body.runId, status: uploadResp.status }));
      sendJson(res, 502, { ok: false, error: `Contact sheet upload failed (HTTP ${uploadResp.status})` });
      return;
    }
    const uploaded = (await uploadResp.json()) as { r2Key: string };
    sendJson(res, 200, { ok: true, r2Key: uploaded.r2Key, cellWidth, framesRendered: targetFrames.length });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "blender.contact_sheet_error",
        runId: body.runId,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    sendJson(res, 500, { ok: false, error: "Blender contact sheet render failed" });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, { ok: true, worker: "blender" });
    return;
  }
  if (req.method === "POST" && req.url === "/render") {
    void handleBlenderRender(req, res);
    return;
  }
  if (req.method === "POST" && req.url === "/contact-sheet") {
    void handleBlenderContactSheet(req, res);
    return;
  }
  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ReelCraft Blender Container listening on 0.0.0.0:${PORT}`);
});
