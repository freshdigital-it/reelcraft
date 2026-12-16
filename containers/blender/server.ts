import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BlenderSpecSchema } from "../../src/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PORT = Number.parseInt(process.env.PORT ?? "8080", 10);

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) {
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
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
  const headers: Record<string, string> = {};
  if (authToken && isSameOriginUrl(url, trustedOrigin)) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const resp = await fetch(url, { headers });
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

  const workDir = `/tmp/blender-${body.runId}-${body.sceneId}`;
  const framesDir = resolve(workDir, "frames");
  mkdirSync(framesDir, { recursive: true });

  try {
    const spec = BlenderSpecSchema.parse(body.blender);
    const args: string[] = ["--background"];

    if (body.sceneAssetUrl) {
      const blendPath = resolve(workDir, "scene.blend");
      await downloadToFile(body.sceneAssetUrl, blendPath, body.callbackToken, body.callbackBaseUrl);
      args.push(blendPath);
    } else {
      args.push("--factory-startup");
    }

    let scriptPath = resolve(__dirname, "default_scene.py");
    if (body.scriptAssetUrl) {
      scriptPath = resolve(workDir, "render_script.py");
      await downloadToFile(body.scriptAssetUrl, scriptPath, body.callbackToken, body.callbackBaseUrl);
    }

    const totalFrames =
      spec.outputKind === "png"
        ? 1
        : Math.max(1, Math.round(spec.durationSec * spec.fps));
    const frameStart = spec.frameStart ?? 1;
    const frameEnd = spec.frameEnd ?? totalFrames;

    const configPath = resolve(workDir, "render-config.json");
    writeFileSync(
      configPath,
      JSON.stringify({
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
        params: spec.params ?? {},
      }),
    );

    args.push("--python", scriptPath, "--", configPath);

    execFileSync("blender", args, {
      stdio: "pipe",
      env: {
        ...process.env,
        LIBGL_ALWAYS_SOFTWARE: "1",
      },
    });

    const outExt = spec.outputKind === "png" ? "png" : "mp4";
    const finalFile = resolve(workDir, `output.${outExt}`);

    if (spec.outputKind === "png") {
      const candidate = resolve(framesDir, `frame_${String(frameStart).padStart(4, "0")}.png`);
      if (!existsSync(candidate)) {
        throw new Error(`Expected Blender PNG frame not produced: ${candidate}`);
      }
      writeFileSync(finalFile, readFileSync(candidate));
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
          "-movflags",
          "+faststart",
          finalFile,
        ],
        { stdio: "pipe" },
      );
    }

    const artifact = `blender-${body.sceneId}.${outExt}`;
    const uploadUrl = `${body.callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(body.runId)}/upload?artifact=${encodeURIComponent(artifact)}`;
    const buf = readFileSync(finalFile);
    const uploadResp = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": outExt === "png" ? "image/png" : "video/mp4",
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

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, { ok: true, worker: "blender" });
    return;
  }
  if (req.method === "POST" && req.url === "/render") {
    void handleBlenderRender(req, res);
    return;
  }
  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ReelCraft Blender Container listening on 0.0.0.0:${PORT}`);
});
