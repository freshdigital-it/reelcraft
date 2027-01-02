import type { ElevenLabsAlignment } from "../subtitle-core.js";
import type { WordTiming } from "../types.js";
import {
  decimalStrToId,
  normalizeSingleTokenId,
  splitLeadingTrailingPunct,
} from "./lexicon.js";

export interface DisplayWordSpan {
  displayWord: string;
  ttsSpoken: string;
  ttsCharStart: number;
  ttsCharEnd: number;
  sceneId?: string;
}

export interface SceneVoBeatSpan {
  sceneId: string;
  voText: string;
  wordStartIdx: number;
  wordEndIdx: number; // inclusive
  ttsCharStart: number;
  ttsCharEnd: number;
}

export interface DualLayerVoScript {
  displayText: string;
  ttsText: string;
  wordSpans: DisplayWordSpan[];
  sceneSpans: SceneVoBeatSpan[];
}

export interface DualVoBuildOptions {
  locale?: "id" | "en";
  lexicon?: Record<string, string>;
  extraTokenOverrides?: Record<string, string>;
}

/**
 * Builds dual-layer VO script (clean display tokens for subtitles + phonetic/expanded Indonesian TTS text)
 * with exact character-offset spans so timestamps map back to original display words without phonetic leaks.
 */
export function buildDualLayerVoScript(
  input: { displayText?: string; sceneBeats?: Array<{ sceneId: string; voText: string }> },
  opts: DualVoBuildOptions = {},
): DualLayerVoScript {
  const locale = opts.locale ?? "id";
  const rawLexicon = opts.lexicon ?? {};
  const overrides = opts.extraTokenOverrides ?? {};

  const lexiconLower = new Map<string, string>();
  const multiWordPhrases: Array<{ words: string[]; spoken: string }> = [];

  for (const [k, v] of Object.entries(rawLexicon)) {
    const cleanKey = k.trim();
    if (!cleanKey) continue;
    const keyTokens = cleanKey.split(/\s+/);
    if (keyTokens.length > 1) {
      multiWordPhrases.push({
        words: keyTokens.map((w) => w.toLowerCase()),
        spoken: v.trim(),
      });
    } else {
      lexiconLower.set(cleanKey.toLowerCase(), v.trim());
    }
  }
  multiWordPhrases.sort((a, b) => b.words.length - a.words.length);

  const overridesLower = new Map<string, string>();
  for (const [k, v] of Object.entries(overrides)) {
    overridesLower.set(k.trim().toLowerCase(), v.trim());
  }

  const beats: Array<{ sceneId?: string; voText: string }> =
    input.sceneBeats && input.sceneBeats.length > 0
      ? input.sceneBeats.map((b) => ({ sceneId: b.sceneId, voText: b.voText.trim() })).filter((b) => b.voText.length > 0)
      : [{ voText: (input.displayText ?? "").trim() }];

  const wordSpans: DisplayWordSpan[] = [];
  const sceneSpans: SceneVoBeatSpan[] = [];
  let ttsCursor = 0;
  const ttsPieces: string[] = [];

  const appendTtsPiece = (spokenWithPunct: string): { start: number; end: number } => {
    if (ttsPieces.length > 0) {
      ttsPieces.push(" ");
      ttsCursor += 1;
    }
    const start = ttsCursor;
    ttsPieces.push(spokenWithPunct);
    ttsCursor += spokenWithPunct.length;
    return { start, end: ttsCursor };
  };

  for (const beat of beats) {
    const rawTokens = beat.voText.split(/\s+/).filter(Boolean);
    if (rawTokens.length === 0) continue;

    const beatWordStartIdx = wordSpans.length;
    let beatCharStart = -1;
    let beatCharEnd = 0;

    let i = 0;
    while (i < rawTokens.length) {
      // 1. Currency multi-token pattern in Indonesian: "Rp 3 jutaan", "Rp 3,5 juta", "Rp 3 jt", "Rp 300 ribu"
      if (locale === "id") {
        const cur0 = splitLeadingTrailingPunct(rawTokens[i]);
        if (/^rp\.?$/i.test(cur0.core) && i + 1 < rawTokens.length) {
          const cur1 = splitLeadingTrailingPunct(rawTokens[i + 1]);
          if (/^(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)$/.test(cur1.core)) {
            const unitMap: Record<string, string> = {
              jt: "juta",
              juta: "juta",
              jutaan: "jutaan",
              rb: "ribu",
              ribu: "ribu",
              ribuan: "ribuan",
              miliar: "miliar",
            };
            const cur2 = i + 2 < rawTokens.length ? splitLeadingTrailingPunct(rawTokens[i + 2]) : null;
            if (cur2 && unitMap[cur2.core.toLowerCase()]) {
              const spokenPhrase = `${cur0.lead}${decimalStrToId(cur1.core)} ${unitMap[cur2.core.toLowerCase()]} rupiah${cur2.trail}`;
              const span = appendTtsPiece(spokenPhrase);
              if (beatCharStart < 0) beatCharStart = span.start;
              beatCharEnd = span.end;

              // Distribute character span proportionally across the 3 display tokens ["Rp", "3", "jutaan"]
              const totalLen = Math.max(1, span.end - span.start);
              const s0 = span.start;
              const s1 = span.start + Math.max(1, Math.floor(totalLen * 0.25));
              const s2 = span.start + Math.max(s1 - span.start + 1, Math.floor(totalLen * 0.6));
              wordSpans.push(
                { displayWord: rawTokens[i], ttsSpoken: "", ttsCharStart: s0, ttsCharEnd: s1, sceneId: beat.sceneId },
                { displayWord: rawTokens[i + 1], ttsSpoken: spokenPhrase, ttsCharStart: s1, ttsCharEnd: s2, sceneId: beat.sceneId },
                { displayWord: rawTokens[i + 2], ttsSpoken: "", ttsCharStart: s2, ttsCharEnd: span.end, sceneId: beat.sceneId },
              );
              i += 3;
              continue;
            } else {
              const spokenPhrase = `${cur0.lead}${decimalStrToId(cur1.core)} rupiah${cur1.trail}`;
              const span = appendTtsPiece(spokenPhrase);
              if (beatCharStart < 0) beatCharStart = span.start;
              beatCharEnd = span.end;
              const mid = span.start + Math.max(1, Math.floor((span.end - span.start) * 0.4));
              wordSpans.push(
                { displayWord: rawTokens[i], ttsSpoken: "", ttsCharStart: span.start, ttsCharEnd: mid, sceneId: beat.sceneId },
                { displayWord: rawTokens[i + 1], ttsSpoken: spokenPhrase, ttsCharStart: mid, ttsCharEnd: span.end, sceneId: beat.sceneId },
              );
              i += 2;
              continue;
            }
          }
        }
      }

      // 2. Multi-word lexicon phrase match (e.g. "Jaecoo J5" -> "Jaecoo J five", "Lexus ES350h" -> "Lexus E S tiga lima puluh H")
      let matchedPhrase: { words: string[]; spoken: string } | undefined;
      for (const phrase of multiWordPhrases) {
        if (i + phrase.words.length > rawTokens.length) continue;
        let allMatch = true;
        for (let k = 0; k < phrase.words.length; k++) {
          const { core } = splitLeadingTrailingPunct(rawTokens[i + k]);
          if (core.toLowerCase() !== phrase.words[k]) {
            allMatch = false;
            break;
          }
        }
        if (allMatch) {
          matchedPhrase = phrase;
          break;
        }
      }

      if (matchedPhrase) {
        const len = matchedPhrase.words.length;
        const firstParts = splitLeadingTrailingPunct(rawTokens[i]);
        const lastParts = splitLeadingTrailingPunct(rawTokens[i + len - 1]);
        const spokenPhrase = `${firstParts.lead}${matchedPhrase.spoken}${lastParts.trail}`;
        const span = appendTtsPiece(spokenPhrase);
        if (beatCharStart < 0) beatCharStart = span.start;
        beatCharEnd = span.end;

        const spanWidth = Math.max(len, span.end - span.start);
        for (let k = 0; k < len; k++) {
          const cStart = span.start + Math.floor((k * spanWidth) / len);
          const cEnd = k === len - 1 ? span.end : span.start + Math.max(cStart - span.start + 1, Math.floor(((k + 1) * spanWidth) / len));
          wordSpans.push({
            displayWord: rawTokens[i + k],
            ttsSpoken: k === 0 ? spokenPhrase : "",
            ttsCharStart: Math.min(cStart, span.end - 1),
            ttsCharEnd: Math.min(Math.max(cEnd, cStart + 1), span.end),
            sceneId: beat.sceneId,
          });
        }
        i += len;
        continue;
      }

      // 3. Single token normalization
      const { lead, core, trail } = splitLeadingTrailingPunct(rawTokens[i]);
      const spokenCore =
        locale === "id" ? normalizeSingleTokenId(core, lexiconLower, overridesLower) : lexiconLower.get(core.toLowerCase()) ?? core;
      const spokenWithPunct = `${lead}${spokenCore}${trail}`;
      const span = appendTtsPiece(spokenWithPunct);
      if (beatCharStart < 0) beatCharStart = span.start;
      beatCharEnd = span.end;

      wordSpans.push({
        displayWord: rawTokens[i],
        ttsSpoken: spokenWithPunct,
        ttsCharStart: span.start,
        ttsCharEnd: span.end,
        sceneId: beat.sceneId,
      });
      i += 1;
    }

    if (beat.sceneId && wordSpans.length > beatWordStartIdx) {
      sceneSpans.push({
        sceneId: beat.sceneId,
        voText: beat.voText,
        wordStartIdx: beatWordStartIdx,
        wordEndIdx: wordSpans.length - 1,
        ttsCharStart: beatCharStart,
        ttsCharEnd: beatCharEnd,
      });
    }
  }

  return {
    displayText: beats.map((b) => b.voText).join(" "),
    ttsText: ttsPieces.join(""),
    wordSpans,
    sceneSpans,
  };
}

export interface MappedSceneTiming {
  sceneId: string;
  spokenStartSec: number;
  spokenEndSec: number;
  recommendedDurationSec: number;
}

/**
 * Maps ElevenLabs character timestamps back onto clean display words and computes beat-synced scene durations.
 */
export function mapAlignmentToDisplayWords(
  dual: DualLayerVoScript,
  alignment: ElevenLabsAlignment,
  tailPadSec = 0.35,
): { words: WordTiming[]; sceneTimings: MappedSceneTiming[] } {
  const chars = alignment.characters ?? [];
  const starts = alignment.character_start_times_seconds ?? [];
  const ends = alignment.character_end_times_seconds ?? [];

  if (chars.length === 0 || dual.wordSpans.length === 0) {
    return { words: [], sceneTimings: [] };
  }

  // If ElevenLabs returned identical length or slightly shifted length, clamp safely
  const maxIdx = chars.length - 1;
  const words: WordTiming[] = dual.wordSpans.map((ws) => {
    const from = Math.min(maxIdx, Math.max(0, ws.ttsCharStart));
    const to = Math.min(maxIdx, Math.max(from, ws.ttsCharEnd - 1));
    let startSec = -1;
    let endSec = 0;
    for (let c = from; c <= to; c++) {
      if (!/\s/.test(chars[c] ?? "")) {
        if (startSec < 0) startSec = starts[c] ?? 0;
        endSec = Math.max(endSec, ends[c] ?? startSec);
      }
    }
    if (startSec < 0) {
      startSec = starts[from] ?? 0;
      endSec = Math.max(startSec + 0.05, ends[to] ?? startSec + 0.05);
    }
    return {
      word: ws.displayWord,
      startSec: Number(startSec.toFixed(3)),
      endSec: Number(Math.max(startSec + 0.02, endSec).toFixed(3)),
    };
  });

  const sceneTimings: MappedSceneTiming[] = [];
  for (let sIdx = 0; sIdx < dual.sceneSpans.length; sIdx++) {
    const sp = dual.sceneSpans[sIdx];
    const firstWord = words[sp.wordStartIdx];
    const lastWord = words[sp.wordEndIdx];
    const spokenStartSec = firstWord ? firstWord.startSec : 0;
    const spokenEndSec = lastWord ? lastWord.endSec : spokenStartSec + 1;
    sceneTimings.push({
      sceneId: sp.sceneId,
      spokenStartSec,
      spokenEndSec,
      recommendedDurationSec: 0,
    });
  }

  // Partition continuous timeline at inter-scene breath midpoints so sum(recommendedDurationSec) === lastSpokenEnd + tailPadSec
  if (sceneTimings.length > 0) {
    let prevCutSec = 0;
    for (let sIdx = 0; sIdx < sceneTimings.length; sIdx++) {
      const cur = sceneTimings[sIdx];
      const next = sceneTimings[sIdx + 1];
      const cutSec = next
        ? Number(((cur.spokenEndSec + next.spokenStartSec) / 2).toFixed(2))
        : Number((cur.spokenEndSec + tailPadSec).toFixed(2));
      const dur = Math.max(0.8, Number((cutSec - prevCutSec).toFixed(2)));
      cur.recommendedDurationSec = dur;
      prevCutSec = Number((prevCutSec + dur).toFixed(2));
    }
  }

  return { words, sceneTimings };
}
