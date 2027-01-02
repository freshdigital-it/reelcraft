import {
  KNOWN_ASR_HALLUCINATION_TRAPS,
  foldPhoneticId,
  tokensSimilar,
  type VoAsrReport,
} from "./loudness.js";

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
