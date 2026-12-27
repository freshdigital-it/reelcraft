import { z } from "zod";
import { BlenderPresetConfigSchema, type BlenderPresetConfig, type BlenderSpec } from "./types.js";

export interface BuiltinBlenderPreset {
  slug: string;
  name: string;
  description: string;
  config: BlenderPresetConfig;
}

/**
 * Worker-safe & Node-safe catalog of ReelCraft Blender presets,
 * aligned with containers/blender/presets/*.json.
 */
export const BUILTIN_BLENDER_PRESETS: readonly BuiltinBlenderPreset[] = Object.freeze([
  {
    slug: "explainer-9x16",
    name: "Explainer 9:16",
    description: "Vertical 9:16 3D explainer scene with AgX color transform and fast EEVEE preview.",
    config: BlenderPresetConfigSchema.parse({
      engine: "EEVEE",
      device: "METAL",
      samples: 24,
      colorTransform: "AgX",
      width: 1080,
      height: 1920,
      fps: 30,
      transparentBg: false,
      preset: "turntable",
      frameStart: 1,
      frameEnd: 90,
      params: {
        accentHex: "#14B8A6",
        cameraDistance: 3.4,
        cameraElevationDeg: 14,
        orbitDegrees: 35,
        keyLightEnergy: 420,
        fillLightEnergy: 160,
        rimLightEnergy: 280,
      },
      qa: {
        previewScale: 0.5,
        contactSheetCellWidth: 512,
        keyframePercentages: [0, 33, 66, 100],
      },
    }),
  },
  {
    slug: "packshot-studio",
    name: "Packshot Studio",
    description: "Commercial product packshot with transparent alpha background for Remotion compositing.",
    config: BlenderPresetConfigSchema.parse({
      engine: "CYCLES",
      device: "METAL",
      samples: 48,
      colorTransform: "AgX",
      width: 1080,
      height: 1920,
      fps: 30,
      transparentBg: true,
      preset: "turntable",
      frameStart: 1,
      frameEnd: 120,
      params: {
        accentHex: "#F59E0B",
        cameraDistance: 2.8,
        cameraElevationDeg: 10,
        orbitDegrees: 60,
        keyLightEnergy: 550,
        fillLightEnergy: 200,
        rimLightEnergy: 380,
      },
      qa: {
        previewScale: 0.5,
        contactSheetCellWidth: 512,
        keyframePercentages: [0, 33, 66, 100],
      },
    }),
  },
  {
    slug: "cad-turntable",
    name: "CAD Turntable",
    description: "Build123d/CadQuery exported .glb mechanical part 360 turntable (1280x1280).",
    config: BlenderPresetConfigSchema.parse({
      engine: "CYCLES",
      device: "METAL",
      samples: 32,
      colorTransform: "AgX",
      width: 1280,
      height: 1280,
      fps: 30,
      transparentBg: false,
      preset: "turntable",
      frameStart: 1,
      frameEnd: 120,
      params: {
        accentHex: "#3B82F6",
        cameraDistance: 3.2,
        cameraElevationDeg: 22,
        orbitDegrees: 360,
        keyLightEnergy: 480,
        fillLightEnergy: 220,
        rimLightEnergy: 300,
      },
      qa: {
        previewScale: 0.5,
        contactSheetCellWidth: 512,
        keyframePercentages: [0, 25, 50, 75],
      },
    }),
  },
]);

export function getBuiltinBlenderPreset(slug: string): BuiltinBlenderPreset | null {
  return BUILTIN_BLENDER_PRESETS.find((p) => p.slug === slug) ?? null;
}

export const BlenderPresetOverrideSchema = z.record(z.string(), z.unknown());

/**
 * Merges a named Blender preset with explicit per-scene overrides.
 */
export function resolveBlenderSpecWithPreset(
  presetSlug: string | null | undefined,
  overrides: Partial<BlenderSpec> = {},
): BlenderSpec {
  const builtin = presetSlug ? getBuiltinBlenderPreset(presetSlug) : null;
  if (!builtin) {
    return BlenderPresetConfigSchema.omit({ device: true, qa: true }).parse(overrides);
  }
  const { device: _device, qa: _qa, ...baseSpec } = builtin.config;
  const mergedParams = {
    ...(baseSpec.params ?? {}),
    ...(overrides.params ?? {}),
  };
  return BlenderPresetConfigSchema.omit({ device: true, qa: true }).parse({
    ...baseSpec,
    ...overrides,
    params: mergedParams,
  });
}
