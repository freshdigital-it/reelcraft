import type { SubtitleChunk, WordTiming } from "./types.js";

export interface ElevenLabsAlignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

function applyWordFix(rawToken: string, fixes: Record<string, string>): string {
  if (fixes[rawToken]) return fixes[rawToken];
  const m = rawToken.match(/^([("'“‘[]*)(.*?)([)"'”’\].,!?;:]*)$/);
  if (!m) return rawToken;
  const [, lead, core, trail] = m;
  if (core && fixes[core]) {
    return `${lead}${fixes[core]}${trail}`;
  }
  return rawToken;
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
        words.push({ word: applyWordFix(cur, fixes), startSec: start, endSec: end });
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
    words.push({ word: applyWordFix(cur, fixes), startSec: start, endSec: end });
  }
  return words;
}

function isSentenceEnd(word: string): boolean {
  // End on '.', '?', '!', ';' or ':' (ignore abbreviations like 'Rp.' or 's.d.')
  if (/^(rp|s\.d|dll|dr|pt|cv|jl)\.?$/i.test(word)) return false;
  return /[.?!;:]["'”’)\]]*$/.test(word);
}

function isClauseBreak(word: string): boolean {
  // Break at comma (not decimal like 3,5)
  return /,\s*$/.test(word) && !/\d,\d/.test(word);
}

/**
 * Splits a single clause (already free of mid-clause sentence terminators) into balanced chunks
 * of at most `maxWords`, avoiding 1-word orphan chunks at the end of a clause.
 */
function partitionClauseBalanced(clause: WordTiming[], maxWords: number): WordTiming[][] {
  if (clause.length === 0) return [];
  if (clause.length <= maxWords) return [clause];

  const numChunks = Math.ceil(clause.length / maxWords);
  const baseSize = Math.floor(clause.length / numChunks);
  const remainder = clause.length % numChunks;

  const groups: WordTiming[][] = [];
  let offset = 0;
  for (let k = 0; k < numChunks; k++) {
    const size = baseSize + (k < remainder ? 1 : 0);
    groups.push(clause.slice(offset, offset + size));
    offset += size;
  }
  return groups;
}

/**
 * Clause- and punctuation-aware subtitle chunker:
 * - Never merges words across sentence boundaries ('.', '?', '!', ';', ':')
 * - Breaks naturally on clause commas when >= 2 words have accumulated
 * - Balances long clauses to prevent 1-word orphan flashes
 * - Clamps endSec strictly before nextChunk.startSec to prevent overlapping chunks
 */
export function chunkWords(words: WordTiming[], maxWords: number): SubtitleChunk[] {
  if (words.length === 0) return [];
  const cap = Math.max(2, maxWords);

  // First split into natural clauses by sentence punctuation and commas
  const clauses: WordTiming[][] = [];
  let curClause: WordTiming[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    curClause.push(w);
    const nextIsLastInSentence = i + 1 < words.length && isSentenceEnd(words[i + 1].word);
    if (isSentenceEnd(w.word)) {
      clauses.push(curClause);
      curClause = [];
    } else if (isClauseBreak(w.word) && curClause.length >= 2 && !nextIsLastInSentence) {
      clauses.push(curClause);
      curClause = [];
    }
  }
  if (curClause.length > 0) {
    clauses.push(curClause);
  }

  const rawSlices = clauses.flatMap((cl) => partitionClauseBalanced(cl, cap));
  const chunks: SubtitleChunk[] = rawSlices.map((slice) => ({
    text: slice.map((w) => w.word).join(" "),
    startSec: slice[0].startSec,
    endSec: Number((slice[slice.length - 1].endSec + 0.08).toFixed(3)),
    words: slice,
  }));

  // Prevent overlap with the following chunk
  for (let i = 0; i < chunks.length - 1; i++) {
    const nextStart = chunks[i + 1].startSec;
    if (chunks[i].endSec >= nextStart) {
      const lastEnd = chunks[i].words[chunks[i].words.length - 1].endSec;
      chunks[i].endSec = Number(Math.max(lastEnd, nextStart - 0.015).toFixed(3));
    }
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
