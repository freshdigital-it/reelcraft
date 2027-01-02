import { readFileSync } from "node:fs";
import { probeDuration } from "../ffmpeg.js";
import {
  parseElevenLabsUsageHeaders,
  reportElevenLabsUsageSafe,
  type ElevenLabsUsageContext,
} from "../ledger-hook.js";
import type { BrandKit, SubtitleChunk } from "../types.js";
import type { MappedSceneTiming, VoAsrReport } from "../vo-normalizer.js";

export interface PrepareVoiceoverOptions {
  brand?: BrandKit;
  asrTranscriber?: (audioPath: string) => Promise<string>;
  ttsFetcher?: typeof fetch;
  minAsrSimilarity?: number;
  usageContext?: ElevenLabsUsageContext;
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

/**
 * Calls ElevenLabs Scribe (`scribe_v1`) speech-to-text API using the same `ELEVENLABS_API_KEY`.
 */
export async function transcribeAudioWithElevenLabsScribe(
  audioPath: string,
  apiKey: string,
  usageCtx?: ElevenLabsUsageContext,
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
    signal: AbortSignal.timeout(45_000),
  });
  if (!resp.ok) {
    throw new Error(`ElevenLabs Scribe ASR failed (${resp.status}): ${await resp.text()}`);
  }
  const json = (await resp.json()) as { text?: string };
  let durationSec: number | null = null;
  try {
    const p = probeDuration(audioPath);
    if (Number.isFinite(p) && p >= 0) durationSec = Number(p.toFixed(3));
  } catch {
    /* ignore */
  }
  const { requestId, characterCost, hasHeaderCost } = parseElevenLabsUsageHeaders(resp.headers, durationSec ?? 0);
  const unitType = hasHeaderCost ? "credits" : "audio_seconds";
  const billableUnits = hasHeaderCost ? characterCost : (durationSec ?? 0);
  if (!hasHeaderCost && (durationSec === null || durationSec <= 0)) {
    console.warn(JSON.stringify({ event: "ledger.hook_skipped_missing_duration", modelId: "scribe_v1", requestId }));
  } else {
    await reportElevenLabsUsageSafe({
      requestId,
      modelId: "scribe_v1",
      voiceId: "stt",
      characterCount: 0,
      characterCost,
      billableUnits,
      audioDurationSec: durationSec,
      unitType,
      jobId: usageCtx?.jobId,
      artifactRef: usageCtx?.artifactRef ?? audioPath,
      client: usageCtx?.client,
      workType: usageCtx?.workType,
    }, usageCtx?.ledgerConfig);
  }
  return (json.text ?? "").trim();
}
