import { DurableObject } from "cloudflare:workers";
import { classifyRenderWorkload } from "../routing.js";
import { VideoSpecSchema } from "../types.js";
import { normalizeScenes } from "../validator-core.js";
import { mintRunCallbackToken } from "./auth.js";
import type {
  BlenderContactSheetRpcPayload,
  BlenderRenderRpcPayload,
  CloudEnv,
  ContainerInspectResponse,
  ContainerRenderResponse,
  DeepIndexContainerResponse,
  DeepIndexRpcPayload,
  InspectAssetRpcPayload,
  StoredDriveIndexWorkflowPayload,
  StoredRenderWorkflowPayload,
} from "./env.js";
import { runIncrementalDriveIndex } from "./media-indexer.js";

async function waitForContainerHealth(
  // fd-be-allow: no-raw-http-without-timeout (TypeScript parameter type signature for DO container port, not an outbound fetch)
  port: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> },
  maxWaitMs = 35_000,
): Promise<void> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    try {
      const res = await port.fetch(
        new Request("http://container/health", {
          method: "GET",
          signal: AbortSignal.timeout(Math.min(5_000, Math.max(1_000, deadline - Date.now()))),
        }),
      );
      if (res.ok) return;
    } catch {
      // Container still booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("CONTAINER_HEALTH_TIMEOUT");
}

export class RemotionRenderContainer extends DurableObject<CloudEnv> {
  private getContainer() {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("REMOTION_CONTAINER_NOT_CONFIGURED");
    }
    return container;
  }

  /**
   * Persists workflow state and schedules a Durable Object alarm so multi-step
   * Blender -> Remotion container execution runs outside the Worker's 30s ctx.waitUntil limit.
   */
  async enqueueRenderWorkflow(payload: StoredRenderWorkflowPayload): Promise<{ queued: true }> {
    await this.ctx.storage.put("pending_render", payload);
    await this.ctx.storage.setAlarm(Date.now() + 50);
    return { queued: true };
  }

  async enqueueDriveIndexWorkflow(
    payload: StoredDriveIndexWorkflowPayload,
  ): Promise<{ queued: true }> {
    await this.ctx.storage.put("pending_drive_index", payload);
    await this.ctx.storage.setAlarm(Date.now() + 50);
    return { queued: true };
  }

  async alarm(): Promise<void> {
    const drivePayload =
      await this.ctx.storage.get<StoredDriveIndexWorkflowPayload>("pending_drive_index");
    if (drivePayload) {
      await this.ctx.storage.delete("pending_drive_index");
      try {
        const res = await runIncrementalDriveIndex(
          this.env,
          drivePayload.clientSlug,
          drivePayload.origin,
          { maxFiles: drivePayload.maxFiles, force: drivePayload.force },
          (p) => this.deepIndexAsset(p),
        );
        console.log(
          JSON.stringify({
            event: "drive_index.completed",
            ts: new Date().toISOString(),
            clientSlug: drivePayload.clientSlug,
            ...res,
          }),
        );
      } catch (err) {
        console.error(
          JSON.stringify({
            event: "drive_index.error",
            ts: new Date().toISOString(),
            clientSlug: drivePayload.clientSlug,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }

    const payload = await this.ctx.storage.get<StoredRenderWorkflowPayload>("pending_render");
    if (!payload) return;
    await this.ctx.storage.delete("pending_render");

    try {
      const spec = VideoSpecSchema.parse(JSON.parse(payload.specJson));
      const callbackToken = this.env.REELCRAFT_API_TOKEN
        ? await mintRunCallbackToken(this.env.REELCRAFT_API_TOKEN, payload.runId, 3600)
        : "";

      const updatedScenes = normalizeScenes(spec).map((s) => ({ ...s }));
      const updatedUrlMap: Record<string, string> = { ...payload.assetUrlMap };

      const classification = classifyRenderWorkload(spec);
      if (classification.requiresBlender) {
        for (const item of classification.blenderSpecs) {
          const targetScene = updatedScenes.find((s) => s.id === item.sceneId);
          if (targetScene?.mediaSrc) continue;

          const bStub = this.env.BLENDER_RENDERER.get(
            this.env.BLENDER_RENDERER.idFromName(`${payload.runId}-${item.sceneId}`),
          );
          const bRes = await bStub.renderBlenderScene({
            runId: payload.runId,
            jobId: spec.jobId,
            sceneId: item.sceneId,
            blenderJson: JSON.stringify(item.blender),
            sceneAssetUrl: item.blender.sceneSrc ? updatedUrlMap[item.blender.sceneSrc] : undefined,
            modelAssetUrl: item.blender.modelSrc ? updatedUrlMap[item.blender.modelSrc] : undefined,
            scriptAssetUrl: item.blender.scriptSrc
              ? updatedUrlMap[item.blender.scriptSrc]
              : undefined,
            callbackBaseUrl: payload.origin,
            callbackToken,
          });
          if (!bRes.ok || !bRes.r2Key) {
            throw new Error(
              `Blender scene ${item.sceneId} failed: ${bRes.error ?? "missing r2Key"}`,
            );
          }
          const r2Ref = `r2:${bRes.r2Key}`;
          updatedUrlMap[r2Ref] = `${payload.origin}/media/${encodeURIComponent(bRes.r2Key)}`;
          if (targetScene) {
            targetScene.mediaSrc = r2Ref;
          }
        }
      }

      const finalSpec = classification.requiresBlender
        ? { ...spec, template: "SceneComposer" as const, scenes: updatedScenes }
        : spec;

      const result = await this.renderJob(
        JSON.stringify({
          runId: payload.runId,
          jobId: payload.jobId,
          spec: finalSpec,
          brandJson: payload.brandJson,
          callbackBaseUrl: payload.origin,
          callbackToken,
          cachedVoUrl: payload.cachedVoUrl,
          cachedAlignmentUrl: payload.cachedAlignmentUrl,
          cachedVoTextHash: payload.cachedVoTextHash,
          assetUrlMap: updatedUrlMap,
          elevenlabsApiKey: this.env.ELEVENLABS_API_KEY,
          elevenlabsVoiceId: this.env.ELEVENLABS_VOICE_ID,
        }),
      );

      if (!result.ok) {
        throw new Error(result.error || "Remotion container returned error");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failTime = new Date().toISOString();
      await this.env.REELCRAFT_DB.prepare(
        `UPDATE render_runs SET status = 'error', error = ?, finished_at = ? WHERE run_id = ?`,
      )
        .bind(msg, failTime, payload.runId)
        .run();
      await this.env.REELCRAFT_DB.prepare(
        `UPDATE jobs SET render_status = 'error', render_error = ?, render_logs_json = ?, updated_at = ? WHERE job_id = ?`,
      )
        .bind(
          msg,
          JSON.stringify([...payload.initialLogs, `[${failTime}] Error: ${msg}`]),
          failTime,
          payload.jobId,
        )
        .run();
      console.error(
        JSON.stringify({
          event: "render.do_workflow_error",
          ts: failTime,
          runId: payload.runId,
          jobId: payload.jobId,
          error: msg,
        }),
      );
    }
  }

  async renderJob(payloadJson: string): Promise<ContainerRenderResponse> {
    const container = this.getContainer();
    try {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      const port = container.getTcpPort(8080);
      await waitForContainerHealth(port);

      const res = await port.fetch(
        new Request("http://container/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payloadJson,
        }),
      );
      const data = (await res.json().catch(() => ({}))) as ContainerRenderResponse;
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `REMOTION_CONTAINER_HTTP_${res.status}`,
        };
      }
      return data;
    } finally {
      try {
        await container.destroy();
      } catch {
        // Scale-to-zero best effort
      }
    }
  }

  async inspectAsset(payload: InspectAssetRpcPayload): Promise<ContainerInspectResponse> {
    const container = this.getContainer();
    try {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      const port = container.getTcpPort(8080);
      await waitForContainerHealth(port);

      const res = await port.fetch(
        new Request("http://container/inspect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      const data = (await res.json().catch(() => ({}))) as ContainerInspectResponse;
      if (!res.ok) {
        return {
          ok: false,
          durationSec: 0,
          width: 0,
          height: 0,
          error: data.error || `INSPECT_CONTAINER_HTTP_${res.status}`,
        };
      }
      return data;
    } finally {
      try {
        await container.destroy();
      } catch {
        // Scale-to-zero best effort
      }
    }
  }

  async deepIndexAsset(payload: DeepIndexRpcPayload): Promise<DeepIndexContainerResponse> {
    const container = this.getContainer();
    try {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      const port = container.getTcpPort(8080);
      await waitForContainerHealth(port);

      const res = await port.fetch(
        new Request("http://container/deep-index", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      );
      const data = (await res.json().catch(() => ({}))) as DeepIndexContainerResponse;
      if (!res.ok) {
        return {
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
          error: data.error || `DEEP_INDEX_CONTAINER_HTTP_${res.status}`,
        };
      }
      return data;
    } finally {
      try {
        await container.destroy();
      } catch {
        // Scale-to-zero best effort
      }
    }
  }
}

export class BlenderRenderContainer extends DurableObject<CloudEnv> {
  private getContainer() {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("BLENDER_CONTAINER_NOT_CONFIGURED");
    }
    return container;
  }

  async renderBlenderScene(payload: BlenderRenderRpcPayload): Promise<ContainerRenderResponse> {
    const container = this.getContainer();
    try {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      const port = container.getTcpPort(8080);
      await waitForContainerHealth(port, 45_000);

      const res = await port.fetch(
        new Request("http://container/render", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...payload,
            blender: JSON.parse(payload.blenderJson),
          }),
        }),
      );
      const data = (await res.json().catch(() => ({}))) as ContainerRenderResponse;
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `BLENDER_CONTAINER_HTTP_${res.status}`,
        };
      }
      return data;
    } finally {
      try {
        await container.destroy();
      } catch {
        // Scale-to-zero best effort
      }
    }
  }

  async renderContactSheet(
    payload: BlenderContactSheetRpcPayload,
  ): Promise<ContainerRenderResponse> {
    const container = this.getContainer();
    try {
      if (!container.running) {
        container.start({ enableInternet: true });
      }
      const port = container.getTcpPort(8080);
      await waitForContainerHealth(port, 45_000);

      const res = await port.fetch(
        new Request("http://container/contact-sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...payload,
            blender: JSON.parse(payload.blenderJson),
          }),
        }),
      );
      const data = (await res.json().catch(() => ({}))) as ContainerRenderResponse;
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || `BLENDER_CONTACT_SHEET_HTTP_${res.status}`,
        };
      }
      return data;
    } finally {
      try {
        await container.destroy();
      } catch {
        // Scale-to-zero best effort
      }
    }
  }
}
