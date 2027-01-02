import { z } from "zod";
import {
  AudioMixSchema,
  ClipSchema,
  CropAnchorSchema,
  OverlayLayerSchema,
  RenderTargetSchema,
  SceneSchema,
  SubjectScopeSchema,
} from "./render.js";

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
