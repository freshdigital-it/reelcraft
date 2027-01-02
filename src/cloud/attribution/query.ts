import type { CloudEnv } from "../env.js";
import { aggregatePatternBuckets } from "./rules.js";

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
