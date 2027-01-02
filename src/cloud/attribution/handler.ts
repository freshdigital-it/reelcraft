import { CreativeDnaSchema, type CreativeDna, type VideoSpec } from "../../types.js";
import { normalizeScenes } from "../../validator-core.js";
import type { CloudEnv } from "../env.js";
import { runAtomicBatch } from "../routes/gate-artifact-helpers.js";
import { classifyHookPattern, extractCreativeDnaFromSpec } from "./rules.js";

export async function executeD1Batch(
  db: D1Database,
  stmts: D1PreparedStatement[],
): Promise<void> {
  if (stmts.length === 0) return;
  await runAtomicBatch(db, stmts);
}

async function refreshAssetUsageCounters(env: CloudEnv, assetIds: string[]): Promise<void> {
  const uniqueIds = [...new Set(assetIds.filter((id) => id.startsWith("gdrive:")))];
  if (uniqueIds.length === 0) return;

  const idsJson = JSON.stringify(uniqueIds);
  const [usageRes, segRes] = await Promise.all([
    env.REELCRAFT_DB.prepare(
      `SELECT asset_id, segment_id, clip_start_sec, clip_end_sec, used_at
       FROM asset_usage
       WHERE asset_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(idsJson)
      .all<{
        asset_id: string;
        segment_id: string | null;
        clip_start_sec: number | null;
        clip_end_sec: number | null;
        used_at: string | null;
      }>(),
    env.REELCRAFT_DB.prepare(
      `SELECT segment_id, asset_id, start_sec, end_sec
       FROM asset_segments
       WHERE asset_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(idsJson)
      .all<{ segment_id: string; asset_id: string; start_sec: number; end_sec: number }>(),
  ]);

  const usagesByAsset = new Map<
    string,
    Array<{
      segment_id: string | null;
      clip_start_sec: number | null;
      clip_end_sec: number | null;
      used_at: string | null;
    }>
  >();
  for (const row of usageRes.results ?? []) {
    const list = usagesByAsset.get(row.asset_id) ?? [];
    list.push(row);
    usagesByAsset.set(row.asset_id, list);
  }

  const maxUsedAt = (rows: Array<{ used_at: string | null }>): string | null => {
    let latest: string | null = null;
    for (const r of rows) {
      if (r.used_at && (!latest || r.used_at > latest)) {
        latest = r.used_at;
      }
    }
    return latest;
  };

  const updateCatalogStmts = uniqueIds.map((assetId) => {
    const usages = usagesByAsset.get(assetId) ?? [];
    return env.REELCRAFT_DB.prepare(
      `UPDATE asset_catalog SET used_count = ?, last_used_at = ? WHERE asset_id = ?`,
    ).bind(usages.length, maxUsedAt(usages), assetId);
  });

  const updateSegmentStmts = (segRes.results ?? []).map((seg) => {
    const matching = (usagesByAsset.get(seg.asset_id) ?? []).filter(
      (u) =>
        u.segment_id === seg.segment_id ||
        (u.clip_start_sec !== null &&
          u.clip_end_sec !== null &&
          u.clip_start_sec < seg.end_sec &&
          u.clip_end_sec > seg.start_sec),
    );
    return env.REELCRAFT_DB.prepare(
      `UPDATE asset_segments SET used_count = ?, last_used_at = ? WHERE segment_id = ?`,
    ).bind(matching.length, maxUsedAt(matching), seg.segment_id);
  });

  await executeD1Batch(env.REELCRAFT_DB, [...updateCatalogStmts, ...updateSegmentStmts]);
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
  const candidateAssetIds = new Set<string>();
  for (const sc of scenes) {
    if (sc.mediaSrc?.startsWith("gdrive:")) candidateAssetIds.add(sc.mediaSrc);
    if (sc.secondarySrc?.startsWith("gdrive:")) candidateAssetIds.add(sc.secondarySrc);
  }
  if (spec.outro.bgImage?.startsWith("gdrive:")) {
    candidateAssetIds.add(spec.outro.bgImage);
  }

  const existingCatalogIds = new Set<string>();
  if (candidateAssetIds.size > 0) {
    const existingRows = await env.REELCRAFT_DB.prepare(
      `SELECT asset_id FROM asset_catalog WHERE asset_id IN (SELECT value FROM json_each(?))`,
    )
      .bind(JSON.stringify([...candidateAssetIds]))
      .all<{ asset_id: string }>();
    for (const r of existingRows.results ?? []) {
      existingCatalogIds.add(r.asset_id);
    }
  }

  const pendingUsages: Array<{
    usageId: string;
    assetId: string;
    contentFormat: string;
    clipStart: number | null;
    clipEnd: number | null;
  }> = [];
  let seq = 0;
  for (const sc of scenes) {
    const clipStart = sc.clipStartSec ?? 0;
    const clipEnd = clipStart + (sc.durationSec || 0);
    for (const src of [sc.mediaSrc, sc.secondarySrc]) {
      if (!src || !src.startsWith("gdrive:") || !existingCatalogIds.has(src)) continue;
      seq += 1;
      affectedAssetIds.add(src);
      pendingUsages.push({
        usageId: `use_${spec.jobId}_${seq}`,
        assetId: src,
        contentFormat: dna.contentFormat,
        clipStart,
        clipEnd,
      });
    }
  }

  if (spec.outro.bgImage?.startsWith("gdrive:") && existingCatalogIds.has(spec.outro.bgImage)) {
    seq += 1;
    affectedAssetIds.add(spec.outro.bgImage);
    pendingUsages.push({
      usageId: `use_${spec.jobId}_${seq}`,
      assetId: spec.outro.bgImage,
      contentFormat: "outro",
      clipStart: null,
      clipEnd: null,
    });
  }

  const insertUsageStmts = pendingUsages.map((u) =>
    env.REELCRAFT_DB.prepare(
      `INSERT INTO asset_usage (
        usage_id, asset_id, client_slug, job_id, content_task_id,
        content_format, clip_start_sec, clip_end_sec, used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      u.usageId,
      u.assetId,
      spec.client,
      spec.jobId,
      spec.contentTaskId ?? null,
      u.contentFormat,
      u.clipStart,
      u.clipEnd,
      now,
    ),
  );
  await executeD1Batch(env.REELCRAFT_DB, insertUsageStmts);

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

    const gdriveAssetIds = parsed.assetIds.filter((id) => id.startsWith("gdrive:"));
    const existingCatalogIds = new Set<string>();
    if (gdriveAssetIds.length > 0) {
      const existingRows = await env.REELCRAFT_DB.prepare(
        `SELECT asset_id FROM asset_catalog WHERE asset_id IN (SELECT value FROM json_each(?))`,
      )
        .bind(JSON.stringify([...new Set(gdriveAssetIds)]))
        .all<{ asset_id: string }>();
      for (const r of existingRows.results ?? []) {
        existingCatalogIds.add(r.asset_id);
      }
    }

    const validAssetIds = gdriveAssetIds.filter((id) => existingCatalogIds.has(id));
    for (const assetId of validAssetIds) {
      affected.add(assetId);
    }

    const insertExtStmts = validAssetIds.map((assetId, idx) =>
      env.REELCRAFT_DB.prepare(
        `INSERT INTO asset_usage (
          usage_id, asset_id, client_slug, job_id, content_task_id,
          content_format, clip_start_sec, clip_end_sec, used_at
        ) VALUES (?, ?, ?, NULL, ?, ?, NULL, NULL, ?)`,
      ).bind(`use_ext_${parsed.creativeId}_${idx + 1}`, assetId, parsed.client, taskKey, parsed.contentFormat, now),
    );
    await executeD1Batch(env.REELCRAFT_DB, insertExtStmts);
    if (affected.size > 0) {
      await refreshAssetUsageCounters(env, [...affected]);
    }
  }

  return { ...parsed, hookPattern };
}
