import type { CloudEnv } from "../env.js";
import { decryptIntegrationSecret } from "../standalone-auth.js";
import { validateSafeOutboundHttpsUrl } from "../url-guard.js";
import { executeD1Batch } from "./handler.js";
import type { HookPattern, ReportingCreativeMetricRow } from "./models.js";
import { classifyHookPattern, computeClientPerformanceTiers } from "./rules.js";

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

  const newCreatives: Array<{
    resolvedId: string;
    contentTaskId: string | null;
    contentFormat: string;
    hookText: string | null;
    hookPattern: HookPattern;
    publishedAt: string;
  }> = [];

  for (const row of incoming) {
    let resolvedId =
      (row.creativeId && byId.has(row.creativeId) ? row.creativeId : undefined) ||
      (row.contentTaskId ? byTaskId.get(row.contentTaskId) : undefined) ||
      row.creativeId ||
      (row.contentTaskId ? `task_${row.contentTaskId}` : undefined);
    if (!resolvedId) continue;

    if (!byId.has(resolvedId)) {
      const hookText = row.caption ? row.caption.split(/\n/)[0]?.slice(0, 160) : null;
      newCreatives.push({
        resolvedId,
        contentTaskId: row.contentTaskId ?? null,
        contentFormat: row.contentFormat || (row.channel === "meta_ads" ? "meta_ad" : "reels"),
        hookText,
        hookPattern: classifyHookPattern(hookText),
        publishedAt: row.publishedAt ?? now,
      });
      byId.add(resolvedId);
    }

    resolvedRows.push({ ...row, resolvedCreativeId: resolvedId });
  }

  const newCreativeStmts = newCreatives.map((c) =>
    env.REELCRAFT_DB.prepare(
      `INSERT OR IGNORE INTO creative_items (
        creative_id, client_slug, content_task_id, content_format,
        hook_text, hook_pattern, published_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      c.resolvedId,
      clientSlug,
      c.contentTaskId,
      c.contentFormat,
      c.hookText,
      c.hookPattern,
      c.publishedAt,
      now,
    ),
  );
  await executeD1Batch(env.REELCRAFT_DB, newCreativeStmts);

  const scored = computeClientPerformanceTiers(resolvedRows);
  const winningCount = scored.filter((s) => s.tier === "winning").length;

  const perfStmts = scored.map((s) => {
    const metricDate =
      (s.metricDate && /^\d{4}-\d{2}-\d{2}/.test(s.metricDate) ? s.metricDate.slice(0, 10) : null) ||
      (s.publishedAt && /^\d{4}-\d{2}-\d{2}/.test(s.publishedAt) ? s.publishedAt.slice(0, 10) : null) ||
      now.slice(0, 10);
    return env.REELCRAFT_DB.prepare(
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
    ).bind(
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
    );
  });
  await executeD1Batch(env.REELCRAFT_DB, perfStmts);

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
