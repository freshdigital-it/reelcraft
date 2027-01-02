import { z } from "zod";
import { CropAnchorSchema, SubjectScopeSchema } from "./render.js";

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

export function isSafeBrandLogoSrc(raw: string): boolean {
  const value = raw.trim();
  if (!value || /[\0\r\n\\]/.test(value)) return false;
  if (value.startsWith("r2:")) {
    const key = value.slice(3);
    if (!key || key.includes("..") || key.startsWith("/") || key.includes("//")) return false;
    return /^(?:brands\/[a-z0-9-]+\/|assets\/)[a-zA-Z0-9._/-]+$/.test(key);
  }
  if (/^https:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:" || !parsed.hostname) return false;
      if (parsed.username || parsed.password) return false;
      const host = parsed.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") {
        return false;
      }
      if (host.endsWith(".internal") || host.endsWith(".local")) return false;
      if (/^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }
  // Reject any other URL scheme (javascript:, data:, file:, http:, etc.) or protocol-relative URLs
  if (value.includes(":") || value.startsWith("//") || value.includes("..")) return false;
  if (value.startsWith("/")) {
    return /^\/(?:assets\/|media\/brands\/[a-z0-9-]+\/)[a-zA-Z0-9._/-]+$/.test(value);
  }
  return /^[a-zA-Z0-9._/-]+$/.test(value);
}

const BrandHexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Color must be a valid hex value (#RGB or #RRGGBB)");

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
  primaryColor: BrandHexColorSchema.default("#BC1F2D"),
  accentColor: BrandHexColorSchema.default("#E53945"),
  backgroundColor: BrandHexColorSchema.default("#111113"),
  textColor: BrandHexColorSchema.default("#FFFFFF"),
  fontFamily: z
    .string()
    .max(200)
    .regex(/^[a-zA-Z0-9\s,"'_-]+$/, "fontFamily contains unsupported characters")
    .default('-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", Arial, sans-serif'),
  logoSrc: z
    .string()
    .trim()
    .min(1)
    .refine(isSafeBrandLogoSrc, "logoSrc must be a safe r2:brands/<slug>/..., r2:assets/..., https://..., or relative asset path"),
  whatsappCtaLabel: z.string().default("Konsultasi via WhatsApp (Link di Bio)"),
  locationFooter: z.string().optional(),
});

export type BrandKit = z.infer<typeof BrandKitSchema>;

export const PronunciationEntrySchema = z.object({
  term: z.string().trim().min(1).max(120),
  spoken: z.string().trim().min(1).max(200),
  languageCode: z.string().trim().min(2).max(16).default("id-ID"),
  note: z.string().trim().max(300).optional(),
});
export type PronunciationEntryInput = z.infer<typeof PronunciationEntrySchema>;
