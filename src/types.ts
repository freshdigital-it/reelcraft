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
  scriptSrc: z.string().optional(),
  engine: z.enum(["WORKBENCH", "EEVEE", "CYCLES"]).default("WORKBENCH"),
  samples: z.number().int().positive().default(16),
  durationSec: z.number().positive().default(3),
  fps: z.number().int().positive().default(30),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  outputKind: z.enum(["mp4", "png"]).default("mp4"),
  transparentBg: z.boolean().default(false),
  frameStart: z.number().int().min(1).optional(),
  frameEnd: z.number().int().min(1).optional(),
  params: z.record(z.unknown()).optional(),
});

export type BlenderSpec = z.infer<typeof BlenderSpecSchema>;

export const RenderTargetSchema = z.enum(["auto", "cloudflare", "local-mac", "cloud-gpu"]);
export type RenderTarget = z.infer<typeof RenderTargetSchema>;

export const SceneSchema = z.object({
  id: z.string().min(1),
  type: z.enum([
    "footage",
    "motion-card",
    "kinetic-text",
    "image-pan",
    "split-screen",
    "before-after",
    "blender-3d",
  ]),
  durationSec: z.number().positive(),
  mediaSrc: z.string().optional(),
  clipStartSec: z.number().min(0).default(0),
  secondarySrc: z.string().optional(),
  secondaryClipStartSec: z.number().min(0).default(0),
  blender: BlenderSpecSchema.optional(),
  headline: z.string().optional(),
  body: z.string().optional(),
  badge: z.string().optional(),
  transition: z.enum(["none", "fade", "slide-left", "zoom"]).default("fade"),
  panDirection: z.enum(["in", "out", "left", "right"]).default("in"),
  keyframes: z.array(KeyframeSchema).optional(),
});

export type SceneSpec = z.infer<typeof SceneSchema>;

export const OverlayLayerSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["lower-third", "badge", "pip-image", "callout"]),
  startSec: z.number().min(0),
  durationSec: z.number().positive(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
  mediaSrc: z.string().optional(),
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

export const VideoSpecSchema = z.object({
  jobId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/, "jobId must be alphanumeric/dash/underscore"),
  client: z.string().min(1),
  contentTaskId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
  renderTarget: RenderTargetSchema.optional(),
  template: z
    .enum(["SceneComposer", "ReelsShowcase", "ReelsBeforeAfter", "ReelsListicle"])
    .default("SceneComposer"),
  fps: z.number().int().positive().default(30),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  // v2 scene-based storyboard (preferred)
  scenes: z.array(SceneSchema).optional(),
  // v1 legacy clips array (auto-converted to footage scenes when scenes[] is omitted)
  clips: z.array(ClipSchema).optional(),
  overlays: z.array(OverlayLayerSchema).default([]),
  hook: z.object({
    text: z.string().min(1),
    durationSec: z.number().positive().default(2.5),
  }),
  outro: z.object({
    bgImage: z.string().min(1, "Outro requires real client visual (no plain black)"),
    headline: z.string().min(1),
    ctaText: z.string().optional(),
    durationSec: z.number().positive().default(3.5),
  }),
  vo: z.object({
    text: z.string().min(1),
    voiceId: z.string().optional(),
    audioSrc: z.string().optional(),
    alignmentJson: z.string().optional(),
    pronunciationFixes: z.record(z.string()).optional(),
  }),
  audio: AudioMixSchema.optional(),
  subtitle: z
    .object({
      maxWordsPerChunk: z.number().int().min(2).max(8).default(5),
      highlightColor: z.string().optional(),
      yOffset: z.number().default(0),
    })
    .default({ maxWordsPerChunk: 5, yOffset: 0 }),
  listItems: z
    .array(
      z.object({
        number: z.string().min(1),
        title: z.string().min(1),
        startSec: z.number().min(0),
        durationSec: z.number().positive(),
      }),
    )
    .optional(),
  beforeAfter: z
    .object({
      beforeLabel: z.string().default("SEBELUM"),
      afterLabel: z.string().default("SESUDAH"),
      splitAtSec: z.number().positive(),
    })
    .optional(),
});

export type VideoSpec = z.infer<typeof VideoSpecSchema>;

export const AuditRuleSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().min(1),
  severity: z.enum(["critical", "warning"]).default("warning"),
});

export type AuditRule = z.infer<typeof AuditRuleSchema>;

export const BrandKitSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  googleDriveFolderId: z.string().min(1).optional(),
  auditRules: z.array(AuditRuleSchema).optional(),
  primaryColor: z.string().default("#BC1F2D"),
  accentColor: z.string().default("#E53945"),
  backgroundColor: z.string().default("#111113"),
  textColor: z.string().default("#FFFFFF"),
  fontFamily: z.string().default('-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", Arial, sans-serif'),
  logoSrc: z.string().min(1),
  whatsappCtaLabel: z.string().default("Konsultasi via WhatsApp (Link di Bio)"),
  locationFooter: z.string().optional(),
});

export type BrandKit = z.infer<typeof BrandKitSchema>;

export const AssetCurationPatchSchema = z.object({
  approvedForAds: z.boolean().optional(),
  sensitiveFlag: z.enum(["license_plate", "face_unconsented", "competitor_logo"]).nullable().optional(),
  embargoUntil: z.string().nullable().optional(),
  curationStatus: z.enum(["active", "favorite", "rejected", "archived"]).optional(),
  usableForOutro: z.boolean().optional(),
  tags: z.array(z.string().min(1)).optional(),
});

export type AssetCurationPatch = z.infer<typeof AssetCurationPatchSchema>;

export const CreativeDnaSchema = z.object({
  creativeId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  client: z.string().min(1),
  jobId: z.string().optional(),
  contentTaskId: z.string().optional(),
  contentFormat: z.enum([
    "reels",
    "story_video",
    "story_graphic",
    "carousel",
    "feed",
    "meta_ad",
  ]),
  pillar: z.string().optional(),
  hookText: z.string().optional(),
  hookPattern: z
    .enum(["problem_question", "numeric_proof", "before_after", "myth_bust", "asmr_direct", "general"])
    .optional(),
  hookVisualType: z
    .enum(["close_up_action", "wide_reveal", "split_comparison", "text_card", "car_hero", "photo_hero"])
    .optional(),
  openingAssetId: z.string().optional(),
  audioStyle: z.enum(["vo_bgm", "asmr_only", "music_only", "none"]).optional(),
  ctaType: z.enum(["whatsapp_bio", "dm_keyword", "booking", "none"]).optional(),
  template: z.string().optional(),
  durationSec: z.number().nonnegative().optional(),
  assetIds: z.array(z.string()).default([]),
  publishedAt: z.string().optional(),
});

export type CreativeDna = z.infer<typeof CreativeDnaSchema>;

export const AutoDraftRequestSchema = z.object({
  client: z.string().min(1),
  jobId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
  contentTaskId: z.string().optional(),
  brief: z.string().min(3),
  pillar: z.string().default("edukasi"),
  format: z.enum(["reels", "story_video", "meta_ad"]).default("reels"),
  targetDurationSec: z.number().min(6).max(90).default(24),
  preferUnused: z.boolean().default(true),
  forAds: z.boolean().default(false),
  excludeDefects: z.array(z.string()).default(["dark_intro", "blur", "has_ac_unit"]),
});

export type AutoDraftRequest = z.infer<typeof AutoDraftRequestSchema>;

export interface WordTiming {
  word: string;
  startSec: number;
  endSec: number;
}

export interface SubtitleChunk {
  text: string;
  startSec: number;
  endSec: number;
  words: WordTiming[];
}
