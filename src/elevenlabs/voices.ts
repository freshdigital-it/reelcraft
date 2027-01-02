import { createHash } from "node:crypto";
import type { BrandKit, VideoSpec, VoicePreset, WordTiming } from "../types.js";
import { buildDualLayerVoScript, type VoAsrReport } from "../vo-normalizer.js";

export class VoAsrVerificationError extends Error {
  readonly asrReport: VoAsrReport;
  constructor(message: string, asrReport: VoAsrReport) {
    super(message);
    this.name = "VoAsrVerificationError";
    this.asrReport = asrReport;
  }
}

export function resolveEffectiveVoiceConfig(
  spec: VideoSpec,
  brand?: BrandKit,
): {
  voiceId: string;
  modelId: string;
  languageCode?: string;
  stability: number;
  similarityBoost: number;
  style: number;
  speed: number;
  useSpeakerBoost: boolean;
} {
  const presetKey =
    spec.vo.preset ||
    (spec.format && brand?.voicePresets?.[spec.format] ? spec.format : undefined) ||
    brand?.defaultVoicePreset;
  const preset: Partial<VoicePreset> = (presetKey && brand?.voicePresets?.[presetKey]) || {};

  const voiceId =
    spec.vo.voiceId ||
    preset.voiceId ||
    process.env.ELEVENLABS_VOICE_ID ||
    "21m00Tcm4TlvDq8ikWAM";

  const modelId = spec.vo.modelId || preset.modelId || "eleven_turbo_v2_5";
  const rawLang = spec.vo.languageCode ?? preset.languageCode ?? (brand?.locale ?? "id");
  // eleven_multilingual_v2 rejects language_code parameter; v2.5 / flash / v3 accept it
  const languageCode = modelId === "eleven_multilingual_v2" ? undefined : rawLang;

  return {
    voiceId,
    modelId,
    languageCode,
    stability: preset.stability ?? 0.35,
    similarityBoost: preset.similarityBoost ?? 0.82,
    style: preset.style ?? 0,
    speed: preset.speed ?? 1.04,
    useSpeakerBoost: preset.useSpeakerBoost ?? true,
  };
}

export function extractSceneVoBeats(spec: VideoSpec): Array<{ sceneId: string; voText: string }> {
  const scenes = spec.scenes ?? [];
  const beats = scenes
    .filter((s) => typeof s.voText === "string" && s.voText.trim().length > 0)
    .map((s) => ({ sceneId: s.id, voText: s.voText!.trim() }));
  return beats;
}

export function resolveDisplayVoText(spec: VideoSpec): string {
  const beats = extractSceneVoBeats(spec);
  if (beats.length > 0) {
    return beats.map((b) => b.voText).join(" ");
  }
  return (spec.vo.text ?? "").trim();
}

export function computeVoCacheKey(spec: VideoSpec, brand?: BrandKit): string {
  const cfg = resolveEffectiveVoiceConfig(spec, brand);
  const beats = extractSceneVoBeats(spec);
  const dual = buildDualLayerVoScript(
    beats.length > 0 ? { sceneBeats: beats } : { displayText: spec.vo.text },
    {
      locale: brand?.locale ?? "id",
      lexicon: brand?.pronunciationLexicon,
    },
  );
  // Preserve backward-compatible hash shape when no brand/beats/custom model overrides are supplied
  if (!brand && beats.length === 0 && !spec.vo.modelId && !spec.vo.preset && !spec.vo.languageCode) {
    return createHash("sha256")
      .update(JSON.stringify({ text: (spec.vo.text ?? "").trim(), voiceId: cfg.voiceId }))
      .digest("hex")
      .slice(0, 24);
  }
  return createHash("sha256")
    .update(
      JSON.stringify({
        displayText: dual.displayText,
        ttsText: dual.ttsText,
        voiceId: cfg.voiceId,
        modelId: cfg.modelId,
        languageCode: cfg.languageCode ?? null,
      }),
    )
    .digest("hex")
    .slice(0, 24);
}

export function fallbackEvenWords(text: string, audioDurSec: number): WordTiming[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const step = audioDurSec / tokens.length;
  return tokens.map((word, idx) => ({
    word,
    startSec: Number((idx * step).toFixed(3)),
    endSec: Number(((idx + 1) * step).toFixed(3)),
  }));
}
