import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RenderDispatchRequest } from "../adapters/render-worker.js";
import { findBlenderBinary } from "../blender.js";
import { computeVoCacheKey } from "../elevenlabs.js";
import { isSameOriginUrl, runRenderPipeline } from "../pipeline.js";
import { BrandKitSchema, VideoSpecSchema } from "../types.js";

export { findBlenderBinary };

export interface MacRunnerConfig {
  cloudUrl: string;
  apiToken: string;
  runnerId: string;
  heartbeatIntervalMs: number;
  pollIntervalMs: number;
  concurrency: number;
}

export function detectMacCapabilities(): string[] {
  const caps = ["remotion", "ffmpeg"];
  if (process.platform === "darwin") {
    caps.push("videotoolbox", "apple-silicon-metal");
  }
  if (findBlenderBinary()) {
    caps.push("blender", "blender-metal");
  }
  return caps;
}

async function downloadFile(
  url: string,
  dest: string,
  token: string,
  trustedOrigin: string,
): Promise<void> {
  const headers: Record<string, string> = {};
  if (token && isSameOriginUrl(url, trustedOrigin)) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(url, { headers, signal: AbortSignal.timeout(120_000) });
  if (!resp.ok) throw new Error(`Download failed (${resp.status}) for ${url}`);
  writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
}

async function uploadArtifact(
  cloudUrl: string,
  runId: string,
  artifact: string,
  filePath: string,
  contentType: string,
  token: string,
): Promise<string> {
  const url = `${cloudUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(runId)}/upload?artifact=${encodeURIComponent(artifact)}`;
  const buf = readFileSync(filePath);
  const resp = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": contentType,
      "Content-Length": String(buf.byteLength),
    },
    body: buf,
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok) {
    throw new Error(`Upload artifact ${artifact} failed (${resp.status}): ${await resp.text()}`);
  }
  const data = (await resp.json()) as { r2Key: string };
  return data.r2Key;
}

export async function sendHeartbeat(
  cfg: MacRunnerConfig,
  activeJobId: string | null = null,
): Promise<void> {
  const resp = await fetch(`${cfg.cloudUrl.replace(/\/+$/, "")}/api/runners/heartbeat`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      runnerId: cfg.runnerId,
      runnerType: "local-mac",
      hostname: hostname(),
      capabilities: detectMacCapabilities(),
      activeJobId,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    throw new Error(`Heartbeat failed (${resp.status}): ${await resp.text()}`);
  }
}

export async function processClaimedRun(
  cfg: MacRunnerConfig,
  claimed: { runId: string; jobId: string; payload: RenderDispatchRequest },
): Promise<{ ok: boolean; error?: string }> {
  const workDir = resolve(tmpdir(), `reelcraft-mac-${claimed.runId}`);
  mkdirSync(workDir, { recursive: true });
  const logs: string[] = [`[local-mac:${cfg.runnerId}] Claimed run ${claimed.runId}`];

  try {
    await sendHeartbeat(cfg, claimed.jobId);
    const spec = VideoSpecSchema.parse(claimed.payload.spec);
    const brand = BrandKitSchema.parse(JSON.parse(claimed.payload.brandJson));

    // runRenderPipeline now executes Blender 3D scenes & overlays directly AFTER VO Beat-Sync using Metal GPU
    const finalSpec = spec;
    const specPath = resolve(workDir, "video-spec.json");
    writeFileSync(specPath, JSON.stringify(finalSpec, null, 2));

    // Pre-hydrate cached VO if present in R2
    if (
      claimed.payload.cachedVoUrl &&
      claimed.payload.cachedAlignmentUrl &&
      claimed.payload.cachedVoTextHash
    ) {
      try {
        await downloadFile(
          claimed.payload.cachedVoUrl,
          resolve(workDir, "vo.mp3"),
          cfg.apiToken,
          cfg.cloudUrl,
        );
        await downloadFile(
          claimed.payload.cachedAlignmentUrl,
          resolve(workDir, "vo-alignment.json"),
          cfg.apiToken,
          cfg.cloudUrl,
        );
        writeFileSync(
          resolve(workDir, "vo-meta.json"),
          JSON.stringify({ voHash: claimed.payload.cachedVoTextHash }),
        );
        logs.push("[local-mac] Reused cached VO from R2");
      } catch (err) {
        logs.push(`VO pre-hydrate skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const result = await runRenderPipeline(specPath, {
      concurrency: cfg.concurrency,
      brandOverride: brand,
      workDir,
      assetUrlMap: claimed.payload.assetUrlMap,
      authToken: cfg.apiToken,
      authOrigin: cfg.cloudUrl,
      onProgress: (m) => logs.push(m),
    });

    const mp4R2Key = await uploadArtifact(
      cfg.cloudUrl,
      claimed.runId,
      "mp4",
      result.finalMp4,
      "video/mp4",
      cfg.apiToken,
    );
    const contactSheetR2Key = await uploadArtifact(
      cfg.cloudUrl,
      claimed.runId,
      "contact-sheet",
      result.contactSheet,
      "image/png",
      cfg.apiToken,
    );
    const voR2Key = await uploadArtifact(
      cfg.cloudUrl,
      claimed.runId,
      "vo",
      result.voAudioPath,
      "audio/mpeg",
      cfg.apiToken,
    );
    const voAlignmentR2Key = await uploadArtifact(
      cfg.cloudUrl,
      claimed.runId,
      "vo-alignment",
      result.voAlignmentPath,
      "application/json",
      cfg.apiToken,
    );

    const completeResp = await fetch(
      `${cfg.cloudUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(claimed.runId)}/complete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ok: true,
          logs,
          qcReport: result.qcReport,
          mp4R2Key,
          contactSheetR2Key,
          voR2Key,
          voAlignmentR2Key,
          voTextHash: computeVoCacheKey(finalSpec, brand),
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!completeResp.ok) {
      throw new Error(
        `Complete callback failed (${completeResp.status}): ${await completeResp.text()}`,
      );
    }

    await sendHeartbeat(cfg, null);
    return { ok: true };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    logs.push(`Error: ${errorMsg}`);
    await fetch(
      `${cfg.cloudUrl.replace(/\/+$/, "")}/api/runners/${encodeURIComponent(claimed.runId)}/complete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ok: false, error: errorMsg, logs }),
        signal: AbortSignal.timeout(15_000),
      },
    ).catch(() => {});
    await sendHeartbeat(cfg, null).catch(() => {});
    return { ok: false, error: errorMsg };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function pollOnce(
  cfg: MacRunnerConfig,
  onActiveJobChange?: (jobId: string | null) => void,
): Promise<boolean> {
  await sendHeartbeat(cfg, null);
  const resp = await fetch(`${cfg.cloudUrl.replace(/\/+$/, "")}/api/runners/claim`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ runnerId: cfg.runnerId, provider: "local-mac" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!resp.ok) {
    throw new Error(`Claim failed (${resp.status}): ${await resp.text()}`);
  }
  const data = (await resp.json()) as {
    claimed: boolean;
    runId?: string;
    jobId?: string;
    payload?: RenderDispatchRequest;
  };
  if (!data.claimed || !data.runId || !data.jobId || !data.payload) {
    return false;
  }
  onActiveJobChange?.(data.jobId);
  try {
    const outcome = await processClaimedRun(cfg, {
      runId: data.runId,
      jobId: data.jobId,
      payload: data.payload,
    });
    console.log(
      `[local-mac] Run ${data.runId} (${data.jobId}) finished: ${outcome.ok ? "PASS" : `FAIL (${outcome.error})`}`,
    );
  } finally {
    onActiveJobChange?.(null);
  }
  return true;
}

async function main(): Promise<void> {
  const cloudUrl = process.env.REELCRAFT_CLOUD_URL;
  const apiToken = process.env.REELCRAFT_API_TOKEN;
  if (!cloudUrl || !apiToken) {
    console.error("REELCRAFT_CLOUD_URL and REELCRAFT_API_TOKEN are required.");
    process.exit(1);
  }

  const cfg: MacRunnerConfig = {
    cloudUrl,
    apiToken,
    runnerId: process.env.REELCRAFT_RUNNER_ID || `mac-${hostname()}`,
    heartbeatIntervalMs: Number.parseInt(process.env.REELCRAFT_HEARTBEAT_MS ?? "30000", 10),
    pollIntervalMs: Number.parseInt(process.env.REELCRAFT_POLL_MS ?? "5000", 10),
    concurrency: Number.parseInt(process.env.REELCRAFT_CONCURRENCY ?? "2", 10),
  };

  console.log(
    `ReelCraft Local-Mac Outbound Runner started (${cfg.runnerId}) -> ${cfg.cloudUrl} | caps=${detectMacCapabilities().join(",")}`,
  );

  if (process.argv.includes("--once")) {
    await pollOnce(cfg);
    return;
  }

  let currentActiveJobId: string | null = null;
  const hb = setInterval(() => {
    void sendHeartbeat(cfg, currentActiveJobId).catch((e) => console.error("[heartbeat]", e.message));
  }, cfg.heartbeatIntervalMs);

  const shutdown = () => {
    clearInterval(hb);
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Sequential outbound poll loop
  while (true) {
    try {
      const processed = await pollOnce(cfg, (id) => {
        currentActiveJobId = id;
      });
      if (!processed) {
        await new Promise((r) => setTimeout(r, cfg.pollIntervalMs));
      }
    } catch (err) {
      console.error("[poll]", err instanceof Error ? err.message : String(err));
      await new Promise((r) => setTimeout(r, cfg.pollIntervalMs));
    }
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
