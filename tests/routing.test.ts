import { describe, expect, it } from "vitest";
import { classifyRenderWorkload, resolveRenderDispatch } from "../src/routing.js";
import { BrandKitSchema, VideoSpecSchema } from "../src/types.js";
import { validateVideoSpecObject } from "../src/validator-core.js";

const baseBrand = BrandKitSchema.parse({
  slug: "demo-studio",
  name: "Demo Studio Detailing",
  googleDriveFolderId: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
  logoSrc: "r2:brands/demo-studio/logo.png",
});

function makeSpec(overrides: Record<string, unknown> = {}) {
  return VideoSpecSchema.parse({
    jobId: "test-job-1",
    client: "demo-studio",
    template: "SceneComposer",
    scenes: [
      {
        id: "sc-1",
        type: "footage",
        durationSec: 4,
        mediaSrc: "gdrive:file123",
      },
    ],
    hook: { text: "Proteksi cat mobil terbaik", durationSec: 2.5 },
    outro: { bgImage: "gdrive:outro123", headline: "Booking sekarang", durationSec: 3 },
    vo: { text: "Rawat cat mobil Anda bersama Demo Studio Detailing." },
    ...overrides,
  });
}

describe("Schema v2.1 & Validator Core", () => {
  it("accepts gdrive:, r2:, contentTaskId, renderTarget, and blender-3d", () => {
    const spec = makeSpec({
      contentTaskId: "task-1234",
      renderTarget: "auto",
      scenes: [
        {
          id: "sc-3d",
          type: "blender-3d",
          durationSec: 3,
          blender: { engine: "WORKBENCH", samples: 16, durationSec: 3, outputKind: "mp4" },
        },
      ],
    });
    const res = validateVideoSpecObject(spec, baseBrand);
    expect(res.errors).toEqual([]);
    expect(spec.contentTaskId).toBe("task-1234");
    expect(baseBrand.googleDriveFolderId).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz");
  });

  it("rejects em-dash in copywriting fields", () => {
    const spec = makeSpec({
      hook: { text: "Proteksi \u2014 terbaik", durationSec: 2.5 },
    });
    const res = validateVideoSpecObject(spec, baseBrand);
    expect(res.errors.some((e) => e.includes("Em-dash"))).toBe(true);
  });

  it("rejects blender-3d scene missing both blender config and mediaSrc", () => {
    const spec = makeSpec({
      scenes: [{ id: "sc-empty", type: "blender-3d", durationSec: 2 }],
    });
    const res = validateVideoSpecObject(spec, baseBrand);
    expect(res.errors.some((e) => e.includes("blender-3d"))).toBe(true);
  });
});

describe("3-Tier Render Routing (Cloudflare / Local-Mac / HOLD -> RunPod)", () => {
  it("routes standard Remotion and lightweight Blender <= 4s to cloudflare", () => {
    const spec = makeSpec({
      scenes: [
        {
          id: "sc-3d-light",
          type: "blender-3d",
          durationSec: 3,
          blender: { engine: "WORKBENCH", samples: 16, durationSec: 3, outputKind: "mp4" },
        },
      ],
    });
    const cls = classifyRenderWorkload(spec);
    expect(cls.tier).toBe("light");
    expect(cls.requiresBlender).toBe(true);

    const decision = resolveRenderDispatch(spec, {
      localMacOnline: false,
      runpodConfigured: false,
    });
    expect(decision.action).toBe("dispatch");
    if (decision.action === "dispatch") {
      expect(decision.provider).toBe("cloudflare");
    }
  });

  it("routes heavy Blender Cycles job to local-mac when online", () => {
    const spec = makeSpec({
      scenes: [
        {
          id: "sc-3d-heavy",
          type: "blender-3d",
          durationSec: 8,
          blender: { engine: "CYCLES", samples: 128, durationSec: 8, outputKind: "mp4" },
        },
      ],
    });
    const cls = classifyRenderWorkload(spec);
    expect(cls.tier).toBe("heavy");
    expect(cls.reasons.length).toBeGreaterThanOrEqual(2);

    const decision = resolveRenderDispatch(spec, {
      localMacOnline: true,
      localMacRunnerId: "mac-local-01",
      runpodConfigured: true,
    });
    expect(decision.action).toBe("dispatch");
    if (decision.action === "dispatch") {
      expect(decision.provider).toBe("local-mac");
    }
  });

  it("puts heavy job into HOLD (waiting_for_runner) when local-mac is offline — NEVER auto-charges RunPod", () => {
    const spec = makeSpec({
      scenes: [
        {
          id: "sc-3d-heavy",
          type: "blender-3d",
          durationSec: 10,
          blender: { engine: "CYCLES", samples: 64, durationSec: 10, outputKind: "mp4" },
        },
      ],
    });
    const decision = resolveRenderDispatch(spec, {
      localMacOnline: false,
      runpodConfigured: true, // Even when RunPod IS configured, auto mode MUST HOLD!
    });
    expect(decision.action).toBe("hold");
    if (decision.action === "hold") {
      expect(decision.status).toBe("waiting_for_runner");
      expect(decision.manualOverrideTarget).toBe("cloud-gpu");
    }
  });

  it("dispatches to runpod only on explicit cloud-gpu override when configured", () => {
    const spec = makeSpec();
    const unconfigured = resolveRenderDispatch(
      spec,
      { localMacOnline: false, runpodConfigured: false },
      "cloud-gpu",
    );
    expect(unconfigured.action).toBe("hold");

    const configured = resolveRenderDispatch(
      spec,
      { localMacOnline: false, runpodConfigured: true },
      "cloud-gpu",
    );
    expect(configured.action).toBe("dispatch");
    if (configured.action === "dispatch") {
      expect(configured.provider).toBe("runpod");
    }
  });
});
