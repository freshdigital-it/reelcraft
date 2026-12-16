import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { computeVoCacheKey } from "../../src/elevenlabs.js";
import { isVideoFile } from "../../src/ffmpeg.js";
import { isSameOriginUrl, runRenderPipeline } from "../../src/pipeline.js";
import { BrandKitSchema, VideoSpecSchema } from "../../src/types.js";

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
  if (!resp.ok) throw new Error(`Download failed (${resp.status}) for ${url}`);
  writeFileSync(destPath, Buffer.from(await resp.arrayBuffer()));
}

async function uploadArtifact(
  callbackBaseUrl: string,
  runId: string,
  artifact: string,
  filePath: string,
  contentType: string,
  authToken?: string,
): Promise<string> {
  const url = `${callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(runId)}/upload?artifact=${encodeURIComponent(artifact)}`;
  const buf = readFileSync(filePath);
  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(buf.byteLength),
  };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const resp = await fetch(url, { method: "PUT", headers, body: buf });
  if (!resp.ok) {
    throw new Error(`Artifact upload (${artifact}) failed (${resp.status}): ${await resp.text()}`);
  }
  const data = (await resp.json()) as { r2Key: string };
  return data.r2Key;
}

function probeMedia(filePath: string): { durationSec: number; width: number; height: number } {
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
    { encoding: "utf8" },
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

async function handleInspect(req: IncomingMessage, res: ServerResponse): Promise<void> {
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

async function handleRender(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<{
    runId: string;
    jobId: string;
    spec: unknown;
    brandJson: string;
    callbackBaseUrl: string;
    callbackToken?: string;
    cachedVoUrl?: string;
    cachedAlignmentUrl?: string;
    cachedVoTextHash?: string;
    assetUrlMap?: Record<string, string>;
    elevenlabsApiKey?: string;
    elevenlabsVoiceId?: string;
  }>(req);

  const workDir = `/tmp/render-${body.runId}`;
  mkdirSync(workDir, { recursive: true });
  const logs: string[] = [];

  const prevElKey = process.env.ELEVENLABS_API_KEY;
  const prevElVoice = process.env.ELEVENLABS_VOICE_ID;
  if (body.elevenlabsApiKey) process.env.ELEVENLABS_API_KEY = body.elevenlabsApiKey;
  if (body.elevenlabsVoiceId) process.env.ELEVENLABS_VOICE_ID = body.elevenlabsVoiceId;

  try {
    const spec = VideoSpecSchema.parse(body.spec);
    const brand = BrandKitSchema.parse(JSON.parse(body.brandJson));
    const specPath = resolve(workDir, "video-spec.json");
    writeFileSync(specPath, JSON.stringify(spec, null, 2));

    // Pre-hydrate cached VO so re-renders never re-call ElevenLabs when text/voiceId is unchanged
    if (body.cachedVoUrl && body.cachedAlignmentUrl && body.cachedVoTextHash) {
      try {
        await downloadToFile(
          body.cachedVoUrl,
          resolve(workDir, "vo.mp3"),
          body.callbackToken,
          body.callbackBaseUrl,
        );
        await downloadToFile(
          body.cachedAlignmentUrl,
          resolve(workDir, "vo-alignment.json"),
          body.callbackToken,
          body.callbackBaseUrl,
        );
        writeFileSync(
          resolve(workDir, "vo-meta.json"),
          JSON.stringify({ voHash: body.cachedVoTextHash }),
        );
        logs.push("Pre-hydrated cached VO from R2");
      } catch (err) {
        logs.push(`VO cache pre-hydrate skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const result = await runRenderPipeline(specPath, {
      concurrency: Number.parseInt(process.env.REELCRAFT_CONCURRENCY ?? "2", 10),
      brandOverride: brand,
      workDir,
      assetUrlMap: body.assetUrlMap,
      authToken: body.callbackToken,
      authOrigin: body.callbackBaseUrl,
      onProgress: (m) => logs.push(m),
    });

    const mp4R2Key = await uploadArtifact(
      body.callbackBaseUrl,
      body.runId,
      "mp4",
      result.finalMp4,
      "video/mp4",
      body.callbackToken,
    );
    const contactSheetR2Key = await uploadArtifact(
      body.callbackBaseUrl,
      body.runId,
      "contact-sheet",
      result.contactSheet,
      "image/png",
      body.callbackToken,
    );
    const voR2Key = await uploadArtifact(
      body.callbackBaseUrl,
      body.runId,
      "vo",
      result.voAudioPath,
      "audio/mpeg",
      body.callbackToken,
    );
    const voAlignmentR2Key = await uploadArtifact(
      body.callbackBaseUrl,
      body.runId,
      "vo-alignment",
      result.voAlignmentPath,
      "application/json",
      body.callbackToken,
    );
    const voTextHash = computeVoCacheKey(spec);

    const completeUrl = `${body.callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(body.runId)}/complete`;
    const completeResp = await fetch(completeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(body.callbackToken ? { Authorization: `Bearer ${body.callbackToken}` } : {}),
      },
      body: JSON.stringify({
        ok: true,
        logs,
        qcReport: result.qcReport,
        mp4R2Key,
        contactSheetR2Key,
        voR2Key,
        voAlignmentR2Key,
        voTextHash,
      }),
    });
    if (!completeResp.ok) {
      throw new Error(
        `Complete callback failed (${completeResp.status}): ${await completeResp.text()}`,
      );
    }

    sendJson(res, 200, {
      ok: true,
      qcReport: result.qcReport,
      voCacheHit: result.voCacheHit,
    });
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    logs.push(`Error: ${errorMsg}`);
    try {
      const completeUrl = `${body.callbackBaseUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(body.runId)}/complete`;
      await fetch(completeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(body.callbackToken ? { Authorization: `Bearer ${body.callbackToken}` } : {}),
        },
        body: JSON.stringify({ ok: false, error: errorMsg, logs }),
      });
    } catch {
      // Best-effort failure callback
    }
    sendJson(res, 500, { ok: false, error: errorMsg });
  } finally {
    process.env.ELEVENLABS_API_KEY = prevElKey;
    process.env.ELEVENLABS_VOICE_ID = prevElVoice;
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Keep unused imports clean (statSync/createReadStream reserved only if streaming later)
void createReadStream;
void statSync;

function probeDetailedMedia(filePath: string): {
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
    { encoding: "utf8" },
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

function detectBlackIntervals(filePath: string): Array<{ startSec: number; endSec: number }> {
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

function measureAudioRmsDb(filePath: string): number | null {
  const proc = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", filePath, "-af", "volumedetect", "-vn", "-f", "null", "-"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const stderr = proc.stderr ?? "";
  const match = stderr.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
  return match ? Number.parseFloat(match[1]) : null;
}

async function uploadProxyFile(
  callbackBaseUrl: string,
  r2Key: string,
  filePath: string,
  contentType: string,
  callbackToken: string,
): Promise<string> {
  const url = `${callbackBaseUrl.replace(/\/+$/, "")}/api/internal/proxy-upload?key=${encodeURIComponent(r2Key)}`;
  const buf = readFileSync(filePath);
  const resp = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${callbackToken}`,
      "Content-Type": contentType,
      "Content-Length": String(buf.byteLength),
    },
    body: buf,
  });
  if (!resp.ok) {
    throw new Error(`Proxy upload failed (${resp.status}): ${await resp.text()}`);
  }
  return r2Key;
}

async function handleDeepIndex(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson<{
    clientSlug: string;
    fileId: string;
    fileName: string;
    mimeType: string;
    mediaKind: "video" | "photo" | "audio";
    driveAccessToken: string;
    callbackBaseUrl: string;
    callbackToken: string;
  }>(req);

  const workDir = `/tmp/deep-index-${body.fileId}-${Date.now()}`;
  mkdirSync(workDir, { recursive: true });

  try {
    const ext = extname(body.fileName) || (body.mediaKind === "photo" ? ".jpg" : ".mp4");
    const rawPath = resolve(workDir, `raw${ext}`);

    // Stream directly from Google Drive into Container ephemeral /tmp (never stored permanently as 4K in R2)
    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(body.fileId)}?alt=media&supportsAllDrives=true`;
    const driveResp = await fetch(driveUrl, {
      headers: { Authorization: `Bearer ${body.driveAccessToken}` },
    });
    if (!driveResp.ok) {
      throw new Error(`Google Drive fetch failed (${driveResp.status}) for ${body.fileId}`);
    }
    writeFileSync(rawPath, Buffer.from(await driveResp.arrayBuffer()));

    const meta = probeDetailedMedia(rawPath);
    const orientation: "portrait" | "landscape" | "square" =
      meta.width === meta.height ? "square" : meta.height > meta.width ? "portrait" : "landscape";

    const keyframeBase64List: Array<{ atSec: number; base64: string }> = [];
    let blackIntervals: Array<{ startSec: number; endSec: number }> = [];
    let audioRmsDb: number | null = null;
    let proxyR2Key: string | undefined;
    let contactSheetR2Key: string | undefined;
    let audioSampleBase64: string | undefined;

    if (body.mediaKind === "video") {
      blackIntervals = detectBlackIntervals(rawPath);
      if (meta.hasAudio) {
        audioRmsDb = measureAudioRmsDb(rawPath);
      }

      // 1. Lightweight 480p proxy MP4 (~1-3 MB) for Web Studio playback & agent review
      const proxyLocal = resolve(workDir, "proxy-480p.mp4");
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-i",
          rawPath,
          "-vf",
          orientation === "portrait" ? "scale=480:-2" : "scale=-2:480",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          "28",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "96k",
          "-movflags",
          "+faststart",
          proxyLocal,
        ],
        { stdio: "pipe" },
      );
      proxyR2Key = await uploadProxyFile(
        body.callbackBaseUrl,
        `proxies/${body.clientSlug}/${body.fileId}-480p.mp4`,
        proxyLocal,
        "video/mp4",
        body.callbackToken,
      );

      // 2. Contact sheet 1 fps (max 24 tiles)
      const sheetLocal = resolve(workDir, "sheet.png");
      const fpsRate = meta.durationSec > 24 ? (24 / meta.durationSec).toFixed(3) : "1";
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-i",
          proxyLocal,
          "-vf",
          `fps=${fpsRate},scale=270:-1,tile=4x6`,
          "-frames:v",
          "1",
          sheetLocal,
        ],
        { stdio: "pipe" },
      );
      if (existsSync(sheetLocal)) {
        contactSheetR2Key = await uploadProxyFile(
          body.callbackBaseUrl,
          `proxies/${body.clientSlug}/${body.fileId}-sheet.png`,
          sheetLocal,
          "image/png",
          body.callbackToken,
        );
      }

      // 3. Extract 4 evenly spaced JPEG keyframes for Workers AI multi-point Vision
      const points =
        meta.durationSec > 1
          ? [0.1, 0.35, 0.65, 0.9].map((p) => Number((meta.durationSec * p).toFixed(2)))
          : [0];
      for (const [idx, atSec] of points.entries()) {
        const kfPath = resolve(workDir, `kf-${idx}.jpg`);
        execFileSync(
          "ffmpeg",
          [
            "-y",
            "-ss",
            String(atSec),
            "-i",
            proxyLocal,
            "-vf",
            "scale=512:-2",
            "-frames:v",
            "1",
            "-q:v",
            "5",
            kfPath,
          ],
          { stdio: "pipe" },
        );
        if (existsSync(kfPath)) {
          keyframeBase64List.push({
            atSec,
            base64: readFileSync(kfPath).toString("base64"),
          });
        }
      }

      // 4. Lightweight 16kHz mono MP3 audio clip (<= 60s) for Workers AI Whisper ASR
      if (meta.hasAudio && (audioRmsDb === null || audioRmsDb > -50)) {
        const audioPath = resolve(workDir, "audio-16k.mp3");
        execFileSync(
          "ffmpeg",
          [
            "-y",
            "-i",
            proxyLocal,
            "-t",
            "60",
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            audioPath,
          ],
          { stdio: "pipe" },
        );
        if (existsSync(audioPath)) {
          audioSampleBase64 = readFileSync(audioPath).toString("base64");
        }
      }
    } else if (body.mediaKind === "photo") {
      const previewLocal = resolve(workDir, "preview.jpg");
      execFileSync(
        "ffmpeg",
        ["-y", "-i", rawPath, "-vf", "scale='min(720,iw)':-2", "-frames:v", "1", "-q:v", "4", previewLocal],
        { stdio: "pipe" },
      );
      proxyR2Key = await uploadProxyFile(
        body.callbackBaseUrl,
        `proxies/${body.clientSlug}/${body.fileId}-preview.jpg`,
        previewLocal,
        "image/jpeg",
        body.callbackToken,
      );
      contactSheetR2Key = proxyR2Key;
      keyframeBase64List.push({
        atSec: 0,
        base64: readFileSync(previewLocal).toString("base64"),
      });
    }

    sendJson(res, 200, {
      ok: true,
      durationSec: Number(meta.durationSec.toFixed(2)),
      width: meta.width,
      height: meta.height,
      orientation,
      fps: meta.fps,
      hasAudio: meta.hasAudio,
      audioRmsDb,
      blackIntervals,
      proxyR2Key,
      contactSheetR2Key,
      keyframeBase64List,
      audioSampleBase64,
    });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      durationSec: 0,
      width: 0,
      height: 0,
      orientation: "portrait",
      fps: 0,
      hasAudio: false,
      audioRmsDb: null,
      blackIntervals: [],
      keyframeBase64List: [],
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    // Discard 4K raw footage immediately after generating lightweight proxy & sheet
    rmSync(workDir, { recursive: true, force: true });
  }
}

const server = createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") {
    sendJson(res, 200, { ok: true, worker: "remotion" });
    return;
  }
  if (req.method === "POST" && req.url === "/inspect") {
    void handleInspect(req, res);
    return;
  }
  if (req.method === "POST" && req.url === "/deep-index") {
    void handleDeepIndex(req, res);
    return;
  }
  if (req.method === "POST" && req.url === "/render") {
    void handleRender(req, res);
    return;
  }
  sendJson(res, 404, { error: "Not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`ReelCraft Remotion Container listening on 0.0.0.0:${PORT}`);
});
