import type { BlenderSpec, RenderTarget, VideoSpec } from "./types.js";
import { normalizeScenes } from "./validator-core.js";

export type WorkloadTier = "light" | "heavy";

export type ResolvedRenderAction =
  | {
      action: "dispatch";
      provider: "cloudflare" | "local-mac" | "runpod";
      tier: WorkloadTier;
      requiresBlender: boolean;
      reasons: string[];
    }
  | {
      action: "hold";
      status: "waiting_for_runner";
      tier: WorkloadTier;
      requiresBlender: boolean;
      holdReason: string;
      reasons: string[];
      manualOverrideTarget: "cloud-gpu";
    };

export interface RunnerAvailability {
  localMacOnline: boolean;
  localMacRunnerId?: string;
  localMacLastHeartbeatAt?: string;
  runpodConfigured: boolean;
}

export interface WorkloadClassification {
  tier: WorkloadTier;
  requiresBlender: boolean;
  blenderSpecs: Array<{ sceneId: string; blender: BlenderSpec }>;
  totalDurationSec: number;
  reasons: string[];
}

const LIGHT_BLENDER_MAX_DURATION_SEC = 4;
const LIGHT_BLENDER_MAX_FRAMES = 120;
const LIGHT_BLENDER_MAX_CYCLES_SAMPLES = 32;
const LIGHT_MAX_PIXELS = 1080 * 1920;
const LIGHT_MAX_VIDEO_DURATION_SEC = 120;

export function classifyRenderWorkload(spec: VideoSpec): WorkloadClassification {
  const scenes = normalizeScenes(spec);
  const reasons: string[] = [];
  const blenderSpecs: Array<{ sceneId: string; blender: BlenderSpec }> = [];

  const totalDurationSec =
    scenes.reduce((acc, s) => acc + s.durationSec, 0) + spec.outro.durationSec;

  if (spec.width * spec.height > LIGHT_MAX_PIXELS) {
    reasons.push(`Resolution ${spec.width}x${spec.height} exceeds 1080p standard tier`);
  }
  if (totalDurationSec > LIGHT_MAX_VIDEO_DURATION_SEC) {
    reasons.push(`Total duration ${totalDurationSec.toFixed(1)}s exceeds ${LIGHT_MAX_VIDEO_DURATION_SEC}s`);
  }

  for (const sc of scenes) {
    if (sc.type === "blender-3d" || sc.blender) {
      const b = sc.blender ?? {
        preset: "turntable" as const,
        colorTransform: "AgX" as const,
        engine: "WORKBENCH" as const,
        samples: 16,
        durationSec: sc.durationSec,
        fps: spec.fps,
        width: spec.width,
        height: spec.height,
        outputKind: "mp4" as const,
        transparentBg: false,
      };
      blenderSpecs.push({ sceneId: sc.id, blender: b });

      const frames =
        b.frameStart && b.frameEnd
          ? Math.max(1, b.frameEnd - b.frameStart + 1)
          : Math.ceil(b.durationSec * b.fps);

      if (b.outputKind === "mp4" && b.durationSec > LIGHT_BLENDER_MAX_DURATION_SEC) {
        reasons.push(
          `Blender scene ${sc.id} duration ${b.durationSec}s > ${LIGHT_BLENDER_MAX_DURATION_SEC}s`,
        );
      }
      if (b.outputKind === "mp4" && frames > LIGHT_BLENDER_MAX_FRAMES) {
        reasons.push(`Blender scene ${sc.id} frames ${frames} > ${LIGHT_BLENDER_MAX_FRAMES}`);
      }
      if (b.engine === "CYCLES" && b.samples > LIGHT_BLENDER_MAX_CYCLES_SAMPLES) {
        reasons.push(
          `Blender scene ${sc.id} uses CYCLES ${b.samples} samples (> ${LIGHT_BLENDER_MAX_CYCLES_SAMPLES})`,
        );
      }
      if (b.width * b.height > LIGHT_MAX_PIXELS) {
        reasons.push(`Blender scene ${sc.id} resolution ${b.width}x${b.height} exceeds 1080p`);
      }
    }
  }

  const tier: WorkloadTier = reasons.length > 0 ? "heavy" : "light";
  return {
    tier,
    requiresBlender: blenderSpecs.length > 0,
    blenderSpecs,
    totalDurationSec,
    reasons,
  };
}

export function resolveRenderDispatch(
  spec: VideoSpec,
  availability: RunnerAvailability,
  requestedTarget?: RenderTarget,
): ResolvedRenderAction {
  const classification = classifyRenderWorkload(spec);
  const target: RenderTarget = requestedTarget ?? spec.renderTarget ?? "auto";

  if (target === "cloudflare") {
    return {
      action: "dispatch",
      provider: "cloudflare",
      tier: classification.tier,
      requiresBlender: classification.requiresBlender,
      reasons: classification.reasons,
    };
  }

  if (target === "cloud-gpu") {
    if (!availability.runpodConfigured) {
      return {
        action: "hold",
        status: "waiting_for_runner",
        tier: "heavy",
        requiresBlender: classification.requiresBlender,
        holdReason:
          "RunPod Serverless (Phase 2) belum dikonfigurasi. Set RUNPOD_API_KEY & RUNPOD_ENDPOINT_ID atau jalankan di local-mac.",
        reasons: classification.reasons,
        manualOverrideTarget: "cloud-gpu",
      };
    }
    return {
      action: "dispatch",
      provider: "runpod",
      tier: "heavy",
      requiresBlender: classification.requiresBlender,
      reasons: classification.reasons,
    };
  }

  if (target === "local-mac") {
    if (availability.localMacOnline) {
      return {
        action: "dispatch",
        provider: "local-mac",
        tier: classification.tier,
        requiresBlender: classification.requiresBlender,
        reasons: classification.reasons,
      };
    }
    return {
      action: "hold",
      status: "waiting_for_runner",
      tier: classification.tier,
      requiresBlender: classification.requiresBlender,
      holdReason:
        "Runner local-mac sedang offline. Nyalakan daemon Mac atau klik override manual ke RunPod Cloud GPU.",
      reasons: classification.reasons,
      manualOverrideTarget: "cloud-gpu",
    };
  }

  // target === "auto"
  if (classification.tier === "light") {
    return {
      action: "dispatch",
      provider: "cloudflare",
      tier: "light",
      requiresBlender: classification.requiresBlender,
      reasons: [],
    };
  }

  // Heavy workload in auto mode: prefer local-mac if online; NEVER auto-charge cloud GPU
  if (availability.localMacOnline) {
    return {
      action: "dispatch",
      provider: "local-mac",
      tier: "heavy",
      requiresBlender: classification.requiresBlender,
      reasons: classification.reasons,
    };
  }

  return {
    action: "hold",
    status: "waiting_for_runner",
    tier: "heavy",
    requiresBlender: classification.requiresBlender,
    holdReason:
      "Workload berat terdeteksi dan local-mac sedang offline. Job ditahan (HOLD) agar biaya GPU tidak berjalan otomatis; nyalakan Mac runner atau klik override RunPod.",
    reasons: classification.reasons,
    manualOverrideTarget: "cloud-gpu",
  };
}
