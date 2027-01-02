import type { BlenderSpec, VideoSpec } from "../types.js";

export interface RenderDispatchRequest {
  runId: string;
  jobId: string;
  spec: VideoSpec;
  brandJson: string;
  callbackBaseUrl: string;
  callbackToken?: string;
  cachedVoUrl?: string;
  cachedAlignmentUrl?: string;
  cachedVoTextHash?: string;
  assetUrlMap: Record<string, string>;
}

export interface BlenderDispatchRequest {
  runId: string;
  jobId: string;
  sceneId: string;
  blender: BlenderSpec;
  sceneAssetUrl?: string;
  scriptAssetUrl?: string;
  callbackBaseUrl: string;
  callbackToken: string;
}

export interface RenderDispatchReceipt {
  accepted: boolean;
  provider: "cloudflare" | "local-mac" | "runpod";
  externalJobId?: string;
  message: string;
}

/**
 * Pluggable render backend contract shared by:
 * - Cloudflare Containers (RemotionRenderContainer / BlenderRenderContainer)
 * - Local-Mac outbound pull runner (queue-backed)
 * - Phase 2 RunPod Serverless GPU adapter (non-GCP)
 */
export interface RenderWorkerAdapter {
  readonly provider: "cloudflare" | "local-mac" | "runpod";
  isAvailable(): Promise<boolean>;
  dispatchVideoRender(req: RenderDispatchRequest): Promise<RenderDispatchReceipt>;
  dispatchBlenderRender?(req: BlenderDispatchRequest): Promise<RenderDispatchReceipt>;
}

export interface RunPodAdapterConfig {
  apiKey?: string;
  endpointId?: string;
}

/**
 * Phase 2 pluggable adapter for RunPod Serverless (RTX 4090 / L40S Cycles OptiX).
 * Ready for manual override once RUNPOD_API_KEY and RUNPOD_ENDPOINT_ID are configured.
 */
export class RunPodServerlessAdapter implements RenderWorkerAdapter {
  readonly provider = "runpod" as const;

  constructor(private readonly config: RunPodAdapterConfig) {}

  async isAvailable(): Promise<boolean> {
    return Boolean(this.config.apiKey && this.config.endpointId);
  }

  async dispatchVideoRender(req: RenderDispatchRequest): Promise<RenderDispatchReceipt> {
    if (!this.config.apiKey || !this.config.endpointId) {
      throw new Error(
        "RunPod Serverless not configured (missing RUNPOD_API_KEY or RUNPOD_ENDPOINT_ID)",
      );
    }
    const resp = await fetch(`https://api.runpod.ai/v2/${this.config.endpointId}/run`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input: {
          mode: "video-render",
          ...req,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      throw new Error(`RunPod dispatch failed (${resp.status}): ${await resp.text()}`);
    }
    const data = (await resp.json()) as { id?: string; status?: string };
    return {
      accepted: true,
      provider: "runpod",
      externalJobId: data.id,
      message: `Dispatched to RunPod Serverless (${data.id ?? "queued"})`,
    };
  }

  async dispatchBlenderRender(req: BlenderDispatchRequest): Promise<RenderDispatchReceipt> {
    if (!this.config.apiKey || !this.config.endpointId) {
      throw new Error(
        "RunPod Serverless not configured (missing RUNPOD_API_KEY or RUNPOD_ENDPOINT_ID)",
      );
    }
    const resp = await fetch(`https://api.runpod.ai/v2/${this.config.endpointId}/run`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input: {
          mode: "blender-render",
          ...req,
        },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      throw new Error(`RunPod Blender dispatch failed (${resp.status}): ${await resp.text()}`);
    }
    const data = (await resp.json()) as { id?: string };
    return {
      accepted: true,
      provider: "runpod",
      externalJobId: data.id,
      message: `Dispatched Blender scene ${req.sceneId} to RunPod (${data.id ?? "queued"})`,
    };
  }
}
