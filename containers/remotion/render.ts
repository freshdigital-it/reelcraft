import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { computeVoCacheKey } from "../../src/elevenlabs.js";
import { runRenderPipeline } from "../../src/pipeline.js";
import { BrandKitSchema, VideoSpecSchema } from "../../src/types.js";
import { downloadToFile, readJson, sendJson, uploadArtifact } from "./validate.js";

export async function handleRender(req: IncomingMessage, res: ServerResponse): Promise<void> {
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
      signal: AbortSignal.timeout(30_000),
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
        signal: AbortSignal.timeout(15_000),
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
