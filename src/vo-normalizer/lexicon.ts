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

export function decimalStrToId(numStr: string): string {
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

export function splitLeadingTrailingPunct(token: string): { lead: string; core: string; trail: string } {
  const leadMatch = token.match(/^[("'“‘[]+/);
  const lead = leadMatch ? leadMatch[0] : "";
  const rest = token.slice(lead.length);
  const trailMatch = rest.match(/[)"'”’\].,!?;:]+$/);
  const trail = trailMatch ? trailMatch[0] : "";
  const core = rest.slice(0, rest.length - trail.length);
  return { lead, core, trail };
}

export function normalizeSingleTokenId(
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
