import { CreativeDnaSchema, type CreativeDna, type VideoSpec } from "../types.js";
import { normalizeScenes } from "../validator-core.js";
import type { CloudEnv } from "./env.js";
import { decryptIntegrationSecret } from "./standalone-auth.js";
import { validateSafeOutboundHttpsUrl } from "./url-guard.js";

export type HookPattern =
  | "problem_question"
  | "numeric_proof"
  | "before_after"
  | "myth_bust"
  | "asmr_direct"
  | "general";

export interface ReportingCreativeMetricRow {
  creativeId?: string;
  contentTaskId?: string | null;
  channel: "instagram_organic" | "facebook_organic" | "meta_ads";
  metricDate?: string | null;
  contentFormat?: string;
  publishedAt?: string | null;
  caption?: string | null;
  views?: number | null;
  reach?: number | null;
  saves?: number | null;
  shares?: number | null;
  comments?: number | null;
  engagementRate?: number | null;
  ctr?: number | null;
  hookRate3s?: number | null;
  spendIdr?: number | null;
  leads?: number | null;
  cplIdr?: number | null;
  roas?: number | null;
}

export interface ScoredCreativeMetric extends ReportingCreativeMetricRow {
  resolvedCreativeId: string;
  rawScore: number | null;
  relativeScore: number | null;
  tier: "winning" | "average" | "weak" | "insufficient_data";
}

export interface PatternInsightRow {
  key: string;
  sampleSize: number;
  winCount: number;
  winRatePct: number;
  avgRelativeScore: number;
  confidence: "winning_pattern" | "baseline" | "underperforming" | "early_observation";
}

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

async function refreshAssetUsageCounters(env: CloudEnv, assetIds: string[]): Promise<void> {
  const uniqueIds = [...new Set(assetIds.filter((id) => id.startsWith("gdrive:")))];
  for (const assetId of uniqueIds) {
    const agg = await env.REELCRAFT_DB.prepare(
      `SELECT COUNT(*) as cnt, MAX(used_at) as last_used FROM asset_usage WHERE asset_id = ?`,
    )
      .bind(assetId)
      .first<{ cnt: number; last_used: string | null }>();

    await env.REELCRAFT_DB.prepare(
      `UPDATE asset_catalog SET used_count = ?, last_used_at = ? WHERE asset_id = ?`,
    )
      .bind(agg?.cnt ?? 0, agg?.last_used ?? null, assetId)
      .run();

    // Update segment-level usage counters by checking overlapping clip ranges
    const segRows = await env.REELCRAFT_DB.prepare(
      `SELECT segment_id, start_sec, end_sec FROM asset_segments WHERE asset_id = ?`,
    )
      .bind(assetId)
      .all<{ segment_id: string; start_sec: number; end_sec: number }>();

    for (const seg of segRows.results ?? []) {
      const segAgg = await env.REELCRAFT_DB.prepare(
        `SELECT COUNT(*) as cnt, MAX(used_at) as last_used
         FROM asset_usage
         WHERE asset_id = ?
           AND (
             segment_id = ?
             OR (clip_start_sec IS NOT NULL AND clip_end_sec IS NOT NULL
                 AND clip_start_sec < ? AND clip_end_sec > ?)
           )`,
      )
        .bind(assetId, seg.segment_id, seg.end_sec, seg.start_sec)
        .first<{ cnt: number; last_used: string | null }>();

      await env.REELCRAFT_DB.prepare(
        `UPDATE asset_segments SET used_count = ?, last_used_at = ? WHERE segment_id = ?`,
      )
        .bind(segAgg?.cnt ?? 0, segAgg?.last_used ?? null, seg.segment_id)
        .run();
    }
  }
}

export async function recordJobUsageAndCreativeDna(
  env: CloudEnv,
  spec: VideoSpec,
  publishedAt?: string | null,
): Promise<CreativeDna> {
  const dna = extractCreativeDnaFromSpec(spec);
  const now = new Date().toISOString();

  await env.REELCRAFT_DB.prepare(
    `INSERT INTO creative_items (
      creative_id, client_slug, job_id, content_task_id, content_format, pillar,
      hook_text, hook_pattern, hook_visual_type, opening_asset_id, audio_style,
      cta_type, template, duration_sec, asset_ids_json, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_slug, creative_id) DO UPDATE SET
      content_task_id = COALESCE(excluded.content_task_id, creative_items.content_task_id),
      content_format = excluded.content_format,
      pillar = excluded.pillar,
      hook_text = excluded.hook_text,
      hook_pattern = excluded.hook_pattern,
      hook_visual_type = excluded.hook_visual_type,
      opening_asset_id = excluded.opening_asset_id,
      audio_style = excluded.audio_style,
      cta_type = excluded.cta_type,
      template = excluded.template,
      duration_sec = excluded.duration_sec,
      asset_ids_json = excluded.asset_ids_json,
      published_at = COALESCE(excluded.published_at, creative_items.published_at),
      updated_at = excluded.updated_at`,
  )
    .bind(
      dna.creativeId,
      dna.client,
      dna.jobId ?? null,
      dna.contentTaskId ?? null,
      dna.contentFormat,
      dna.pillar ?? null,
      dna.hookText ?? null,
      dna.hookPattern ?? null,
      dna.hookVisualType ?? null,
      dna.openingAssetId ?? null,
      dna.audioStyle ?? null,
      dna.ctaType ?? null,
      dna.template ?? null,
      dna.durationSec ?? null,
      JSON.stringify(dna.assetIds),
      publishedAt ?? null,
      now,
    )
    .run();

  // Gather previously linked assets so removals also decrement cleanly
  const prevRows = await env.REELCRAFT_DB.prepare(
    `SELECT DISTINCT asset_id FROM asset_usage WHERE job_id = ?`,
  )
    .bind(spec.jobId)
    .all<{ asset_id: string }>();
  const affectedAssetIds = new Set<string>((prevRows.results ?? []).map((r) => r.asset_id));

  await env.REELCRAFT_DB.prepare(`DELETE FROM asset_usage WHERE job_id = ?`)
    .bind(spec.jobId)
    .run();

  const scenes = normalizeScenes(spec);
  let seq = 0;
  for (const sc of scenes) {
    const clipStart = sc.clipStartSec ?? 0;
    const clipEnd = clipStart + (sc.durationSec || 0);
    for (const src of [sc.mediaSrc, sc.secondarySrc]) {
      if (!src || !src.startsWith("gdrive:")) continue;
      // Only record usage if the asset exists in asset_catalog (FK safe)
      const exists = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id FROM asset_catalog WHERE asset_id = ?`,
      )
        .bind(src)
        .first<{ asset_id: string }>();
      if (!exists) continue;
      seq += 1;
      affectedAssetIds.add(src);
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO asset_usage (
          usage_id, asset_id, client_slug, job_id, content_task_id,
          content_format, clip_start_sec, clip_end_sec, used_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          `use_${spec.jobId}_${seq}`,
          src,
          spec.client,
          spec.jobId,
          spec.contentTaskId ?? null,
          dna.contentFormat,
          clipStart,
          clipEnd,
          now,
        )
        .run();
    }
  }

  if (spec.outro.bgImage?.startsWith("gdrive:")) {
    const exists = await env.REELCRAFT_DB.prepare(
      `SELECT asset_id FROM asset_catalog WHERE asset_id = ?`,
    )
      .bind(spec.outro.bgImage)
      .first<{ asset_id: string }>();
    if (exists) {
      seq += 1;
      affectedAssetIds.add(spec.outro.bgImage);
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO asset_usage (
          usage_id, asset_id, client_slug, job_id, content_task_id,
          content_format, clip_start_sec, clip_end_sec, used_at
        ) VALUES (?, ?, ?, ?, ?, 'outro', NULL, NULL, ?)`,
      )
        .bind(
          `use_${spec.jobId}_${seq}`,
          spec.outro.bgImage,
          spec.client,
          spec.jobId,
          spec.contentTaskId ?? null,
          now,
        )
        .run();
    }
  }

  await refreshAssetUsageCounters(env, [...affectedAssetIds]);
  return dna;
}

export async function upsertCreativeDna(
  env: CloudEnv,
  raw: unknown,
): Promise<CreativeDna> {
  const parsed = CreativeDnaSchema.parse(raw);
  const hookPattern = parsed.hookPattern ?? classifyHookPattern(parsed.hookText);
  const now = new Date().toISOString();

  await env.REELCRAFT_DB.prepare(
    `INSERT INTO creative_items (
      creative_id, client_slug, job_id, content_task_id, content_format, pillar,
      hook_text, hook_pattern, hook_visual_type, opening_asset_id, audio_style,
      cta_type, template, duration_sec, asset_ids_json, published_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_slug, creative_id) DO UPDATE SET
      content_task_id = COALESCE(excluded.content_task_id, creative_items.content_task_id),
      content_format = excluded.content_format,
      pillar = COALESCE(excluded.pillar, creative_items.pillar),
      hook_text = COALESCE(excluded.hook_text, creative_items.hook_text),
      hook_pattern = COALESCE(excluded.hook_pattern, creative_items.hook_pattern),
      hook_visual_type = COALESCE(excluded.hook_visual_type, creative_items.hook_visual_type),
      opening_asset_id = COALESCE(excluded.opening_asset_id, creative_items.opening_asset_id),
      audio_style = COALESCE(excluded.audio_style, creative_items.audio_style),
      cta_type = COALESCE(excluded.cta_type, creative_items.cta_type),
      template = COALESCE(excluded.template, creative_items.template),
      duration_sec = COALESCE(excluded.duration_sec, creative_items.duration_sec),
      asset_ids_json = excluded.asset_ids_json,
      published_at = COALESCE(excluded.published_at, creative_items.published_at),
      updated_at = excluded.updated_at`,
  )
    .bind(
      parsed.creativeId,
      parsed.client,
      parsed.jobId ?? null,
      parsed.contentTaskId ?? null,
      parsed.contentFormat,
      parsed.pillar ?? null,
      parsed.hookText ?? null,
      hookPattern,
      parsed.hookVisualType ?? null,
      parsed.openingAssetId ?? null,
      parsed.audioStyle ?? null,
      parsed.ctaType ?? null,
      parsed.template ?? null,
      parsed.durationSec ?? null,
      JSON.stringify(parsed.assetIds),
      parsed.publishedAt ?? null,
      now,
    )
    .run();

  if (!parsed.jobId) {
    const taskKey = parsed.contentTaskId || parsed.creativeId;
    const prevRows = await env.REELCRAFT_DB.prepare(
      `SELECT DISTINCT asset_id FROM asset_usage WHERE content_task_id = ? AND job_id IS NULL`,
    )
      .bind(taskKey)
      .all<{ asset_id: string }>();
    const affected = new Set<string>((prevRows.results ?? []).map((r) => r.asset_id));

    await env.REELCRAFT_DB.prepare(
      `DELETE FROM asset_usage WHERE content_task_id = ? AND job_id IS NULL`,
    )
      .bind(taskKey)
      .run();

    let seq = 0;
    for (const assetId of parsed.assetIds) {
      if (!assetId.startsWith("gdrive:")) continue;
      const exists = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id FROM asset_catalog WHERE asset_id = ?`,
      )
        .bind(assetId)
        .first<{ asset_id: string }>();
      if (!exists) continue;
      seq += 1;
      affected.add(assetId);
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO asset_usage (
          usage_id, asset_id, client_slug, job_id, content_task_id,
          content_format, clip_start_sec, clip_end_sec, used_at
        ) VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL, ?)`,
      )
        .bind(`use_ext_${parsed.creativeId}_${seq}`, assetId, parsed.client, taskKey, parsed.contentFormat, now)
        .run();
    }
    if (affected.size > 0) {
      await refreshAssetUsageCounters(env, [...affected]);
    }
  }

  return { ...parsed, hookPattern };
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

export async function ingestClientPerformanceRows(
  env: CloudEnv,
  clientSlug: string,
  incoming: ReportingCreativeMetricRow[],
  source: "push" | "http-pull" | "skipped" = "push",
): Promise<{
  ok: boolean;
  clientSlug: string;
  synced: number;
  winningCount: number;
  source: "push" | "http-pull" | "skipped";
  error?: string;
}> {
  if (incoming.length === 0) {
    return { ok: true, clientSlug, synced: 0, winningCount: 0, source };
  }

  // Match incoming rows to existing creative_items by content_task_id or creative_id
  const existingCreatives = await env.REELCRAFT_DB.prepare(
    `SELECT creative_id, content_task_id FROM creative_items WHERE client_slug = ?`,
  )
    .bind(clientSlug)
    .all<{ creative_id: string; content_task_id: string | null }>();

  const byId = new Set((existingCreatives.results ?? []).map((r) => r.creative_id));
  const byTaskId = new Map(
    (existingCreatives.results ?? [])
      .filter((r) => r.content_task_id)
      .map((r) => [r.content_task_id as string, r.creative_id]),
  );

  const now = new Date().toISOString();
  const resolvedRows: Array<ReportingCreativeMetricRow & { resolvedCreativeId: string }> = [];

  for (const row of incoming) {
    let resolvedId =
      (row.creativeId && byId.has(row.creativeId) ? row.creativeId : undefined) ||
      (row.contentTaskId ? byTaskId.get(row.contentTaskId) : undefined) ||
      row.creativeId ||
      (row.contentTaskId ? `task_${row.contentTaskId}` : undefined);
    if (!resolvedId) continue;

    if (!byId.has(resolvedId)) {
      const hookText = row.caption ? row.caption.split(/\n/)[0]?.slice(0, 160) : null;
      await env.REELCRAFT_DB.prepare(
        `INSERT OR IGNORE INTO creative_items (
          creative_id, client_slug, content_task_id, content_format,
          hook_text, hook_pattern, published_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          resolvedId,
          clientSlug,
          row.contentTaskId ?? null,
          row.contentFormat || (row.channel === "meta_ads" ? "meta_ad" : "reels"),
          hookText,
          classifyHookPattern(hookText),
          row.publishedAt ?? now,
          now,
        )
        .run();
      byId.add(resolvedId);
    }

    resolvedRows.push({ ...row, resolvedCreativeId: resolvedId });
  }

  const scored = computeClientPerformanceTiers(resolvedRows);
  let winningCount = 0;

  for (const s of scored) {
    if (s.tier === "winning") winningCount += 1;
    const metricDate =
      (s.metricDate && /^\d{4}-\d{2}-\d{2}/.test(s.metricDate) ? s.metricDate.slice(0, 10) : null) ||
      (s.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(s.publishedAt) ? s.publishedAt.slice(0, 10) : null) ||
      now.slice(0, 10);
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO creative_performance (
        creative_id, channel, client_slug, metric_date, views, reach, saves, shares, comments,
        engagement_rate, ctr, hook_rate_3s, spend_idr, leads, cpl_idr, roas,
        relative_score, tier, synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(client_slug, creative_id, channel, metric_date) DO UPDATE SET
        views = excluded.views,
        reach = excluded.reach,
        saves = excluded.saves,
        shares = excluded.shares,
        comments = excluded.comments,
        engagement_rate = excluded.engagement_rate,
        ctr = excluded.ctr,
        hook_rate_3s = excluded.hook_rate_3s,
        spend_idr = excluded.spend_idr,
        leads = excluded.leads,
        cpl_idr = excluded.cpl_idr,
        roas = excluded.roas,
        relative_score = excluded.relative_score,
        tier = excluded.tier,
        synced_at = excluded.synced_at`,
    )
      .bind(
        s.resolvedCreativeId,
        s.channel,
        clientSlug,
        metricDate,
        s.views ?? null,
        s.reach ?? null,
        s.saves ?? null,
        s.shares ?? null,
        s.comments ?? null,
        s.engagementRate ?? null,
        s.ctr ?? null,
        s.hookRate3s ?? null,
        s.spendIdr ?? null,
        s.leads ?? null,
        s.cplIdr ?? null,
        s.roas ?? null,
        s.relativeScore,
        s.tier,
        now,
      )
      .run();
  }

  return {
    ok: true,
    clientSlug,
    synced: scored.length,
    winningCount,
    source,
  };
}

export async function syncClientPerformance(
  env: CloudEnv,
  clientSlug: string,
  days = 90,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  clientSlug: string;
  synced: number;
  winningCount: number;
  source: "push" | "http-pull" | "skipped";
  error?: string;
}> {
  let pullUrl: string | null = null;
  let pullToken: string | null = null;

  try {
    const integ = await env.REELCRAFT_DB.prepare(
      `SELECT metrics_pull_url, metrics_pull_token FROM workspace_integrations WHERE workspace_slug = ?`,
    )
      .bind(clientSlug)
      .first<{ metrics_pull_url: string | null; metrics_pull_token: string | null }>();
    if (integ?.metrics_pull_url) {
      pullUrl = integ.metrics_pull_url;
      pullToken = integ.metrics_pull_token
        ? await decryptIntegrationSecret(integ.metrics_pull_token, env)
        : null;
    }
  } catch {
    // Migration 0003 optional for legacy test fixtures
  }

  if (!pullUrl && env.METRICS_PULL_BASE_URL) {
    const base = env.METRICS_PULL_BASE_URL.trim().replace(/\/+$/, "");
    pullUrl = `${base}/${encodeURIComponent(clientSlug)}/creative-metrics`;
    pullToken = env.METRICS_PULL_TOKEN?.trim() || null;
  }

  if (!pullUrl) {
    return {
      ok: false,
      clientSlug,
      synced: 0,
      winningCount: 0,
      source: "skipped",
      error: "No metrics pull URL configured (push metrics via POST /api/v1/workspaces/:slug/creative-metrics)",
    };
  }

  const urlCheck = validateSafeOutboundHttpsUrl(pullUrl);
  if (!urlCheck.valid || !urlCheck.url) {
    return {
      ok: false,
      clientSlug,
      synced: 0,
      winningCount: 0,
      source: "http-pull",
      error: `Unsafe metrics pull URL: ${urlCheck.reason}`,
    };
  }
  const urlObj = urlCheck.url;
  if (!urlObj.searchParams.has("days")) {
    urlObj.searchParams.set("days", String(days));
  }

  const headers: Record<string, string> = {};
  if (pullToken) {
    headers.Authorization = `Bearer ${pullToken}`;
  }

  const resp = await fetchImpl(urlObj.toString(), {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    return {
      ok: false,
      clientSlug,
      synced: 0,
      winningCount: 0,
      source: "http-pull",
      error: `Metrics pull failed (${resp.status})`,
    };
  }

  const payload = (await resp.json()) as { items?: ReportingCreativeMetricRow[] };
  return ingestClientPerformanceRows(env, clientSlug, payload.items ?? [], "http-pull");
}

function aggregatePatternBuckets(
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

export async function getClientCreativeInsights(
  env: CloudEnv,
  clientSlug: string,
  days = 90,
) {
  const cutoffDate = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

  const perfRows = await env.REELCRAFT_DB.prepare(
    `SELECT
      ci.creative_id, ci.content_format, ci.pillar, ci.hook_text, ci.hook_pattern,
      ci.hook_visual_type, ci.audio_style, ci.template, ci.opening_asset_id,
      cp.channel, cp.views, cp.reach, cp.saves, cp.shares, cp.engagement_rate,
      cp.ctr, cp.hook_rate_3s, cp.leads, cp.cpl_idr, cp.roas, cp.relative_score, cp.tier, cp.synced_at
     FROM creative_performance cp
     JOIN creative_items ci ON ci.client_slug = cp.client_slug AND ci.creative_id = cp.creative_id
     WHERE cp.client_slug = ?
       AND cp.metric_date >= ?
     ORDER BY cp.relative_score DESC`,
  )
    .bind(clientSlug, cutoffDate)
    .all<{
      creative_id: string;
      content_format: string;
      pillar: string | null;
      hook_text: string | null;
      hook_pattern: string | null;
      hook_visual_type: string | null;
      audio_style: string | null;
      template: string | null;
      opening_asset_id: string | null;
      channel: string;
      views: number | null;
      reach: number | null;
      saves: number | null;
      shares: number | null;
      engagement_rate: number | null;
      ctr: number | null;
      hook_rate_3s: number | null;
      leads: number | null;
      cpl_idr: number | null;
      roas: number | null;
      relative_score: number | null;
      tier: string | null;
      synced_at: string;
    }>();

  const rows = perfRows.results ?? [];

  const byHookPattern = aggregatePatternBuckets(
    rows.map((r) => ({ key: r.hook_pattern, relative_score: r.relative_score, tier: r.tier })),
  );
  const byVisualHook = aggregatePatternBuckets(
    rows.map((r) => ({ key: r.hook_visual_type, relative_score: r.relative_score, tier: r.tier })),
  );
  const byAudioStyle = aggregatePatternBuckets(
    rows.map((r) => ({ key: r.audio_style, relative_score: r.relative_score, tier: r.tier })),
  );
  const byFormat = aggregatePatternBuckets(
    rows.map((r) => ({ key: r.content_format, relative_score: r.relative_score, tier: r.tier })),
  );

  const topAssetsRes = await env.REELCRAFT_DB.prepare(
    `SELECT
      ac.asset_id, ac.file_name, ac.project_cluster, ac.summary, ac.used_count,
      COUNT(cp.creative_id) as perf_samples,
      AVG(cp.relative_score) as avg_score
     FROM asset_usage au
     JOIN asset_catalog ac ON ac.asset_id = au.asset_id
     JOIN creative_performance cp ON cp.creative_id = COALESCE(au.job_id, au.content_task_id) AND cp.client_slug = au.client_slug
     WHERE au.client_slug = ? AND cp.relative_score IS NOT NULL AND cp.metric_date >= ?
     GROUP BY ac.asset_id
     ORDER BY avg_score DESC
     LIMIT 8`,
  )
    .bind(clientSlug, cutoffDate)
    .all<{
      asset_id: string;
      file_name: string;
      project_cluster: string;
      summary: string | null;
      used_count: number;
      perf_samples: number;
      avg_score: number | null;
    }>();

  // Ready-to-deploy unused ads-approved assets for Ad Fatigue recommendations
  const nowDate = new Date().toISOString().slice(0, 10);
  const freshAdsRes = await env.REELCRAFT_DB.prepare(
    `SELECT asset_id, drive_file_id, file_name, media_kind, project_cluster, summary, proxy_r2_key, contact_sheet_r2_key, used_count
     FROM asset_catalog
     WHERE client_slug = ?
       AND index_status = 'indexed'
       AND curation_status IN ('active', 'favorite')
       AND approved_for_ads = 1
       AND (embargo_until IS NULL OR embargo_until <= ?)
     ORDER BY used_count ASC, updated_at DESC
     LIMIT 5`,
  )
    .bind(clientSlug, nowDate)
    .all<{
      asset_id: string;
      drive_file_id: string;
      file_name: string;
      media_kind: string;
      project_cluster: string;
      summary: string | null;
      proxy_r2_key: string | null;
      contact_sheet_r2_key: string | null;
      used_count: number;
    }>();

  const totalSamples = rows.length;
  const winningItems = rows.filter((r) => r.tier === "winning").slice(0, 5);
  const topHook = byHookPattern[0];
  const topFormat = byFormat[0];

  const recommendations: string[] = [];
  if (topHook) {
    const label =
      topHook.confidence === "winning_pattern"
        ? `Pola hook "${topHook.key}" terbukti unggul (${topHook.avgRelativeScore}x median dari ${topHook.sampleSize} konten).`
        : `Observasi awal (n=${topHook.sampleSize}): pola hook "${topHook.key}" mencatat skor ${topHook.avgRelativeScore}x median.`;
    recommendations.push(label);
  }
  if (topFormat) {
    recommendations.push(
      `Format ${topFormat.key} memimpin performa (${topFormat.avgRelativeScore}x median, n=${topFormat.sampleSize}).`,
    );
  }
  const freshAds = freshAdsRes.results ?? [];
  if (freshAds.length > 0) {
    recommendations.push(
      `Tersedia ${freshAds.length} aset berstatus Approved Ads siap pakai untuk rotasi kreatif iklan.`,
    );
  }

  return {
    clientSlug,
    windowDays: days,
    totalEvaluatedItems: totalSamples,
    sampleGuardrailThreshold: 5,
    byHookPattern,
    byVisualHook,
    byAudioStyle,
    byFormat,
    winningItems: winningItems.map((w) => ({
      creativeId: w.creative_id,
      channel: w.channel,
      contentFormat: w.content_format,
      hookText: w.hook_text,
      hookPattern: w.hook_pattern,
      relativeScore: w.relative_score,
      views: w.views,
      saves: w.saves,
      ctr: w.ctr,
      cplIdr: w.cpl_idr,
    })),
    topAssets: (topAssetsRes.results ?? []).map((a) => ({
      assetId: a.asset_id,
      fileName: a.file_name,
      projectCluster: a.project_cluster,
      summary: a.summary,
      usedCount: a.used_count,
      sampleSize: a.perf_samples,
      avgRelativeScore: a.avg_score === null ? null : Number(a.avg_score.toFixed(2)),
    })),
    freshAdsAssets: freshAds.map((a) => ({
      assetId: a.asset_id,
      fileId: a.drive_file_id,
      fileName: a.file_name,
      mediaKind: a.media_kind,
      projectCluster: a.project_cluster,
      summary: a.summary,
      usedCount: a.used_count,
      proxyUrl: a.proxy_r2_key ? `/media/${encodeURIComponent(a.proxy_r2_key)}` : null,
    })),
    recommendations,
  };
}

/**
 * Anonymized Cross-Client Agency Playbook.
 * STRICTLY super-admin only: zero client slugs, zero filenames, zero brand names, zero copy text.
 */
export async function getAgencyPlaybook(env: CloudEnv, days = 90) {
  const cutoffDate = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const rowsRes = await env.REELCRAFT_DB.prepare(
    `SELECT
      ci.client_slug, ci.content_format, ci.hook_pattern, ci.hook_visual_type, ci.audio_style,
      cp.channel, cp.relative_score, cp.tier
     FROM creative_performance cp
     JOIN creative_items ci ON ci.client_slug = cp.client_slug AND ci.creative_id = cp.creative_id
     WHERE cp.relative_score IS NOT NULL
       AND cp.metric_date >= ?`,
  )
    .bind(cutoffDate)
    .all<{
      client_slug: string;
      content_format: string;
      hook_pattern: string | null;
      hook_visual_type: string | null;
      audio_style: string | null;
      channel: string;
      relative_score: number;
      tier: string;
    }>();

  const rows = rowsRes.results ?? [];
  const distinctClients = new Set(rows.map((r) => r.client_slug)).size;

  const groupAnon = (
    extractor: (r: (typeof rows)[number]) => string | null,
  ) => {
    const map = new Map<
      string,
      { clients: Set<string>; scores: number[]; wins: number }
    >();
    for (const r of rows) {
      const k = extractor(r);
      if (!k) continue;
      const b = map.get(k) ?? { clients: new Set(), scores: [], wins: 0 };
      b.clients.add(r.client_slug);
      b.scores.push(r.relative_score);
      if (r.tier === "winning") b.wins += 1;
      map.set(k, b);
    }
    return [...map.entries()]
      .map(([pattern, b]) => {
        const avg = b.scores.reduce((a, v) => a + v, 0) / b.scores.length;
        const winRatePct = Math.round((b.wins / b.scores.length) * 100);
        return {
          pattern,
          sampleSize: b.scores.length,
          clientCount: b.clients.size,
          winRatePct,
          avgRelativeScore: Number(avg.toFixed(2)),
          confidence:
            b.scores.length >= 5
              ? avg >= 1.2
                ? "winning_pattern"
                : avg <= 0.8
                  ? "underperforming"
                  : "baseline"
              : "early_observation",
        };
      })
      .sort((a, b) => b.avgRelativeScore - a.avgRelativeScore);
  };

  return {
    scope: "agency_anonymized",
    windowDays: days,
    totalSamples: rows.length,
    contributingClients: distinctClients,
    byHookPattern: groupAnon((r) => r.hook_pattern),
    byVisualHook: groupAnon((r) => r.hook_visual_type),
    byAudioStyle: groupAnon((r) => r.audio_style),
    byContentFormat: groupAnon((r) => `${r.channel}:${r.content_format}`),
  };
}
