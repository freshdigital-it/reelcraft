import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import {
  detectBlackIntervals,
  handleInspect,
  measureAudioRmsDb,
  probeDetailedMedia,
} from "./cleanup.js";
import { handleRender } from "./render.js";
import { readJson, sendJson, uploadProxyFile } from "./validate.js";

const PORT = Number.parseInt(process.env.PORT ?? "8080", 10);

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
      signal: AbortSignal.timeout(120_000),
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
