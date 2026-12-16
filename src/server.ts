import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { materializeAsset, REPO_ROOT, runRenderPipeline } from "./pipeline.js";
import { searchAllStock, type StockMediaKind } from "./stock.js";
import { VideoSpecSchema } from "./types.js";
import { loadBrandKit, normalizeScenes, validateVideoSpec } from "./validator.js";
import { alignmentToWords, chunkWords } from "./elevenlabs.js";

const PORT = Number.parseInt(process.env.REELCRAFT_PORT ?? "4173", 10);
const CLIENT_CONTENT_ROOT = process.env.REELCRAFT_CONTENT_ROOT || resolve(REPO_ROOT, "local-media");

interface RenderState {
  status: "idle" | "rendering" | "done" | "error";
  logs: string[];
  error?: string;
  updatedAt: string;
}

const renderStates = new Map<string, RenderState>();

function mimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
  };
  return map[ext] ?? "application/octet-stream";
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function serveFileWithRange(req: IncomingMessage, res: ServerResponse, filePath: string): void {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const stat = statSync(filePath);
  const type = mimeType(filePath);
  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d+)-(\d*)/);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      const end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        "Content-Type": type,
        "Access-Control-Allow-Origin": "*",
      });
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, {
    "Content-Length": stat.size,
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
  });
  createReadStream(filePath).pipe(res);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function listAllJobs() {
  const jobsRoot = resolve(REPO_ROOT, "jobs");
  mkdirSync(jobsRoot, { recursive: true });
  const entries = readdirSync(jobsRoot, { withFileTypes: true }).filter((d) => d.isDirectory());

  const items = entries.map((d) => {
    const jobId = d.name;
    const jobDir = resolve(jobsRoot, jobId);
    const specPath = resolve(jobDir, "video-spec.json");
    const qcPath = resolve(jobDir, "qc-report.json");
    const approvedPath = resolve(jobDir, "approved.json");
    const mp4Path = resolve(jobDir, `${jobId}.mp4`);
    const sheetPath = resolve(jobDir, `${jobId}-contact-sheet.png`);

    let spec: Record<string, unknown> | null = null;
    if (existsSync(specPath)) {
      try {
        spec = JSON.parse(readFileSync(specPath, "utf8"));
      } catch {
        spec = null;
      }
    }
    let qcReport: Record<string, unknown> | null = null;
    if (existsSync(qcPath)) {
      try {
        qcReport = JSON.parse(readFileSync(qcPath, "utf8"));
      } catch {
        qcReport = null;
      }
    }
    return {
      jobId,
      spec,
      qcReport,
      approved: existsSync(approvedPath),
      hasMp4: existsSync(mp4Path),
      hasContactSheet: existsSync(sheetPath),
      renderState: renderStates.get(jobId) ?? { status: "idle", logs: [], updatedAt: "" },
    };
  });

  // Seed sample job from examples/sample-spec.json if jobs/ is empty
  if (items.length === 0) {
    const samplePath = resolve(REPO_ROOT, "examples", "sample-spec.json");
    if (existsSync(samplePath)) {
      const sample = JSON.parse(readFileSync(samplePath, "utf8"));
      const sampleDir = resolve(jobsRoot, sample.jobId);
      mkdirSync(sampleDir, { recursive: true });
      writeFileSync(resolve(sampleDir, "video-spec.json"), JSON.stringify(sample, null, 2));
      return listAllJobs();
    }
  }
  return items;
}

function getJobDetails(jobId: string) {
  const jobDir = resolve(REPO_ROOT, "jobs", jobId);
  const specPath = resolve(jobDir, "video-spec.json");
  if (!existsSync(specPath)) {
    throw new Error(`Job not found: ${jobId}`);
  }
  const parsed = VideoSpecSchema.parse(JSON.parse(readFileSync(specPath, "utf8")));
  const brand = loadBrandKit(parsed.client, REPO_ROOT);
  const scenes = normalizeScenes(parsed);

  const qcPath = resolve(jobDir, "qc-report.json");
  const qcReport = existsSync(qcPath) ? JSON.parse(readFileSync(qcPath, "utf8")) : null;

  const alignPath = resolve(jobDir, "vo-alignment.json");
  let chunks: ReturnType<typeof chunkWords> = [];
  if (existsSync(alignPath)) {
    const rawAlign = JSON.parse(readFileSync(alignPath, "utf8"));
    if (Array.isArray(rawAlign.words)) {
      chunks = chunkWords(rawAlign.words, parsed.subtitle?.maxWordsPerChunk ?? 5);
    } else if (Array.isArray(rawAlign.characters)) {
      const words = alignmentToWords(rawAlign, parsed.vo.pronunciationFixes ?? {});
      chunks = chunkWords(words, parsed.subtitle?.maxWordsPerChunk ?? 5);
    }
  }

  // Build media URLs accessible from browser <Player>
  const publicDir = resolve(jobDir, "public");
  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};
  scenes.forEach((sc, i) => {
    const pubPrimary = resolve(publicDir, `scene-${i}-p.mp4`);
    const entry: { primary?: string; secondary?: string } = {};
    if (existsSync(pubPrimary)) {
      entry.primary = `/jobs/${jobId}/public/scene-${i}-p.mp4`;
    } else if (sc.mediaSrc && !sc.mediaSrc.startsWith("http")) {
      entry.primary = `/api/file?path=${encodeURIComponent(sc.mediaSrc)}`;
    } else if (sc.mediaSrc) {
      entry.primary = sc.mediaSrc;
    }
    if (sc.secondarySrc) {
      entry.secondary = sc.secondarySrc.startsWith("http")
        ? sc.secondarySrc
        : `/api/file?path=${encodeURIComponent(sc.secondarySrc)}`;
    }
    sceneMediaMap[sc.id] = entry;
  });

  const overlayMediaMap: Record<string, string> = {};
  parsed.overlays.forEach((ov) => {
    if (ov.mediaSrc) {
      overlayMediaMap[ov.id] = ov.mediaSrc.startsWith("http")
        ? ov.mediaSrc
        : `/api/file?path=${encodeURIComponent(ov.mediaSrc)}`;
    }
  });

  const logoSrc = `/api/file?path=${encodeURIComponent(resolve(REPO_ROOT, brand.logoSrc))}`;
  const outroBgSrc = parsed.outro.bgImage.startsWith("http")
    ? parsed.outro.bgImage
    : `/api/file?path=${encodeURIComponent(parsed.outro.bgImage)}`;
  const voAudioSrc = existsSync(resolve(jobDir, "vo.mp3")) ? `/jobs/${jobId}/vo.mp3` : undefined;

  return {
    jobId,
    spec: parsed,
    brand,
    scenes,
    chunks,
    sceneMediaMap,
    overlayMediaMap,
    logoSrc,
    outroBgSrc,
    voAudioSrc,
    qcReport,
    approved: existsSync(resolve(jobDir, "approved.json")),
    mp4Url: existsSync(resolve(jobDir, `${jobId}.mp4`)) ? `/jobs/${jobId}/${jobId}.mp4` : null,
    contactSheetUrl: existsSync(resolve(jobDir, `${jobId}-contact-sheet.png`))
      ? `/jobs/${jobId}/${jobId}-contact-sheet.png`
      : null,
    renderState: renderStates.get(jobId) ?? { status: "idle", logs: [], updatedAt: "" },
  };
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  const reqUrl = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  try {
    if (req.method === "GET" && pathname === "/api/clients") {
      const clientsDir = resolve(REPO_ROOT, "clients");
      const files = readdirSync(clientsDir).filter((f) => f.endsWith(".brand.json"));
      const brands = files.map((f) => JSON.parse(readFileSync(resolve(clientsDir, f), "utf8")));
      sendJson(res, 200, { brands });
      return;
    }

    if (req.method === "GET" && pathname === "/api/jobs") {
      sendJson(res, 200, { jobs: listAllJobs() });
      return;
    }

    const jobDetailMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
    if (req.method === "GET" && jobDetailMatch) {
      sendJson(res, 200, getJobDetails(jobDetailMatch[1]));
      return;
    }

    const specUpdateMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/spec$/);
    if (req.method === "PUT" && specUpdateMatch) {
      const jobId = specUpdateMatch[1];
      const body = await readJsonBody(req);
      const parsed = VideoSpecSchema.parse(body);
      const jobDir = resolve(REPO_ROOT, "jobs", jobId);
      mkdirSync(jobDir, { recursive: true });
      const specPath = resolve(jobDir, "video-spec.json");
      writeFileSync(specPath, JSON.stringify(parsed, null, 2));
      const { errors } = validateVideoSpec(specPath, REPO_ROOT);
      sendJson(res, 200, { ok: errors.length === 0, errors, spec: parsed });
      return;
    }

    const renderMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/render$/);
    if (req.method === "POST" && renderMatch) {
      const jobId = renderMatch[1];
      const specPath = resolve(REPO_ROOT, "jobs", jobId, "video-spec.json");
      if (!existsSync(specPath)) {
        sendJson(res, 404, { error: "Spec not found" });
        return;
      }
      const state: RenderState = { status: "rendering", logs: ["Starting pipeline..."], updatedAt: new Date().toISOString() };
      renderStates.set(jobId, state);

      runRenderPipeline(specPath, {
        concurrency: 2,
        onProgress: (msg) => {
          state.logs.push(msg);
          state.updatedAt = new Date().toISOString();
        },
      })
        .then((result) => {
          state.status = "done";
          state.logs.push(`Completed: ${result.finalMp4}`);
          state.updatedAt = new Date().toISOString();
        })
        .catch((err) => {
          state.status = "error";
          state.error = err instanceof Error ? err.message : String(err);
          state.logs.push(`Error: ${state.error}`);
          state.updatedAt = new Date().toISOString();
        });

      sendJson(res, 202, { started: true, jobId });
      return;
    }

    const approveMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/approve$/);
    if (req.method === "POST" && approveMatch) {
      const jobId = approveMatch[1];
      const body = (await readJsonBody(req)) as { note?: string };
      const jobDir = resolve(REPO_ROOT, "jobs", jobId);
      writeFileSync(
        resolve(jobDir, "approved.json"),
        JSON.stringify({ approvedAt: new Date().toISOString(), note: body.note ?? "" }, null, 2),
      );
      sendJson(res, 200, { ok: true, approved: true });
      return;
    }

    if (req.method === "GET" && pathname === "/api/local-media") {
      const rel = reqUrl.searchParams.get("dir") ?? "";
      const target = resolve(CLIENT_CONTENT_ROOT, rel.replace(/^\/+/, ""));
      if (!target.startsWith(CLIENT_CONTENT_ROOT) || !existsSync(target)) {
        sendJson(res, 200, { dir: rel, items: [], rootAvailable: existsSync(CLIENT_CONTENT_ROOT) });
        return;
      }
      const items = readdirSync(target, { withFileTypes: true })
        .filter((d) => !d.name.startsWith("."))
        .slice(0, 120)
        .map((d) => {
          const full = join(target, d.name);
          const isMedia = /\.(mp4|mov|m4v|jpg|jpeg|png|webp|mp3|wav)$/i.test(d.name);
          return {
            name: d.name,
            isDir: d.isDirectory(),
            isMedia,
            path: full,
            relPath: full.slice(CLIENT_CONTENT_ROOT.length + 1),
          };
        });
      sendJson(res, 200, { dir: rel, items, rootAvailable: true });
      return;
    }

    if (req.method === "GET" && pathname === "/api/stock") {
      const q = reqUrl.searchParams.get("q") ?? "";
      const kind = (reqUrl.searchParams.get("kind") ?? "video") as StockMediaKind;
      if (!q.trim()) {
        sendJson(res, 200, { results: [], configuredProviders: [] });
        return;
      }
      const data = await searchAllStock(q, kind);
      sendJson(res, 200, data);
      return;
    }

    const downloadStockMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/download-stock$/);
    if (req.method === "POST" && downloadStockMatch) {
      const jobId = downloadStockMatch[1];
      const body = (await readJsonBody(req)) as { url: string; id: string };
      const assetsDir = resolve(REPO_ROOT, "jobs", jobId, "assets");
      mkdirSync(assetsDir, { recursive: true });
      const localPath = await materializeAsset(body.url, REPO_ROOT, assetsDir, `stock-${body.id}`);
      sendJson(res, 200, { ok: true, localPath });
      return;
    }

    if (req.method === "GET" && pathname === "/api/file") {
      const requested = reqUrl.searchParams.get("path") ?? "";
      const abs = resolve(requested);
      const allowedRoots = [REPO_ROOT, CLIENT_CONTENT_ROOT];
      if (!allowedRoots.some((r) => abs.startsWith(r))) {
        res.writeHead(403);
        res.end("Forbidden path");
        return;
      }
      serveFileWithRange(req, res, abs);
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/jobs/")) {
      const rel = pathname.slice("/jobs/".length);
      const target = resolve(REPO_ROOT, "jobs", rel);
      if (!target.startsWith(resolve(REPO_ROOT, "jobs"))) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      serveFileWithRange(req, res, target);
      return;
    }

    // Serve built web/dist UI in standalone mode
    const webDist = resolve(REPO_ROOT, "web", "dist");
    if (existsSync(webDist)) {
      const target = pathname === "/" ? resolve(webDist, "index.html") : resolve(webDist, pathname.slice(1));
      if (target.startsWith(webDist) && existsSync(target) && statSync(target).isFile()) {
        serveFileWithRange(req, res, target);
        return;
      }
      serveFileWithRange(req, res, resolve(webDist, "index.html"));
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  } catch (err) {
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
});

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`ReelCraft Local Studio API running at http://127.0.0.1:${PORT}`);
  });
}
