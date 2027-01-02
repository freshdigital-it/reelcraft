import { z } from "zod";

export const KeyframeSchema = z.object({
  atProgress: z.number().min(0).max(1),
  x: z.number().default(0),
  y: z.number().default(0),
  scale: z.number().positive().default(1),
  rotation: z.number().default(0),
  opacity: z.number().min(0).max(1).default(1),
  easing: z.enum(["linear", "ease-in-out", "spring"]).default("ease-in-out"),
  bezier: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
});

export type Keyframe = z.infer<typeof KeyframeSchema>;

export const BlenderSpecSchema = z.object({
  sceneSrc: z.string().optional(),
  modelSrc: z.string().optional(),
  scriptSrc: z.string().optional(),
  preset: z.enum(["turntable", "exploded-layers", "badge-3d", "custom"]).default("turntable"),
  colorTransform: z.enum(["AgX", "Filmic", "Standard"]).default("AgX"),
  engine: z.enum(["WORKBENCH", "EEVEE", "CYCLES"]).default("EEVEE"),
  samples: z.number().int().positive().default(32),
  durationSec: z.number().positive().default(3),
  fps: z.number().int().positive().default(30),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  outputKind: z.enum(["mp4", "png"]).default("mp4"),
  transparentBg: z.boolean().default(false),
  frameStart: z.number().int().min(1).optional(),
  frameEnd: z.number().int().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type BlenderSpec = z.infer<typeof BlenderSpecSchema>;

export const RenderTargetSchema = z.enum(["auto", "cloudflare", "local-mac", "cloud-gpu"]);
export type RenderTarget = z.infer<typeof RenderTargetSchema>;

export const CropAnchorSchema = z.enum(["center", "bottom", "top"]);
export type CropAnchor = z.infer<typeof CropAnchorSchema>;

export const SafeIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/, "id must be 1-64 alphanumeric/dash/underscore characters");

export const SceneSchema = z.object({
  id: SafeIdSchema,
  type: z.enum([
    "footage",
    "motion-card",
    "kinetic-text",
    "image-pan",
    "split-screen",
    "before-after",
    "blender-3d",
  ]),
  durationSec: z.number().positive().default(4),
  voText: z.string().min(1).optional(),
  mediaSrc: z.string().optional(),
  clipStartSec: z.number().min(0).default(0),
  secondarySrc: z.string().optional(),
  secondaryClipStartSec: z.number().min(0).default(0),
  cropAnchor: CropAnchorSchema.optional(),
  safeZoom: z.number().min(1).max(1.15).optional(),
  defects: z.array(z.string()).optional(),
  subjectCluster: z.string().optional(),
  blender: BlenderSpecSchema.optional(),
  headline: z.string().optional(),
  calloutDurationSec: z.number().positive().optional(),
  body: z.string().optional(),
  badge: z.string().optional(),
  transition: z.enum(["none", "fade", "slide-left", "zoom"]).default("fade"),
  panDirection: z.enum(["in", "out", "left", "right"]).default("in"),
  keyframes: z.array(KeyframeSchema).optional(),
});

export type SceneSpec = z.infer<typeof SceneSchema>;

export const OverlayLayerSchema = z.object({
  id: SafeIdSchema,
  kind: z.enum(["lower-third", "badge", "pip-image", "pip-3d", "callout"]),
  startSec: z.number().min(0),
  durationSec: z.number().positive(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  mediaSrc: z.string().optional(),
  blender: BlenderSpecSchema.optional(),
  x: z.number().default(0),
  y: z.number().default(0),
  scale: z.number().positive().default(1),
  rotation: z.number().default(0),
  keyframes: z.array(KeyframeSchema).optional(),
});

export type OverlayLayer = z.infer<typeof OverlayLayerSchema>;

export const ClipSchema = z.object({
  src: z.string().min(1, "Clip source path or URL is required"),
  startSec: z.number().min(0).default(0),
  durationSec: z.number().positive("Clip durationSec must be > 0"),
  label: z.string().optional(),
});

export const SfxItemSchema = z.object({
  src: z.string().min(1),
  atSec: z.number().min(0),
  volume: z.number().min(0).max(2).default(0.45),
  label: z.string().optional(),
});

export const AudioMixSchema = z.object({
  bgm: z
    .object({
      src: z.string().min(1),
      volume: z.number().min(0).max(1.5).default(0.32),
      duckVolume: z.number().min(0).max(1).default(0.14),
      fadeOutSec: z.number().min(0).default(1.2),
    })
    .optional(),
  sfx: z.array(SfxItemSchema).default([]),
});

export const SubjectScopeSchema = z.enum(["single", "compilation"]);
export type SubjectScope = z.infer<typeof SubjectScopeSchema>;

export const BlenderPresetQaSchema = z.object({
  previewScale: z.number().min(0.1).max(1).default(0.5),
  contactSheetCellWidth: z.number().int().min(128).max(1024).default(512),
  keyframePercentages: z.array(z.number().min(0).max(100)).min(1).max(9).default([0, 33, 66, 100]),
});

export const BlenderPresetConfigSchema = BlenderSpecSchema.extend({
  device: z.enum(["METAL", "CUDA", "OPTIX", "CPU"]).default("METAL"),
  qa: BlenderPresetQaSchema.optional(),
});
export type BlenderPresetConfig = z.infer<typeof BlenderPresetConfigSchema>;

export const BlenderPresetInputSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,62}$/, "slug must be lowercase alphanumeric/dash/underscore"),
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(400).optional(),
  config: BlenderPresetConfigSchema,
});
export type BlenderPresetInput = z.infer<typeof BlenderPresetInputSchema>;
