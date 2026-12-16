import type { SubtitleChunk, WordTiming } from "./types.js";

export interface ElevenLabsAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

export function alignmentToWords(
  alignment: ElevenLabsAlignment,
  fixes: Record<string, string> = {},
): WordTiming[] {
  const words: WordTiming[] = [];
  let cur = "";
  let start = -1;
  let end = 0;

  for (let i = 0; i < alignment.characters.length; i++) {
    const ch = alignment.characters[i];
    const s = alignment.character_start_times_seconds[i];
    const e = alignment.character_end_times_seconds[i];
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        words.push({ word: fixes[cur] ?? cur, startSec: start, endSec: end });
        cur = "";
        start = -1;
      }
    } else {
      if (start < 0) start = s;
      cur += ch;
      end = e;
    }
  }
  if (cur.length > 0) {
    words.push({ word: fixes[cur] ?? cur, startSec: start, endSec: end });
  }
  return words;
}

export function chunkWords(words: WordTiming[], maxWords: number): SubtitleChunk[] {
  const chunks: SubtitleChunk[] = [];
  for (let i = 0; i < words.length; i += maxWords) {
    const slice = words.slice(i, i + maxWords);
    if (slice.length === 0) continue;
    chunks.push({
      text: slice.map((w) => w.word).join(" "),
      startSec: slice[0].startSec,
      endSec: slice[slice.length - 1].endSec + 0.08,
      words: slice,
    });
  }
  return chunks;
}

export function parseAlignmentToChunks(
  raw: unknown,
  maxWords: number,
  fixes: Record<string, string> = {},
): SubtitleChunk[] {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.chunks)) {
    return obj.chunks as SubtitleChunk[];
  }
  if (Array.isArray(obj.words)) {
    return chunkWords(obj.words as WordTiming[], maxWords);
  }
  if (
    Array.isArray(obj.characters) &&
    Array.isArray(obj.character_start_times_seconds) &&
    Array.isArray(obj.character_end_times_seconds)
  ) {
    return chunkWords(alignmentToWords(obj as unknown as ElevenLabsAlignment, fixes), maxWords);
  }
  return [];
}
