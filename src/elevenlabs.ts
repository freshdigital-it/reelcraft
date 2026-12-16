import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { alignmentToWords, chunkWords, type ElevenLabsAlignment } from "./subtitle-core.js";
import { SubtitleChunk, VideoSpec, WordTiming } from "./types.js";
import { probeDuration } from "./ffmpeg.js";

export { alignmentToWords, chunkWords, type ElevenLabsAlignment };

export function computeVoCacheKey(spec: VideoSpec): string {
  const voiceId = spec.vo.voiceId || process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";
  return createHash("sha256")
    .update(JSON.stringify({ text: spec.vo.text.trim(), voiceId }))
    .digest("hex")
    .slice(0, 24);
}

/**
 * Fallback evenly-distributed word timings when a local audio file is supplied without alignment JSON.
 */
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

export async function prepareVoiceover(
  spec: VideoSpec,
  audioOutPath: string,
  alignmentOutPath: string,
): Promise<{ audioPath: string; durationSec: number; chunks: SubtitleChunk[]; cacheHit: boolean; voHash: string }> {
  const maxWords = spec.subtitle?.maxWordsPerChunk ?? 5;
  const fixes = spec.vo.pronunciationFixes ?? {};
  const voHash = computeVoCacheKey(spec);
  const metaPath = resolve(dirname(audioOutPath), "vo-meta.json");

  if (spec.vo.audioSrc) {
    if (resolve(spec.vo.audioSrc) !== resolve(audioOutPath)) {
      copyFileSync(spec.vo.audioSrc, audioOutPath);
    }
    const durationSec = probeDuration(audioOutPath);
    let words: WordTiming[];
    if (spec.vo.alignmentJson && existsSync(spec.vo.alignmentJson)) {
      const raw = JSON.parse(readFileSync(spec.vo.alignmentJson, "utf8")) as
        | ElevenLabsAlignment
        | { words: WordTiming[] }
        | { chunks: SubtitleChunk[] };
      if ("chunks" in raw && Array.isArray(raw.chunks)) {
        writeFileSync(alignmentOutPath, JSON.stringify({ chunks: raw.chunks }, null, 2));
        writeFileSync(metaPath, JSON.stringify({ voHash, updatedAt: new Date().toISOString() }, null, 2));
        return { audioPath: audioOutPath, durationSec, chunks: raw.chunks, cacheHit: true, voHash };
      }
      words =
        "words" in raw && Array.isArray(raw.words)
          ? raw.words
          : alignmentToWords(raw as ElevenLabsAlignment, fixes);
    } else {
      words = fallbackEvenWords(spec.vo.text, durationSec);
    }
    writeFileSync(alignmentOutPath, JSON.stringify({ words }, null, 2));
    writeFileSync(metaPath, JSON.stringify({ voHash, updatedAt: new Date().toISOString() }, null, 2));
    return { audioPath: audioOutPath, durationSec, chunks: chunkWords(words, maxWords), cacheHit: true, voHash };
  }

  // Reuse cached VO + alignment if text & voiceId hash matches (saves ElevenLabs quota on re-renders)
  if (existsSync(audioOutPath) && existsSync(alignmentOutPath) && existsSync(metaPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { voHash?: string };
      if (meta.voHash === voHash) {
        const raw = JSON.parse(readFileSync(alignmentOutPath, "utf8")) as
          | ElevenLabsAlignment
          | { words: WordTiming[] };
        const words =
          "words" in raw && Array.isArray(raw.words)
            ? raw.words
            : alignmentToWords(raw as ElevenLabsAlignment, fixes);
        const durationSec = probeDuration(audioOutPath);
        return { audioPath: audioOutPath, durationSec, chunks: chunkWords(words, maxWords), cacheHit: true, voHash };
      }
    } catch {
      // Fall through to regenerate
    }
  }

  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("ELEVENLABS_API_KEY is required when vo.audioSrc is not provided");
  }
  const voiceId = spec.vo.voiceId || process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM";

  const resp = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/with-timestamps`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: spec.vo.text,
        model_id: "eleven_multilingual_v2",
        voice_settings: { stability: 0.45, similarity_boost: 0.8 },
      }),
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
  const words = alignmentToWords(data.alignment, fixes);
  writeFileSync(alignmentOutPath, JSON.stringify(data.alignment, null, 2));
  writeFileSync(metaPath, JSON.stringify({ voHash, updatedAt: new Date().toISOString() }, null, 2));
  const durationSec = probeDuration(audioOutPath);

  return { audioPath: audioOutPath, durationSec, chunks: chunkWords(words, maxWords), cacheHit: false, voHash };
}
