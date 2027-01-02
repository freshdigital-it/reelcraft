import type { CreativeDna, VideoSpec } from "../../types.js";
import { normalizeScenes } from "../../validator-core.js";
import type {
  HookPattern,
  PatternInsightRow,
  ReportingCreativeMetricRow,
  ScoredCreativeMetric,
} from "./models.js";

export function classifyHookPattern(hookText?: string | null): HookPattern {
  const text = (hookText ?? "").trim().toLowerCase();
  if (!text) return "general";
  if (/(mitos|salah kaprah|jangan pernah|stop |ternyata salah|fakta vs|bukan cuma)/.test(text)) {
    return "myth_bust";
  }
  if (/(before|after|sebelum|sesudah|transformasi|berubah total|hasil akhir)/.test(text)) {
    return "before_after";
  }
  if (/(asmr|dengerin|suara |tanpa ngomong|satisfying)/.test(text)) {
    return "asmr_direct";
  }
  if (/(\d+%|\d+\s*(detik|menit|jam|hari|tahun|juta|rb|ribu|x|kali|alasan|tips|cara|fakta|rahasia|langkah|hal|kesalahan|keunggulan))/.test(text)) {
    return "numeric_proof";
  }
  if (/(\?|pernah|kenapa|kok bisa|masih sering|takut|bikin rusak|baret|kusam|masalah)/.test(text)) {
    return "problem_question";
  }
  return "general";
}

export function extractCreativeDnaFromSpec(spec: VideoSpec): CreativeDna {
  const scenes = normalizeScenes(spec);
  const firstScene = scenes[0];
  const hookText =
    spec.hook.text.trim() ||
    firstScene?.headline?.trim() ||
    spec.vo.text.split(/[.!?\n]/)[0]?.trim() ||
    "";

  let hookVisualType: CreativeDna["hookVisualType"] = "wide_reveal";
  if (firstScene) {
    if (firstScene.type === "split-screen" || firstScene.type === "before-after") {
      hookVisualType = "split_comparison";
    } else if (firstScene.type === "motion-card" || firstScene.type === "kinetic-text") {
      hookVisualType = "text_card";
    } else if (firstScene.type === "image-pan") {
      hookVisualType = "photo_hero";
    } else if (firstScene.type === "footage" || firstScene.type === "blender-3d") {
      hookVisualType = "close_up_action";
    }
  }

  let audioStyle: "vo_bgm" | "asmr_only" | "music_only" | "none" = "vo_bgm";
  const hasVo = Boolean(spec.vo.text.trim() || spec.vo.audioSrc);
  const hasBgm = Boolean(spec.audio?.bgm?.src);
  if (hasVo && hasBgm) audioStyle = "vo_bgm";
  else if (hasVo) audioStyle = "vo_bgm";
  else if (hasBgm) audioStyle = "music_only";
  else audioStyle = "asmr_only";

  const ctaRaw = (spec.outro.ctaText ?? "").toLowerCase();
  let ctaType: CreativeDna["ctaType"] = "whatsapp_bio";
  if (ctaRaw.includes("dm")) ctaType = "dm_keyword";
  else if (ctaRaw.includes("book") || ctaRaw.includes("jadwal")) ctaType = "booking";
  else if (!ctaRaw.trim()) ctaType = "none";

  const assetIds = new Set<string>();
  for (const sc of scenes) {
    if (sc.mediaSrc?.startsWith("gdrive:")) assetIds.add(sc.mediaSrc);
    if (sc.secondarySrc?.startsWith("gdrive:")) assetIds.add(sc.secondarySrc);
  }
  if (spec.outro.bgImage?.startsWith("gdrive:")) {
    assetIds.add(spec.outro.bgImage);
  }

  const totalDuration =
    scenes.reduce((acc, s) => acc + (s.durationSec || 0), 0) + (spec.outro.durationSec || 0);

  return {
    creativeId: spec.jobId,
    client: spec.client,
    jobId: spec.jobId,
    contentTaskId: spec.contentTaskId,
    contentFormat: "reels",
    pillar: spec.template,
    hookText,
    hookPattern: classifyHookPattern(hookText),
    hookVisualType,
    openingAssetId: firstScene?.mediaSrc?.startsWith("gdrive:") ? firstScene.mediaSrc : undefined,
    audioStyle,
    ctaType,
    template: spec.template,
    durationSec: Number(totalDuration.toFixed(2)),
    assetIds: [...assetIds],
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function computeRawChannelScore(row: ReportingCreativeMetricRow): number | null {
  if (row.channel === "meta_ads") {
    if (typeof row.roas === "number" && row.roas > 0) return row.roas * 10;
    if (typeof row.cplIdr === "number" && row.cplIdr > 0) return 1_000_000 / row.cplIdr;
    if (typeof row.ctr === "number" && row.ctr > 0) {
      return row.ctr * 100 + (typeof row.hookRate3s === "number" ? row.hookRate3s * 20 : 0);
    }
    return null;
  }
  const rawDenom = row.reach ?? row.views ?? 0;
  const saveShareBonus =
    rawDenom > 0 ? (((row.saves ?? 0) + (row.shares ?? 0)) / rawDenom) * 1000 : 0;
  if (typeof row.engagementRate === "number" && row.engagementRate > 0) {
    return row.engagementRate * 100 + saveShareBonus;
  }
  if (typeof row.views === "number" && row.views > 0) {
    return Math.log10(row.views + 1) * 10 + saveShareBonus;
  }
  return null;
}

export function computeClientPerformanceTiers(
  rows: Array<ReportingCreativeMetricRow & { resolvedCreativeId: string }>,
): ScoredCreativeMetric[] {
  const byChannel = new Map<string, number[]>();
  const prelim = rows.map((row) => {
    const rawScore = computeRawChannelScore(row);
    if (rawScore !== null && Number.isFinite(rawScore) && rawScore > 0) {
      const list = byChannel.get(row.channel) ?? [];
      list.push(rawScore);
      byChannel.set(row.channel, list);
    }
    return { ...row, rawScore };
  });

  return prelim.map((item) => {
    const scores = byChannel.get(item.channel) ?? [];
    if (item.rawScore === null || scores.length === 0) {
      return {
        ...item,
        relativeScore: null,
        tier: "insufficient_data" as const,
      };
    }
    const med = median(scores);
    if (med <= 0) {
      return {
        ...item,
        relativeScore: null,
        tier: "insufficient_data" as const,
      };
    }
    const relativeScore = Number((item.rawScore / med).toFixed(3));
    let tier: "winning" | "average" | "weak" = "average";
    if (scores.length >= 4) {
      const p75 = percentile(scores, 0.75);
      const p25 = percentile(scores, 0.25);
      if (item.rawScore >= p75 && relativeScore >= 1.1) tier = "winning";
      else if (item.rawScore <= p25 && relativeScore <= 0.85) tier = "weak";
    } else {
      if (relativeScore >= 1.35) tier = "winning";
      else if (relativeScore <= 0.7) tier = "weak";
    }
    return {
      ...item,
      relativeScore,
      tier,
    };
  });
}

export function aggregatePatternBuckets(
  rows: Array<{ key: string | null; relative_score: number | null; tier: string | null }>,
): PatternInsightRow[] {
  const buckets = new Map<string, { scores: number[]; wins: number; count: number }>();
  for (const r of rows) {
    if (!r.key || r.relative_score === null) continue;
    const entry = buckets.get(r.key) ?? { scores: [], wins: 0, count: 0 };
    entry.count += 1;
    entry.scores.push(r.relative_score);
    if (r.tier === "winning") entry.wins += 1;
    buckets.set(r.key, entry);
  }

  return [...buckets.entries()]
    .map(([key, b]) => {
      const avg = b.scores.reduce((a, v) => a + v, 0) / b.scores.length;
      const winRatePct = Math.round((b.wins / b.count) * 100);
      let confidence: PatternInsightRow["confidence"] = "early_observation";
      if (b.count >= 5) {
        if (avg >= 1.2 || winRatePct >= 40) confidence = "winning_pattern";
        else if (avg <= 0.8) confidence = "underperforming";
        else confidence = "baseline";
      }
      return {
        key,
        sampleSize: b.count,
        winCount: b.wins,
        winRatePct,
        avgRelativeScore: Number(avg.toFixed(2)),
        confidence,
      };
    })
    .sort((a, b) => b.avgRelativeScore - a.avgRelativeScore || b.sampleSize - a.sampleSize);
}
