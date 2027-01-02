import { numberToIndonesianWords } from "./lexicon.js";

export function foldPhoneticId(raw: string): string {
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

export function charLevenshtein(a: string, b: string): number {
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

export function tokensSimilar(exp: string, act: string): boolean {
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

export const KNOWN_ASR_HALLUCINATION_TRAPS: Array<{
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
