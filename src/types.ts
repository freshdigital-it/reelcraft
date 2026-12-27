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

const SafeIdSchema = z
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

export const VideoSpecSchema = z.object({
  jobId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/, "jobId must be alphanumeric/dash/underscore"),
  client: z.string().min(1),
  contentTaskId: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
  subjectScope: SubjectScopeSchema.optional(),
  format: z.enum(["reels", "story_video", "meta_ad"]).optional(),
  captionText: z.string().optional(),
  renderTarget: RenderTargetSchema.optional(),
  template: z
    .enum(["SceneComposer", "ReelsShowcase", "ReelsBeforeAfter", "ReelsListicle"])
    .default("SceneComposer"),
  fps: z.number().int().positive().default(30),
  width: z.number().int().positive().default(1080),
  height: z.number().int().positive().default(1920),
  // v2/v3 scene-based storyboard (preferred)
  scenes: z.array(SceneSchema).optional(),
  // v1 legacy clips array (auto-converted to footage scenes when scenes[] is omitted)
  clips: z.array(ClipSchema).optional(),
  overlays: z.array(OverlayLayerSchema).default([]),
  hook: z.object({
    text: z.string().min(1),
    durationSec: z.number().positive().default(2.5),
  }),
  outro: z.object({
    bgImage: z.string().default(""),
    cropAnchor: CropAnchorSchema.default("center"),
    safeZoom: z.number().min(1).max(1.15).default(1),
    defects: z.array(z.string()).optional(),
    subjectCluster: z.string().optional(),
    headline: z.string().min(1),
    ctaText: z.string().optional(),
    durationSec: z.number().positive().default(3.5),
  }),
  vo: z
    .object({
      text: z.string().default(""),
      voiceId: z.string().optional(),
      preset: z.string().optional(),
      modelId: z.string().optional(),
      languageCode: z.string().optional(),
      audioSrc: z.string().optional(),
      alignmentJson: z.string().optional(),
      pronunciationFixes: z.record(z.string(), z.string()).optional(),
      skipAsrGate: z.boolean().optional(),
    })
    .default({ text: "" }),
  audio: AudioMixSchema.optional(),
  subtitle: z
    .object({
      maxWordsPerChunk: z.number().int().min(2).max(8).default(4),
      highlightColor: z.string().optional(),
      yOffset: z.number().default(0),
    })
    .default({ maxWordsPerChunk: 4, yOffset: 0 }),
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

export const VoicePresetSchema = z.object({
  voiceId: z.string().optional(),
  modelId: z.string().default("eleven_turbo_v2_5"),
  languageCode: z.string().optional().default("id"),
  stability: z.number().min(0).max(1).default(0.35),
  similarityBoost: z.number().min(0).max(1).default(0.82),
  style: z.number().min(0).max(1).default(0),
  speed: z.number().min(0.7).max(1.2).default(1.04),
  useSpeakerBoost: z.boolean().default(true),
});

export type VoicePreset = z.infer<typeof VoicePresetSchema>;

export const ProductFactRuleSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  matchTerms: z.array(z.string().min(1)).min(1),
  excludeIfAlsoMatches: z.array(z.string()).default([]),
  forbiddenCooccurringPatterns: z
    .array(
      z.object({
        pattern: z.string().min(1),
        flags: z.string().default("i"),
        reason: z.string().min(1),
      }),
    )
    .default([]),
});

export type ProductFactRule = z.infer<typeof ProductFactRuleSchema>;

export const CopyPolicySchema = z.object({
  forbidEmDash: z.boolean().default(true),
  forbidEnDash: z.boolean().default(false),
  forbiddenPatterns: z
    .array(
      z.object({
        id: z.string().min(1),
        pattern: z.string().min(1),
        flags: z.string().default("i"),
        reason: z.string().min(1),
      }),
    )
    .default([]),
});

export type CopyPolicy = z.infer<typeof CopyPolicySchema>;

export const VisualPolicySchema = z.object({
  forbidOverlaySubtitle: z.boolean().default(true),
  forbidDarkMotionCards: z.boolean().default(false),
  forbidHookCalloutOverlap: z.boolean().default(true),
  blender3dMode: z.enum(["full", "full_except_hook_outro", "disabled"]).default("full"),
  defaultSubjectScope: SubjectScopeSchema.default("single"),
  requireBeatSyncVo: z.boolean().default(false),
  requireAsrGate: z.boolean().default(true),
  requireVisionCritic: z.boolean().default(false),
  edgeDefectAutoCrop: z
    .object({
      defectTags: z.array(z.string()).default(["has_ac_unit"]),
      filePatterns: z.array(z.string()).default([]),
      cropAnchor: CropAnchorSchema.default("bottom"),
      safeZoom: z.number().min(1).max(1.15).default(1.14),
    })
    .optional(),
});

export type VisualPolicy = z.infer<typeof VisualPolicySchema>;

export const BrandKitSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  locale: z.enum(["id", "en"]).default("id"),
  googleDriveFolderId: z.string().min(1).optional(),
  auditRules: z.array(AuditRuleSchema).optional(),
  pronunciationLexicon: z.record(z.string(), z.string()).optional(),
  defaultVoicePreset: z.string().optional(),
  voicePresets: z.record(z.string(), VoicePresetSchema).optional(),
  productCatalog: z.array(ProductFactRuleSchema).optional(),
  copyPolicies: CopyPolicySchema.optional(),
  visualPolicy: VisualPolicySchema.optional(),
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

export const StaticSlideSpecSchema = z.object({
  id: z.string().min(1),
  headline: z.string().min(1),
  eyebrow: z.string().optional(),
  subtitle: z.string().optional(),
  body: z.string().optional(),
  ctaText: z.string().optional(),
  hasWhatsappLogo: z.boolean().optional(),
  mediaSrc: z.string().optional(),
  subjectCluster: z.string().optional(),
  defects: z.array(z.string()).optional(),
  safeZoom: z.number().min(1).max(1.15).default(1),
});

export const StaticDesignSpecSchema = z.object({
  jobId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  client: z.string().min(1),
  format: z.enum(["feed", "carousel", "story_graphic", "meta_ad_static"]),
  subjectScope: SubjectScopeSchema.optional(),
  captionText: z.string().optional(),
  slides: z.array(StaticSlideSpecSchema).min(1),
});

export type StaticDesignSpec = z.infer<typeof StaticDesignSpecSchema>;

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

export const GateKeySchema = z.enum(["vo", "contact_sheet", "final_qc"]);
export type GateKey = z.infer<typeof GateKeySchema>;

export const GateStatusSchema = z.enum(["pending", "in_review", "approved", "rejected"]);
export type GateStatus = z.infer<typeof GateStatusSchema>;

export const GateDecisionSchema = z.object({
  status: z.enum(["pending", "in_review", "approved", "rejected"]),
  note: z.string().max(1000).optional(),
  artifactR2Key: z.string().max(512).optional(),
  artifactHash: z.string().max(128).optional(),
});
export type GateDecisionInput = z.infer<typeof GateDecisionSchema>;

export interface JobGateRecord {
  jobId: string;
  gateKey: GateKey;
  status: GateStatus;
  artifactR2Key: string | null;
  artifactHash: string | null;
  reviewerUserId: string | null;
  reviewerEmail: string | null;
  note: string | null;
  decidedAt: string | null;
  updatedAt: string;
}

export const PronunciationEntrySchema = z.object({
  term: z.string().trim().min(1).max(120),
  spoken: z.string().trim().min(1).max(200),
  languageCode: z.string().trim().min(2).max(16).default("id-ID"),
  note: z.string().trim().max(300).optional(),
});
export type PronunciationEntryInput = z.infer<typeof PronunciationEntrySchema>;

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

