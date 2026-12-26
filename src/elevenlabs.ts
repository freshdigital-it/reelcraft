import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { probeDuration } from "./ffmpeg.js";
import { alignmentToWords, chunkWords, type ElevenLabsAlignment } from "./subtitle-core.js";
import type { BrandKit, SubtitleChunk, VideoSpec, VoicePreset, WordTiming } from "./types.js";
import {
  buildDualLayerVoScript,
  evaluateVoAsrTranscript,
  mapAlignmentToDisplayWords,
  type MappedSceneTiming,
  type VoAsrReport,
} from "./vo-normalizer.js";

export { alignmentToWords, chunkWords, type ElevenLabsAlignment };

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

function fallbackEvenWords(text: string, audioDurSec: number): WordTiming[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const step = audioDurSec / tokens.length;
  return tokens.map((word, idx) => ({
    word,
    startSec: Number((idx * step).toFixed(3)),
    endSec: Number(((idx + 1) * step).toFixed(3)),
  }));
}

/**
 * Calls ElevenLabs Scribe (`scribe_v1`) speech-to-text API using the same `ELEVENLABS_API_KEY`.
 */
export async function transcribeAudioWithElevenLabsScribe(
  audioPath: string,
  apiKey: string,
): Promise<string> {
  const audioBytes = readFileSync(audioPath);
  const form = new FormData();
  form.append("model_id", "scribe_v1");
  // Do NOT lock language_code on Scribe so English slip-ups ("cat"->"cat/ket", "two key", "light") surface honestly!
  form.append("file", new Blob([audioBytes], { type: "audio/mpeg" }), "vo.mp3");

  const resp = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
    },
    body: form,
  });
  if (!resp.ok) {
    throw new Error(`ElevenLabs Scribe ASR failed (${resp.status}): ${await resp.text()}`);
  }
  const json = (await resp.json()) as { text?: string };
  return (json.text ?? "").trim();
}

export interface PrepareVoiceoverOptions {
  brand?: BrandKit;
  asrTranscriber?: (audioPath: string) => Promise<string>;
  ttsFetcher?: typeof fetch;
  minAsrSimilarity?: number;
}

export interface PrepareVoiceoverResult {
  audioPath: string;
  durationSec: number;
  chunks: SubtitleChunk[];
  sceneTimings: MappedSceneTiming[];
  asrReport?: VoAsrReport;
  ttsText: string;
  displayText: string;
  cacheHit: boolean;
  voHash: string;
}

export async function prepareVoiceover(
  spec: VideoSpec,
  audioOutPath: string,
  alignmentOutPath: string,
  opts: PrepareVoiceoverOptions = {},
): Promise<PrepareVoiceoverResult> {
  const brand = opts.brand;
  const maxWords = spec.subtitle?.maxWordsPerChunk ?? 4;
  const fixes = spec.vo.pronunciationFixes ?? {};
  const voHash = computeVoCacheKey(spec, brand);
  const metaPath = resolve(dirname(audioOutPath), "vo-meta.json");
  const beats = extractSceneVoBeats(spec);
  const baseDual = buildDualLayerVoScript(
    beats.length > 0 ? { sceneBeats: beats } : { displayText: spec.vo.text },
    {
      locale: brand?.locale ?? "id",
      lexicon: brand?.pronunciationLexicon,
    },
  );

  const requireAsr = (brand?.visualPolicy?.requireAsrGate ?? true) && !spec.vo.skipAsrGate;
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const transcriber =
    opts.asrTranscriber ??
    (apiKey ? (p: string) => transcribeAudioWithElevenLabsScribe(p, apiKey) : undefined);

  // 1. Pre-supplied audioSrc path (e.g., pre-recorded or pre-rendered VO)
  if (spec.vo.audioSrc) {
    if (resolve(spec.vo.audioSrc) !== resolve(audioOutPath)) {
      copyFileSync(spec.vo.audioSrc, audioOutPath);
    }
    const durationSec = probeDuration(audioOutPath);
    let words: WordTiming[] = [];
    let sceneTimings: MappedSceneTiming[] = [];
    let prebakedChunks: SubtitleChunk[] | undefined;

    if (spec.vo.alignmentJson && existsSync(spec.vo.alignmentJson)) {
      const raw = JSON.parse(readFileSync(spec.vo.alignmentJson, "utf8")) as
        | ElevenLabsAlignment
        | { words: WordTiming[]; sceneTimings?: MappedSceneTiming[] }
        | { chunks: SubtitleChunk[] };
      if ("chunks" in raw && Array.isArray(raw.chunks)) {
        prebakedChunks = raw.chunks;
      } else if ("words" in raw && Array.isArray(raw.words)) {
        words = raw.words;
        sceneTimings = raw.sceneTimings ?? [];
      } else {
        const rawAlign = raw as ElevenLabsAlignment;
        if ((rawAlign.characters?.length ?? 0) === baseDual.ttsText.length) {
          const mapped = mapAlignmentToDisplayWords(baseDual, rawAlign);
          words = mapped.words;
          sceneTimings = mapped.sceneTimings;
        } else {
          words = alignmentToWords(rawAlign, fixes);
        }
      }
    } else {
      words = fallbackEvenWords(baseDual.displayText, durationSec);
    }

    let asrReport: VoAsrReport | undefined;
    if (requireAsr) {
      if (!transcriber) {
        throw new Error(
          "VO ASR Gate is required, but neither ELEVENLABS_API_KEY nor custom asrTranscriber is configured",
        );
      }
      const transcript = await transcriber(audioOutPath);
      const ev = evaluateVoAsrTranscript(
        baseDual.displayText,
        baseDual.ttsText,
        transcript,
        opts.minAsrSimilarity ?? 0.78,
      );
      asrReport = {
        passed: ev.passed,
        attemptCount: 1,
        transcript: ev.transcript,
        similarity: ev.similarity,
        mismatchedTokens: ev.mismatchedTokens,
        trapsTriggered: ev.trapsTriggered,
      };
      if (!asrReport.passed) {
        throw new VoAsrVerificationError(
          `Supplied vo.audioSrc failed ASR Gate (similarity=${asrReport.similarity}, traps=[${asrReport.trapsTriggered.join(", ")}]): "${asrReport.transcript}"`,
          asrReport,
        );
      }
    }

    const finalChunks = prebakedChunks ?? chunkWords(words, maxWords);
    writeFileSync(
      alignmentOutPath,
      JSON.stringify(prebakedChunks ? { chunks: prebakedChunks } : { words, sceneTimings }, null, 2),
    );
    writeFileSync(
      metaPath,
      JSON.stringify({ voHash, asrReport, updatedAt: new Date().toISOString() }, null, 2),
    );
    return {
      audioPath: audioOutPath,
      durationSec,
      chunks: finalChunks,
      sceneTimings,
      asrReport,
      ttsText: baseDual.ttsText,
      displayText: baseDual.displayText,
      cacheHit: true,
      voHash,
    };
  }

  // 2. Reuse cached VO + alignment if hash matches and previous ASR passed
  if (existsSync(audioOutPath) && existsSync(alignmentOutPath) && existsSync(metaPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as {
        voHash?: string;
        asrReport?: VoAsrReport;
        ttsText?: string;
      };
      if (meta.voHash === voHash && (!meta.asrReport || meta.asrReport.passed)) {
        const raw = JSON.parse(readFileSync(alignmentOutPath, "utf8")) as
          | ElevenLabsAlignment
          | { words: WordTiming[]; sceneTimings?: MappedSceneTiming[] };
        let words: WordTiming[];
        let sceneTimings: MappedSceneTiming[] = [];
        if ("words" in raw && Array.isArray(raw.words)) {
          words = raw.words;
          sceneTimings = raw.sceneTimings ?? [];
        } else {
          const mapped = mapAlignmentToDisplayWords(baseDual, raw as ElevenLabsAlignment);
          words = mapped.words;
          sceneTimings = mapped.sceneTimings;
        }
        const durationSec = probeDuration(audioOutPath);
        return {
          audioPath: audioOutPath,
          durationSec,
          chunks: chunkWords(words, maxWords),
          sceneTimings,
          asrReport: meta.asrReport,
          ttsText: meta.ttsText ?? baseDual.ttsText,
          displayText: baseDual.displayText,
          cacheHit: true,
          voHash,
        };
      }
    } catch {
      // Fall through to regenerate
    }
  }

  // 3. Generate TTS via ElevenLabs + verify with ASR Gate (max 1 auto-retry on mismatch)
  if (!apiKey && !opts.ttsFetcher) {
    throw new Error("ELEVENLABS_API_KEY is required when vo.audioSrc is not provided");
  }
  const cfg = resolveEffectiveVoiceConfig(spec, brand);
  const fetchFn = opts.ttsFetcher ?? fetch;

  let extraOverrides: Record<string, string> = {};
  let lastAsrReport: VoAsrReport | undefined;

  for (let attempt = 1; attempt <= 2; attempt++) {
    const dual = buildDualLayerVoScript(
      beats.length > 0 ? { sceneBeats: beats } : { displayText: spec.vo.text },
      {
        locale: brand?.locale ?? "id",
        lexicon: brand?.pronunciationLexicon,
        extraTokenOverrides: extraOverrides,
      },
    );

    const reqBody: Record<string, unknown> = {
      text: dual.ttsText,
      model_id: cfg.modelId,
      voice_settings: {
        stability: attempt === 2 ? Math.min(0.6, cfg.stability + 0.14) : cfg.stability,
        similarity_boost: cfg.similarityBoost,
        style: cfg.style,
        use_speaker_boost: cfg.useSpeakerBoost,
        speed: cfg.speed,
      },
    };
    if (cfg.languageCode) {
      reqBody.language_code = cfg.languageCode;
    }

    const resp = await fetchFn(
      `https://api.elevenlabs.io/v1/text-to-speech/${cfg.voiceId}/with-timestamps`,
      {
        method: "POST",
        headers: {
          "xi-api-key": apiKey ?? "",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(reqBody),
      },
    );
    if (!resp.ok) {
      throw new Error(`ElevenLabs TTS failed (${resp.status}): ${await resp.text()}`);
    }
    const data = (await resp.json()) as {
      audio_base64: string;
      alignment: ElevenLabsAlignment;
    };
    writeFileSync(audioOutPath, Buffer.from(data.audio_base64, "base64"));

    const mapped = mapAlignmentToDisplayWords(dual, data.alignment);

    if (requireAsr) {
      if (!transcriber) {
        throw new Error(
          "VO ASR Gate is required, but neither ELEVENLABS_API_KEY nor custom asrTranscriber is configured",
        );
      }
      const transcript = await transcriber(audioOutPath);
      const ev = evaluateVoAsrTranscript(
        dual.displayText,
        dual.ttsText,
        transcript,
        opts.minAsrSimilarity ?? 0.78,
      );
      lastAsrReport = {
        passed: ev.passed,
        attemptCount: attempt,
        transcript: ev.transcript,
        similarity: ev.similarity,
        mismatchedTokens: ev.mismatchedTokens,
        trapsTriggered: ev.trapsTriggered,
      };

      if (!lastAsrReport.passed) {
        if (attempt === 1) {
          extraOverrides = { ...extraOverrides, ...ev.suggestedOverrides };
          continue;
        }
        throw new VoAsrVerificationError(
          `VO ASR Gate failed after ${attempt} attempts (similarity=${lastAsrReport.similarity}, traps=[${lastAsrReport.trapsTriggered.join(", ")}], mismatches=${JSON.stringify(lastAsrReport.mismatchedTokens.slice(0, 5))}): "${lastAsrReport.transcript}"`,
          lastAsrReport,
        );
      }
    }

    writeFileSync(
      alignmentOutPath,
      JSON.stringify({ words: mapped.words, sceneTimings: mapped.sceneTimings, rawAlignment: data.alignment }, null, 2),
    );
    writeFileSync(
      metaPath,
      JSON.stringify(
        {
          voHash,
          ttsText: dual.ttsText,
          displayText: dual.displayText,
          modelId: cfg.modelId,
          languageCode: cfg.languageCode,
          asrReport: lastAsrReport,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );
    const durationSec = probeDuration(audioOutPath);

    return {
      audioPath: audioOutPath,
      durationSec,
      chunks: chunkWords(mapped.words, maxWords),
      sceneTimings: mapped.sceneTimings,
      asrReport: lastAsrReport,
      ttsText: dual.ttsText,
      displayText: dual.displayText,
      cacheHit: false,
      voHash,
    };
  }

  throw new Error("Unexpected exit from prepareVoiceover retry loop");
}
