import type { ElevenLabsAlignment } from "./subtitle-core.js";
import type { WordTiming } from "./types.js";

const UNITS_ID = [
  "",
  "satu",
  "dua",
  "tiga",
  "empat",
  "lima",
  "enam",
  "tujuh",
  "delapan",
  "sembilan",
  "sepuluh",
  "sebelas",
];

export function numberToIndonesianWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const intVal = Math.floor(n);
  if (intVal === 0) return "nol";
  return convertPositiveIntId(intVal).trim().replace(/\s+/g, " ");
}

function convertPositiveIntId(n: number): string {
  if (n < 12) return UNITS_ID[n];
  if (n < 20) return `${UNITS_ID[n - 10]} belas`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return `${UNITS_ID[tens]} puluh${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  if (n < 200) {
    const rem = n - 100;
    return `seratus${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return `${UNITS_ID[hundreds]} ratus${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  if (n < 2000) {
    const rem = n - 1000;
    return `seribu${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  if (n < 1_000_000) {
    const thousands = Math.floor(n / 1000);
    const rem = n % 1000;
    return `${convertPositiveIntId(thousands)} ribu${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  if (n < 1_000_000_000) {
    const millions = Math.floor(n / 1_000_000);
    const rem = n % 1_000_000;
    return `${convertPositiveIntId(millions)} juta${rem ? ` ${convertPositiveIntId(rem)}` : ""}`;
  }
  return String(n);
}

function decimalStrToId(numStr: string): string {
  // Handle Indonesian thousands dot separator: e.g. "3.000.000" -> "3000000", "1.500,5" -> "1500.5"
  let cleaned = numStr.trim();
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, "").replace(",", ".");
  } else {
    cleaned = cleaned.replace(",", ".");
  }
  if (!cleaned.includes(".")) {
    const parsed = Number.parseInt(cleaned, 10);
    return Number.isFinite(parsed) ? numberToIndonesianWords(parsed) : numStr;
  }
  const [whole, frac] = cleaned.split(".");
  const wholeWords = numberToIndonesianWords(Number.parseInt(whole || "0", 10));
  const fracWords = (frac || "")
    .split("")
    .map((d) => numberToIndonesianWords(Number.parseInt(d, 10)))
    .join(" ");
  return `${wholeWords} koma ${fracWords}`.trim();
}

const LETTER_PHONETICS_ID: Record<string, string> = {
  A: "A",
  B: "be",
  C: "ce",
  D: "de",
  E: "E",
  F: "ef",
  G: "ge",
  H: "ha",
  I: "i",
  J: "je",
  K: "ka",
  L: "el",
  M: "em",
  N: "en",
  O: "O",
  P: "pe",
  Q: "kiu",
  R: "er",
  S: "es",
  T: "te",
  U: "u",
  V: "vi",
  W: "we",
  X: "eks",
  Y: "ye",
  Z: "zet",
};

function spellLettersId(letters: string): string {
  return letters
    .split("")
    .map((ch) => LETTER_PHONETICS_ID[ch.toUpperCase()] ?? ch)
    .join(" ");
}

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

function splitLeadingTrailingPunct(token: string): { lead: string; core: string; trail: string } {
  const leadMatch = token.match(/^[("'“‘[]+/);
  const lead = leadMatch ? leadMatch[0] : "";
  const rest = token.slice(lead.length);
  const trailMatch = rest.match(/[)"'”’\].,!?;:]+$/);
  const trail = trailMatch ? trailMatch[0] : "";
  const core = rest.slice(0, rest.length - trail.length);
  return { lead, core, trail };
}

function normalizeSingleTokenId(
  core: string,
  lexiconLower: Map<string, string>,
  overridesLower: Map<string, string>,
): string {
  if (!core) return core;
  const lower = core.toLowerCase();

  if (overridesLower.has(lower)) {
    return overridesLower.get(lower)!;
  }
  if (lexiconLower.has(lower)) {
    return lexiconLower.get(lower)!;
  }

  // Indonesian homograph trap: "cat" (paint) vs English "cat"
  if (lower === "cat") return "cet";
  if (lower === "catnya") return "cetnya";
  if (lower === "dicat") return "dicet";

  // Slash ratios & abbreviations
  if (lower === "50/50") return "fifty fifty";
  if (lower === "s/d" || lower === "s.d." || lower === "s.d") return "sampai dengan";
  if (lower === "dll" || lower === "dll.") return "dan lain lain";
  if (lower === "jt") return "juta";
  if (lower === "thn") return "tahun";

  // Percentage e.g. 0%, 100%, 3,5%
  const pctMatch = core.match(/^(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)%$/);
  if (pctMatch) {
    return `${decimalStrToId(pctMatch[1])} persen`;
  }

  // Pure number e.g. 220, 50.000, 3.000.000, 16,1
  if (/^(?:\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)$/.test(core)) {
    return decimalStrToId(core);
  }

  // Compact currency e.g. Rp3jt, Rp3.000.000, Rp50.000
  const rpCompact = core.match(
    /^rp\.?(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(jt|juta|jutaan|rb|ribu)?$/i,
  );
  if (rpCompact) {
    const unitMap: Record<string, string> = {
      jt: "juta",
      juta: "juta",
      jutaan: "jutaan",
      rb: "ribu",
      ribu: "ribu",
    };
    const numPart = decimalStrToId(rpCompact[1]);
    const unitPart = rpCompact[2] ? ` ${unitMap[rpCompact[2].toLowerCase()] ?? rpCompact[2]}` : "";
    return `${numPart}${unitPart} rupiah`;
  }

  // Alphanumeric automotive / tech codes: e.g. 2K, 9H, 10H+, ES350h, 320i, J5, X9, S5, CR-V
  if (/^(?=.*[0-9])(?=.*[A-Za-z])[A-Za-z0-9+-]+$/.test(core)) {
    const parts = core.match(/[A-Za-z]+|\d+|\+/g) ?? [core];
    const spokenParts = parts.map((p) => {
      if (p === "+") return "plus";
      if (/^\d+$/.test(p)) return numberToIndonesianWords(Number.parseInt(p, 10));
      if (p.length <= 3) return spellLettersId(p);
      return p;
    });
    return spokenParts.join(" ");
  }

  // Hyphenated uppercase codes like CR-V, HR-V
  if (/^[A-Z]{1,3}-[A-Z0-9]{1,3}$/.test(core)) {
    const [a, b] = core.split("-");
    const partA = spellLettersId(a);
    const partB = /^\d+$/.test(b) ? numberToIndonesianWords(Number.parseInt(b, 10)) : spellLettersId(b);
    return `${partA} ${partB}`;
  }

  return core;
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

function foldPhoneticId(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((tok) => {
      if (/^\d+$/.test(tok)) {
        return numberToIndonesianWords(Number.parseInt(tok, 10)).split(/\s+/);
      }
      const pct = tok.match(/^(\d+)%$/);
      if (pct) {
        return [...numberToIndonesianWords(Number.parseInt(pct[1], 10)).split(/\s+/), "persen"];
      }
      return [tok];
    })
    .map((w) =>
      w
        .replace(/ph/g, "f")
        .replace(/x/g, "ks")
        .replace(/q/g, "k")
        .replace(/v/g, "f")
        .replace(/oo/g, "u")
        .replace(/ee/g, "i")
        .replace(/c(?=[aou])/g, "k"),
    )
    .join(" ");
}

function charLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

function tokensSimilar(exp: string, act: string): boolean {
  if (exp === act) return true;
  // Indonesian "cat" (cet) MUST NOT match "ket" (English cat) or "bodi"
  if ((exp === "cet" || exp === "cat") && (act === "ket" || act === "kat" || act === "bodi")) {
    return false;
  }
  const dist = charLevenshtein(exp, act);
  const maxLen = Math.max(exp.length, act.length);
  if (maxLen <= 3) return dist === 0;
  if (maxLen <= 5) return dist <= 1;
  return dist / maxLen <= 0.34;
}

export interface VoAsrReport {
  passed: boolean;
  attemptCount: number;
  transcript: string;
  similarity: number;
  mismatchedTokens: Array<{ expected: string; heard: string }>;
  trapsTriggered: string[];
}

const KNOWN_ASR_HALLUCINATION_TRAPS: Array<{
  id: string;
  whenDisplayMatches: RegExp;
  badHeardRegex: RegExp;
  overrideToken: [string, string];
}> = [
  {
    id: "cat_pronounced_as_english_ket",
    whenDisplayMatches: /\bcat\b/i,
    badHeardRegex: /\b(ket|kat|permukaan\s+bodi\s+dipoles)\b/i,
    overrideToken: ["cat", "cet"],
  },
  {
    id: "rp_pronounced_as_raf_or_mulair",
    whenDisplayMatches: /\brp\.?\s*\d/i,
    badHeardRegex: /\b(raf|mulair|ra\s+tiga)\b/i,
    overrideToken: ["Rp", "rupiah"],
  },
  {
    id: "50_50_gibberish",
    whenDisplayMatches: /\b50\/50\b/,
    badHeardRegex: /\b(fanta|fendi|fiwopulu|femdi)\b/i,
    overrideToken: ["50/50", "lima puluh lima puluh"],
  },
  {
    id: "2k_pronounced_as_two_key",
    whenDisplayMatches: /\b2k\b/i,
    badHeardRegex: /\b(two\s+key|tu\s+ki)\b/i,
    overrideToken: ["2K", "dua ka"],
  },
  {
    id: "ioniq_5_pronounced_as_light",
    whenDisplayMatches: /\bioniq\s+5\b/i,
    badHeardRegex: /\b(light|lait)\b/i,
    overrideToken: ["Ioniq", "Ayonik"],
  },
];

/**
 * Evaluates ASR transcript of generated VO MP3 against expected script.
 */
export function evaluateVoAsrTranscript(
  displayText: string,
  ttsText: string,
  transcript: string,
  minSimilarity = 0.78,
): Omit<VoAsrReport, "attemptCount"> & { suggestedOverrides: Record<string, string> } {
  const trapsTriggered: string[] = [];
  const suggestedOverrides: Record<string, string> = {};

  for (const trap of KNOWN_ASR_HALLUCINATION_TRAPS) {
    if (trap.whenDisplayMatches.test(displayText) && trap.badHeardRegex.test(transcript)) {
      trapsTriggered.push(trap.id);
      suggestedOverrides[trap.overrideToken[0]] = trap.overrideToken[1];
    }
  }

  const expTokens = foldPhoneticId(ttsText).split(/\s+/).filter(Boolean);
  const actTokens = foldPhoneticId(transcript).split(/\s+/).filter(Boolean);

  if (expTokens.length === 0) {
    return {
      passed: true,
      transcript,
      similarity: 1,
      mismatchedTokens: [],
      trapsTriggered: [],
      suggestedOverrides: {},
    };
  }
  if (actTokens.length === 0) {
    return {
      passed: false,
      transcript,
      similarity: 0,
      mismatchedTokens: [{ expected: expTokens.slice(0, 5).join(" "), heard: "<silent/empty>" }],
      trapsTriggered,
      suggestedOverrides,
    };
  }

  // Word-level DP alignment using fuzzy token similarity
  const m = expTokens.length;
  const n = actTokens.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const same = tokensSimilar(expTokens[i - 1], actTokens[j - 1]);
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (same ? 0 : 1),
      );
    }
  }

  // Backtrack up to 8 mismatched words for diagnostic clarity
  const mismatchedTokens: Array<{ expected: string; heard: string }> = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const same = tokensSimilar(expTokens[i - 1], actTokens[j - 1]);
    if (dp[i][j] === dp[i - 1][j - 1] + (same ? 0 : 1)) {
      if (!same) {
        mismatchedTokens.unshift({ expected: expTokens[i - 1], heard: actTokens[j - 1] });
      }
      i--;
      j--;
    } else if (dp[i][j] === dp[i - 1][j] + 1) {
      mismatchedTokens.unshift({ expected: expTokens[i - 1], heard: "<missing>" });
      i--;
    } else {
      j--;
    }
  }
  while (i > 0) {
    mismatchedTokens.unshift({ expected: expTokens[i - 1], heard: "<missing>" });
    i--;
  }

  const wordDistance = dp[m][n];
  const similarity = Number(Math.max(0, 1 - wordDistance / Math.max(m, n)).toFixed(3));
  const passed = trapsTriggered.length === 0 && similarity >= minSimilarity;

  return {
    passed,
    transcript,
    similarity,
    mismatchedTokens: mismatchedTokens.slice(0, 10),
    trapsTriggered,
    suggestedOverrides,
  };
}
