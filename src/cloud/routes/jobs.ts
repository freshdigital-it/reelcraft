import { RunPodServerlessAdapter, type RenderDispatchRequest } from "../../adapters/render-worker.js";
import { classifyRenderWorkload, resolveRenderDispatch } from "../../routing.js";
import { parseAlignmentToChunks } from "../../subtitle-core.js";
import {
  AutoDraftRequestSchema,
  BrandKitSchema,
  RenderTargetSchema,
  VideoSpecSchema,
  type BrandKit,
  type RenderTarget,
  type VideoSpec,
} from "../../types.js";
import { normalizeScenes, validateVideoSpecObject } from "../../validator-core.js";
import { recordJobUsageAndCreativeDna } from "../attribution.js";
import {
  canAccessTenant,
  getAccessibleWorkspaceSlugs,
  hasApiKeyReadScope,
  hasCapability,
  isInternalSuperAdmin,
  mintRunCallbackToken,
  type AuthContext,
} from "../auth.js";
import type { CloudEnv } from "../env.js";
import { generateAutoDraftStoryboard } from "../planning-tools.js";
import { validateSafeOutboundHttpsUrl } from "../url-guard.js";
import { decryptIntegrationSecret } from "../standalone-auth.js";
import { deliverMp4AndNotifyWebhook, type UploadTicketSpec } from "../webhooks.js";
import {
  ensureDriveAssetCached,
  forbiddenResponse,
  getRunnerAvailability,
  jsonResponse,
  logEvent,
  safeJsonParse,
  verifyTenantDriveOwnership,
  type BrandRow,
  type JobRow,
} from "./shared.js";

function collectSpecRemoteRefs(spec: VideoSpec, brand: BrandKit): string[] {
  const refs = new Set<string>();
  const add = (v?: string) => {
    if (v && (v.startsWith("gdrive:") || v.startsWith("r2:"))) {
      refs.add(v);
    }
  };
  for (const sc of normalizeScenes(spec)) {
    add(sc.mediaSrc);
    add(sc.secondarySrc);
    add(sc.blender?.sceneSrc);
    add(sc.blender?.scriptSrc);
  }
  for (const ov of spec.overlays) add(ov.mediaSrc);
  add(spec.outro.bgImage);
  add(spec.vo.audioSrc);
  add(spec.audio?.bgm?.src);
  for (const sfx of spec.audio?.sfx ?? []) add(sfx.src);
  add(brand.logoSrc);
  return [...refs];
}

async function isR2KeyOwnedByWorkspace(
  env: CloudEnv,
  workspaceSlug: string,
  r2Key: string,
): Promise<boolean> {
  if (r2Key.includes("..")) return false;
  if (
    r2Key.startsWith(`proxies/${workspaceSlug}/`) ||
    r2Key.startsWith(`brands/${workspaceSlug}/`) ||
    r2Key.startsWith(`cache/${workspaceSlug}/`)
  ) {
    return true;
  }
  const jobMatch = r2Key.match(/^jobs\/([^/]+)\//);
  if (jobMatch) {
    const jobRow = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobMatch[1])
      .first<{ client_slug: string }>();
    return Boolean(jobRow && jobRow.client_slug === workspaceSlug);
  }
  return false;
}

async function resolveAssetUrlsForRender(
  env: CloudEnv,
  auth: AuthContext,
  origin: string,
  spec: VideoSpec,
  brand: BrandKit,
): Promise<{ ok: true; urlMap: Record<string, string> } | { ok: false; reason: string }> {
  const refs = collectSpecRemoteRefs(spec, brand);
  const urlMap: Record<string, string> = {};
  for (const ref of refs) {
    if (ref.startsWith("gdrive:")) {
      const fileId = ref.slice("gdrive:".length);
      if (!(await verifyTenantDriveOwnership(env, auth, spec.client, fileId))) {
        return { ok: false, reason: `Drive asset ${fileId} does not belong to workspace ${spec.client}` };
      }
      const cached = await ensureDriveAssetCached(env, spec.client, fileId);
      urlMap[ref] = `${origin}/media/${encodeURIComponent(cached.r2_key)}`;
    } else if (ref.startsWith("r2:")) {
      const key = ref.slice("r2:".length);
      const ownedByWorkspace = await isR2KeyOwnedByWorkspace(env, spec.client, key);
      if (!ownedByWorkspace && !isInternalSuperAdmin(auth)) {
        return { ok: false, reason: `R2 asset ${key} does not belong to workspace ${spec.client}` };
      }
      urlMap[ref] = `${origin}/media/${encodeURIComponent(key)}`;
    }
  }
  return { ok: true, urlMap };
}

function formatJobSummary(row: JobRow) {
  return {
    jobId: row.job_id,
    spec: safeJsonParse<VideoSpec | null>(row.spec_json, null),
    qcReport: safeJsonParse<Record<string, unknown> | null>(row.qc_report_json, null),
    approved: Boolean(row.approved),
    hasMp4: Boolean(row.mp4_r2_key),
    hasContactSheet: Boolean(row.contact_sheet_r2_key),
    reportingMediaId: row.reporting_media_id,
    renderState: {
      status: row.render_status,
      provider: row.resolved_provider,
      tier: row.resolved_tier,
      holdReason: row.hold_reason,
      logs: safeJsonParse<string[]>(row.render_logs_json, []),
      error: row.render_error ?? undefined,
      updatedAt: row.updated_at,
    },
  };
}

async function formatJobDetail(env: CloudEnv, row: JobRow) {
  const spec = VideoSpecSchema.parse(JSON.parse(row.spec_json));
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
    .bind(spec.client)
    .first<BrandRow>();
  if (!brandRow) {
    throw new Error(`Brand Kit not found in D1: ${spec.client}`);
  }
  const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
  const scenes = normalizeScenes(spec);

  const cacheRows = await env.REELCRAFT_DB.prepare(
    `SELECT cache_key, r2_key FROM asset_cache WHERE client_slug = ?`,
  )
    .bind(spec.client)
    .all<{ cache_key: string; r2_key: string }>();
  const cacheMap = new Map((cacheRows.results ?? []).map((r) => [r.cache_key, r.r2_key]));

  const toBrowserUrl = (src: string | undefined): string | undefined => {
    if (!src) return undefined;
    if (src.startsWith("http://") || src.startsWith("https://")) return src;
    if (src.startsWith("r2:")) return `/media/${encodeURIComponent(src.slice(3))}`;
    if (src.startsWith("gdrive:")) {
      const r2Key = cacheMap.get(src);
      return r2Key
        ? `/media/${encodeURIComponent(r2Key)}`
        : `/api/assets/stream?client=${encodeURIComponent(spec.client)}&fileId=${encodeURIComponent(src.slice(7))}`;
    }
    return src;
  };

  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};
  for (const sc of scenes) {
    sceneMediaMap[sc.id] = {
      primary: toBrowserUrl(sc.mediaSrc),
      secondary: toBrowserUrl(sc.secondarySrc),
    };
  }
  const overlayMediaMap: Record<string, string> = {};
  for (const ov of spec.overlays) {
    const u = toBrowserUrl(ov.mediaSrc);
    if (u) overlayMediaMap[ov.id] = u;
  }

  let chunks: ReturnType<typeof parseAlignmentToChunks> = [];
  if (row.vo_alignment_r2_key) {
    const alignObj = await env.REELCRAFT_BUCKET.get(row.vo_alignment_r2_key);
    if (alignObj) {
      const parsedAlign = safeJsonParse<unknown>(await alignObj.text(), null);
      chunks = parseAlignmentToChunks(
        parsedAlign,
        spec.subtitle?.maxWordsPerChunk ?? 5,
        spec.vo.pronunciationFixes ?? {},
      );
    }
  }

  const workload = classifyRenderWorkload(spec);
  const runners = await getRunnerAvailability(env);

  return {
    jobId: row.job_id,
    spec,
    brand,
    scenes,
    chunks,
    sceneMediaMap,
    overlayMediaMap,
    logoSrc: toBrowserUrl(brand.logoSrc) ?? brand.logoSrc,
    outroBgSrc: toBrowserUrl(spec.outro.bgImage) ?? spec.outro.bgImage,
    voAudioSrc: row.vo_r2_key ? `/media/${encodeURIComponent(row.vo_r2_key)}` : undefined,
    qcReport: safeJsonParse<Record<string, unknown> | null>(row.qc_report_json, null),
    approved: Boolean(row.approved),
    reportingMediaId: row.reporting_media_id,
    mp4Url: row.mp4_r2_key ? `/media/${encodeURIComponent(row.mp4_r2_key)}` : null,
    contactSheetUrl: row.contact_sheet_r2_key
      ? `/media/${encodeURIComponent(row.contact_sheet_r2_key)}`
      : null,
    workload,
    runnerAvailability: runners,
    renderState: {
      status: row.render_status,
      provider: row.resolved_provider,
      tier: row.resolved_tier,
      holdReason: row.hold_reason,
      logs: safeJsonParse<string[]>(row.render_logs_json, []),
      error: row.render_error ?? undefined,
      updatedAt: row.updated_at,
    },
  };
}

async function findBlockingGates(env: CloudEnv, jobId: string): Promise<Array<{ gate_key: string; status: string }>> {
  try {
    const res = await env.REELCRAFT_DB.prepare(
      `SELECT gate_key, status FROM job_gates WHERE job_id = ? AND gate_key IN ('vo', 'contact_sheet') AND status != 'approved'`,
    )
      .bind(jobId)
      .all<{ gate_key: string; status: string }>();
    return res.results ?? [];
  } catch {
    // Migration 0004 optional for legacy fixtures
    return [];
  }
}

async function dispatchJobRender(
  env: CloudEnv,
  auth: AuthContext,
  origin: string,
  jobRow: JobRow,
  requestedTarget?: RenderTarget,
): Promise<Response> {
  // Enforce server-side VO & contact-sheet review gates before render dispatch
  const blockingGates = await findBlockingGates(env, jobRow.job_id);
  if (blockingGates.length > 0) {
    return jsonResponse(
      {
        started: false,
        error: "Cannot dispatch render: required VO or contact-sheet gate is not approved",
        blockingGates,
      },
      409,
    );
  }

  // Prevent parallel duplicate dispatch: enforce at most 1 active run per job
  const activeRun = await env.REELCRAFT_DB.prepare(
    `SELECT run_id, status FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running') LIMIT 1`,
  )
    .bind(jobRow.job_id)
    .first<{ run_id: string; status: string }>();
  if (activeRun) {
    return jsonResponse(
      {
        started: false,
        error: "A render run is already active for this job",
        activeRunId: activeRun.run_id,
        activeStatus: activeRun.status,
      },
      409,
    );
  }

  const spec = VideoSpecSchema.parse(JSON.parse(jobRow.spec_json));
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
    .bind(spec.client)
    .first<BrandRow>();
  if (!brandRow) {
    return jsonResponse({ error: `Brand Kit not found: ${spec.client}` }, 400);
  }
  const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
  const validation = validateVideoSpecObject(spec, brand);
  if (validation.errors.length > 0) {
    return jsonResponse({ error: "Validation failed", errors: validation.errors }, 400);
  }

  const availability = await getRunnerAvailability(env);
  const decision = resolveRenderDispatch(spec, availability, requestedTarget);
  const now = new Date().toISOString();

  if (decision.action === "hold") {
    const logs = [
      `[${now}] HOLD (waiting_for_runner): ${decision.holdReason}`,
      ...decision.reasons.map((r) => `  - ${r}`),
    ];
    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET
        render_status = 'waiting_for_runner',
        render_target = ?,
        resolved_provider = NULL,
        resolved_tier = ?,
        hold_reason = ?,
        render_logs_json = ?,
        render_error = NULL,
        updated_at = ?
       WHERE job_id = ?`,
    )
      .bind(
        requestedTarget ?? spec.renderTarget ?? "auto",
        decision.tier,
        decision.holdReason,
        JSON.stringify(logs),
        now,
        spec.jobId,
      )
      .run();

    logEvent("render.hold", { jobId: spec.jobId, tier: decision.tier, reasons: decision.reasons });
    return jsonResponse(
      {
        started: false,
        status: "waiting_for_runner",
        jobId: spec.jobId,
        holdReason: decision.holdReason,
        reasons: decision.reasons,
        manualOverrideTarget: decision.manualOverrideTarget,
      },
      202,
    );
  }

  const runId = `run_${crypto.randomUUID()}`;
  const assetResolution = await resolveAssetUrlsForRender(env, auth, origin, spec, brand);
  if (!assetResolution.ok) {
    return forbiddenResponse(assetResolution.reason);
  }
  const assetUrlMap = assetResolution.urlMap;

  // IMPORTANT: Never persist any auth/callback token into D1 render_runs.payload_json!
  const storedPayload: RenderDispatchRequest = {
    runId,
    jobId: spec.jobId,
    spec,
    brandJson: brandRow.brand_json,
    callbackBaseUrl: origin,
    cachedVoUrl: jobRow.vo_r2_key ? `${origin}/media/${encodeURIComponent(jobRow.vo_r2_key)}` : undefined,
    cachedAlignmentUrl: jobRow.vo_alignment_r2_key
      ? `${origin}/media/${encodeURIComponent(jobRow.vo_alignment_r2_key)}`
      : undefined,
    cachedVoTextHash: jobRow.vo_text_hash ?? undefined,
    assetUrlMap,
  };

  const initialLogs = [
    `[${now}] Dispatched run ${runId} to ${decision.provider} (tier=${decision.tier})`,
  ];
  const initialStatus = decision.provider === "local-mac" ? "queued" : "rendering";

  await env.REELCRAFT_DB.prepare(
    `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      runId,
      spec.jobId,
      decision.requiresBlender ? "blender" : "video",
      decision.provider,
      decision.provider === "local-mac" ? "queued" : "running",
      JSON.stringify(storedPayload),
      now,
    )
    .run();

  await env.REELCRAFT_DB.prepare(
    `UPDATE jobs SET
      render_status = ?,
      render_target = ?,
      resolved_provider = ?,
      resolved_tier = ?,
      hold_reason = NULL,
      render_logs_json = ?,
      render_error = NULL,
      active_run_id = ?,
      updated_at = ?
     WHERE job_id = ?`,
  )
    .bind(
      initialStatus,
      requestedTarget ?? spec.renderTarget ?? "auto",
      decision.provider,
      decision.tier,
      JSON.stringify(initialLogs),
      runId,
      now,
      spec.jobId,
    )
    .run();

  if (decision.provider === "runpod") {
    try {
      // Mint short-lived, runId-scoped HMAC callback token (never send master REELCRAFT_API_TOKEN to RunPod!)
      const scopedToken = env.REELCRAFT_API_TOKEN
        ? await mintRunCallbackToken(env.REELCRAFT_API_TOKEN, runId, 3600)
        : undefined;
      const adapter = new RunPodServerlessAdapter({
        apiKey: env.RUNPOD_API_KEY,
        endpointId: env.RUNPOD_ENDPOINT_ID,
      });
      const receipt = await adapter.dispatchVideoRender({
        ...storedPayload,
        callbackToken: scopedToken,
      });
      logEvent("render.dispatched", { jobId: spec.jobId, runId, provider: "runpod" });
      return jsonResponse({ started: true, runId, jobId: spec.jobId, receipt }, 202);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failTime = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `UPDATE render_runs SET status = 'error', error = ?, finished_at = ? WHERE run_id = ?`,
      )
        .bind(msg, failTime, runId)
        .run();
      await env.REELCRAFT_DB.prepare(
        `UPDATE jobs SET render_status = 'error', render_error = ?, render_logs_json = ?, updated_at = ? WHERE job_id = ?`,
      )
        .bind(msg, JSON.stringify([...initialLogs, `[${failTime}] Error: ${msg}`]), failTime, spec.jobId)
        .run();
      return jsonResponse({ started: false, error: msg, runId, jobId: spec.jobId }, 502);
    }
  }

  if (decision.provider === "local-mac") {
    logEvent("render.queued_local_mac", { jobId: spec.jobId, runId });
    return jsonResponse(
      {
        started: true,
        status: "queued",
        provider: "local-mac",
        runId,
        jobId: spec.jobId,
      },
      202,
    );
  }

  // decision.provider === "cloudflare" -> enqueue onto Durable Object alarm (avoids 30s Worker waitUntil limit!)
  const rStub = env.REMOTION_RENDERER.get(env.REMOTION_RENDERER.idFromName(runId));
  await rStub.enqueueRenderWorkflow({
    runId,
    jobId: spec.jobId,
    origin,
    specJson: JSON.stringify(spec),
    brandJson: brandRow.brand_json,
    assetUrlMap,
    cachedVoUrl: storedPayload.cachedVoUrl,
    cachedAlignmentUrl: storedPayload.cachedAlignmentUrl,
    cachedVoTextHash: storedPayload.cachedVoTextHash,
    initialLogs,
  });

  logEvent("render.dispatched", { jobId: spec.jobId, runId, provider: "cloudflare" });
  return jsonResponse(
    {
      started: true,
      status: "rendering",
      provider: "cloudflare",
      tier: decision.tier,
      runId,
      jobId: spec.jobId,
    },
    202,
  );
}

/**
 * Render Jobs, Auto-Draft, Spec persistence, Render dispatch, GPU override, Batch render, and Approve routes.
 */
export async function handleJobRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
  // --- Generic Contract v1: Trigger External Render Job with Optional Callback & Upload Ticket ---
  if (request.method === "POST" && pathname === "/api/render-jobs") {
    const body = (await request.json().catch(() => ({}))) as {
      jobId?: string;
      workspaceSlug?: string;
      externalTaskId?: string | null;
      spec?: Record<string, unknown>;
      callbackUrl?: string | null;
      uploadTicket?: UploadTicketSpec | null;
      target?: RenderTarget;
      autoDispatch?: boolean;
    };
    const workspaceSlug = (body.workspaceSlug || (body.spec?.client as string | undefined) || "").trim();
    if (!workspaceSlug || !/^[a-z0-9-]+$/.test(workspaceSlug)) {
      return jsonResponse({ error: "Valid workspaceSlug is required" }, 400);
    }
    if (!canAccessTenant(auth, workspaceSlug) || !hasCapability(auth, "canUseReelcraftStudio", workspaceSlug)) {
      return forbiddenResponse("Missing workspace access or studio capability");
    }
    if (body.callbackUrl) {
      const cbCheck = validateSafeOutboundHttpsUrl(body.callbackUrl);
      if (!cbCheck.valid) return jsonResponse({ error: `Invalid callbackUrl: ${cbCheck.reason}` }, 400);
    }
    if (body.uploadTicket?.uploadUrl) {
      const utCheck = validateSafeOutboundHttpsUrl(body.uploadTicket.uploadUrl);
      if (!utCheck.valid) return jsonResponse({ error: `Invalid uploadTicket.uploadUrl: ${utCheck.reason}` }, 400);
    }
    const jobId = (body.jobId || `job_${crypto.randomUUID().slice(0, 12)}`).trim();
    const existingJob = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug, spec_json, render_status FROM jobs WHERE job_id = ?`,
    )
      .bind(jobId)
      .first<{ client_slug: string; spec_json: string; render_status: string | null }>();
    if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
      return forbiddenResponse("Cannot overwrite job owned by another workspace");
    }
    if (existingJob && existingJob.client_slug !== workspaceSlug) {
      return forbiddenResponse("Cannot overwrite job owned by another workspace");
    }
    const now = new Date().toISOString();
    const defaultBrand = BrandKitSchema.parse({
      slug: workspaceSlug,
      name: workspaceSlug,
      logoSrc: "/assets/brand-logo.svg",
    });
    await env.REELCRAFT_DB.prepare(
      `INSERT OR IGNORE INTO brand_kits (slug, name, brand_json, updated_at) VALUES (?, ?, ?, ?)`,
    )
      .bind(workspaceSlug, defaultBrand.name, JSON.stringify(defaultBrand), now)
      .run();

    if (body.autoDispatch === false && existingJob?.spec_json) {
      let existingSpec: ReturnType<typeof VideoSpecSchema.parse> | null = null;
      try {
        existingSpec = VideoSpecSchema.parse(JSON.parse(existingJob.spec_json));
      } catch {
        existingSpec = null;
      }
      if (existingSpec) {
        const workload = classifyRenderWorkload(existingSpec);
        await env.REELCRAFT_DB.prepare(
          `UPDATE jobs SET
             content_task_id = COALESCE(?, content_task_id),
             webhook_url = COALESCE(?, webhook_url),
             upload_ticket_json = COALESCE(?, upload_ticket_json),
             updated_at = ?
           WHERE job_id = ?`,
        )
          .bind(
            body.externalTaskId ?? existingSpec.contentTaskId ?? null,
            body.callbackUrl ?? null,
            body.uploadTicket ? JSON.stringify(body.uploadTicket) : null,
            now,
            jobId,
          )
          .run();
        return jsonResponse(
          {
            ok: true,
            jobId,
            workspaceSlug,
            status: existingJob.render_status ?? "idle",
            workload,
            preservedExistingSpec: true,
          },
          200,
        );
      }
    }
    const spec = VideoSpecSchema.parse({
      ...(body.spec ?? {}),
      jobId,
      client: workspaceSlug,
      contentTaskId: body.externalTaskId ?? body.spec?.contentTaskId,
    });
    const workload = classifyRenderWorkload(spec);
    await env.REELCRAFT_DB.prepare(
      `INSERT INTO jobs (
        job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier,
        webhook_url, upload_ticket_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        client_slug = excluded.client_slug,
        content_task_id = excluded.content_task_id,
        spec_json = excluded.spec_json,
        render_target = excluded.render_target,
        resolved_tier = excluded.resolved_tier,
        webhook_url = excluded.webhook_url,
        upload_ticket_json = excluded.upload_ticket_json,
        updated_at = excluded.updated_at`,
    )
      .bind(
        jobId,
        workspaceSlug,
        spec.contentTaskId ?? null,
        JSON.stringify(spec),
        body.target ?? spec.renderTarget ?? "auto",
        workload.tier,
        body.callbackUrl ?? null,
        body.uploadTicket ? JSON.stringify(body.uploadTicket) : null,
        now,
      )
      .run();

    await recordJobUsageAndCreativeDna(env, spec);

    if (body.autoDispatch === false) {
      return jsonResponse({ ok: true, jobId, workspaceSlug, status: "idle", workload }, 201);
    }
    const savedRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!savedRow) return jsonResponse({ error: "Failed to persist render job" }, 500);
    const requestedTarget = body.target ? RenderTargetSchema.parse(body.target) : undefined;
    if (requestedTarget === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", workspaceSlug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, savedRow, requestedTarget);
  }

  // --- Phase 2: Auto-Draft Storyboard from Indexed Catalog + Insights ---
  if (request.method === "POST" && pathname === "/api/jobs/auto-draft") {
    const body = (await request.json()) as Record<string, unknown>;
    const parsedReq = AutoDraftRequestSchema.parse(body);
    if (!canAccessTenant(auth, parsedReq.client) || !hasCapability(auth, "canUseReelcraftStudio", parsedReq.client)) {
      return forbiddenResponse("Missing tenant access or canUseReelcraftStudio capability");
    }
    const draft = await generateAutoDraftStoryboard(env, parsedReq);
    if (body.save === true) {
      const existingJob = await env.REELCRAFT_DB.prepare(
        `SELECT client_slug FROM jobs WHERE job_id = ?`,
      )
        .bind(draft.spec.jobId)
        .first<{ client_slug: string }>();
      if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
        return forbiddenResponse("Cannot overwrite job owned by another tenant");
      }
      const workload = classifyRenderWorkload(draft.spec);
      const now = new Date().toISOString();
      await env.REELCRAFT_DB.prepare(
        `INSERT INTO jobs (job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET
           spec_json = excluded.spec_json,
           resolved_tier = excluded.resolved_tier,
           updated_at = excluded.updated_at`,
      )
        .bind(
          draft.spec.jobId,
          draft.spec.client,
          draft.spec.contentTaskId ?? null,
          JSON.stringify(draft.spec),
          draft.spec.renderTarget ?? "auto",
          workload.tier,
          now,
        )
        .run();
      await recordJobUsageAndCreativeDna(env, draft.spec);
    }
    return jsonResponse({ ...draft, saved: body.save === true });
  }

  // --- Batch Render (must precede /api/jobs/:id) ---
  if (request.method === "POST" && pathname === "/api/jobs/batch-render") {
    const body = (await request.json()) as { jobIds: string[]; target?: RenderTarget };
    const results: Array<{ jobId: string; status: number; result: unknown }> = [];
    for (const jobId of body.jobIds ?? []) {
      const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
        .bind(jobId)
        .first<JobRow>();
      if (!row) {
        results.push({ jobId, status: 404, result: { error: "Not found" } });
        continue;
      }
      if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canUseReelcraftStudio", row.client_slug)) {
        results.push({ jobId, status: 403, result: { error: "Forbidden" } });
        continue;
      }
      if (body.target === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
        results.push({ jobId, status: 403, result: { error: "Cloud GPU override requires canOverrideCloudGpu capability" } });
        continue;
      }
      const res = await dispatchJobRender(env, auth, origin, row, body.target);
      results.push({ jobId, status: res.status, result: await res.json() });
    }
    return jsonResponse({ ok: true, count: results.length, results }, 202);
  }

  // --- Jobs List & Detail ---
  if (request.method === "GET" && pathname === "/api/jobs") {
    if (!hasApiKeyReadScope(auth, "studio")) {
      return forbiddenResponse("Studio read scope required");
    }
    const clientParam = url.searchParams.get("client")?.trim();
    if (clientParam && !canAccessTenant(auth, clientParam)) {
      return forbiddenResponse("Tenant access denied");
    }
    const allowedSlugs = getAccessibleWorkspaceSlugs(auth);
    let rows: JobRow[] = [];
    if (clientParam) {
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE client_slug = ? ORDER BY updated_at DESC LIMIT 200`,
      )
        .bind(clientParam)
        .all<JobRow>();
      rows = res.results ?? [];
    } else if (allowedSlugs === null) {
      const res = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs ORDER BY updated_at DESC LIMIT 200`).all<JobRow>();
      rows = res.results ?? [];
    } else if (allowedSlugs.length > 0) {
      const placeholders = allowedSlugs.map(() => "?").join(", ");
      const res = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE client_slug IN (${placeholders}) ORDER BY updated_at DESC LIMIT 200`,
      )
        .bind(...allowedSlugs)
        .all<JobRow>();
      rows = res.results ?? [];
    }
    return jsonResponse({ jobs: rows.map(formatJobSummary) });
  }

  const jobDetailMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)$/);
  if (request.method === "GET" && jobDetailMatch) {
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobDetailMatch[1])
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobDetailMatch[1]}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasApiKeyReadScope(auth, "studio", row.client_slug)) {
      return forbiddenResponse("Tenant access or studio scope denied");
    }
    return jsonResponse(await formatJobDetail(env, row));
  }

  // --- Upsert & Validate Spec ---
  const specPutMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/spec$/);
  if (request.method === "PUT" && specPutMatch) {
    const jobId = specPutMatch[1];
    const body = (await request.json()) as Record<string, unknown>;
    const spec = VideoSpecSchema.parse({ ...body, jobId });
    if (!canAccessTenant(auth, spec.client) || !hasCapability(auth, "canUseReelcraftStudio", spec.client)) {
      return forbiddenResponse("Missing tenant access or canUseReelcraftStudio capability");
    }
    const existingJob = await env.REELCRAFT_DB.prepare(
      `SELECT client_slug FROM jobs WHERE job_id = ?`,
    )
      .bind(jobId)
      .first<{ client_slug: string }>();
    if (existingJob && !canAccessTenant(auth, existingJob.client_slug)) {
      return forbiddenResponse("Cannot overwrite job owned by another tenant");
    }
    const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
      .bind(spec.client)
      .first<BrandRow>();
    if (!brandRow) {
      return jsonResponse({ ok: false, errors: [`Brand Kit not found: ${spec.client}`] }, 400);
    }
    const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));
    const { errors } = validateVideoSpecObject(spec, brand);
    const workload = classifyRenderWorkload(spec);
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO jobs (job_id, client_slug, content_task_id, spec_json, render_target, resolved_tier, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET
         client_slug = excluded.client_slug,
         content_task_id = excluded.content_task_id,
         spec_json = excluded.spec_json,
         render_target = excluded.render_target,
         resolved_tier = excluded.resolved_tier,
         updated_at = excluded.updated_at`,
    )
      .bind(
        jobId,
        spec.client,
        spec.contentTaskId ?? null,
        JSON.stringify(spec),
        spec.renderTarget ?? "auto",
        workload.tier,
        now,
      )
      .run();

    await recordJobUsageAndCreativeDna(env, spec);

    return jsonResponse({ ok: errors.length === 0, errors, spec, workload });
  }

  // --- Trigger Single Render ---
  const renderMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/render$/);
  if (request.method === "POST" && renderMatch) {
    const jobId = renderMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canUseReelcraftStudio", row.client_slug)) {
      return forbiddenResponse("Tenant access or studio capability denied");
    }
    const body = safeJsonParse<{ target?: RenderTarget }>(await request.text(), {});
    const target = body.target ? RenderTargetSchema.parse(body.target) : undefined;
    if (target === "cloud-gpu" && !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, row, target);
  }

  // --- Manual Override to RunPod Cloud GPU ---
  const overrideGpuMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/override-gpu$/);
  if (request.method === "POST" && overrideGpuMatch) {
    const jobId = overrideGpuMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canOverrideCloudGpu", row.client_slug)) {
      return forbiddenResponse("Cloud GPU override requires canOverrideCloudGpu capability");
    }
    return dispatchJobRender(env, auth, origin, row, "cloud-gpu");
  }

  // --- Approve + Optional Webhook/Upload-Ticket Delivery ---
  const approveMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]+)\/approve$/);
  if (request.method === "POST" && approveMatch) {
    const jobId = approveMatch[1];
    const row = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
      .bind(jobId)
      .first<JobRow>();
    if (!row) return jsonResponse({ error: `Job not found: ${jobId}` }, 404);
    if (!canAccessTenant(auth, row.client_slug) || !hasCapability(auth, "canApproveMedia", row.client_slug)) {
      return forbiddenResponse("Approve & Push requires canApproveMedia capability");
    }

    const qc = safeJsonParse<{ passed?: boolean } | null>(row.qc_report_json, null);
    if (!qc || qc.passed !== true) {
      return jsonResponse(
        { ok: false, error: "Cannot approve job: QC report missing or not passed" },
        400,
      );
    }

    const blockingGates = await findBlockingGates(env, jobId);
    if (blockingGates.length > 0) {
      return jsonResponse(
        {
          ok: false,
          error: "Cannot approve job: required VO or contact-sheet gate is not approved",
          blockingGates,
        },
        409,
      );
    }

    const body = safeJsonParse<{
      note?: string;
      pushToReporting?: boolean;
      deliverWebhook?: boolean;
      uploadTicket?: UploadTicketSpec;
    }>(await request.text(), {});
    if (body.uploadTicket?.uploadUrl) {
      const utCheck = validateSafeOutboundHttpsUrl(body.uploadTicket.uploadUrl);
      if (!utCheck.valid) {
        return jsonResponse({ ok: false, error: `Invalid uploadTicket.uploadUrl: ${utCheck.reason}` }, 400);
      }
    }
    const now = new Date().toISOString();
    let deliveryResult: Awaited<ReturnType<typeof deliverMp4AndNotifyWebhook>> | null = null;
    let externalMediaId = row.reporting_media_id;

    const shouldDeliver =
      (body.deliverWebhook ?? body.pushToReporting ?? true) && Boolean(row.mp4_r2_key);

    if (shouldDeliver && row.mp4_r2_key) {
      let wsWebhookUrl: string | null = null;
      let wsWebhookSecret: string | null = null;
      try {
        const integ = await env.REELCRAFT_DB.prepare(
          `SELECT webhook_url, webhook_secret FROM workspace_integrations WHERE workspace_slug = ?`,
        )
          .bind(row.client_slug)
          .first<{ webhook_url: string | null; webhook_secret: string | null }>();
        wsWebhookUrl = integ?.webhook_url ?? null;
        wsWebhookSecret = integ?.webhook_secret
          ? await decryptIntegrationSecret(integ.webhook_secret, env)
          : null;
      } catch {
        // Optional migration 0003 table
      }

      // Only deliver to stored trusted webhook_url (job-level or workspace-configured), never an ad-hoc request URL
      const callbackUrl = row.webhook_url || wsWebhookUrl;
      const uploadTicket =
        body.uploadTicket || safeJsonParse<UploadTicketSpec | null>(row.upload_ticket_json ?? null, null);
      const webhookSecret = wsWebhookSecret || (callbackUrl ? env.STUDIO_WEBHOOK_SECRET : null) || null;

      if (callbackUrl || uploadTicket) {
        deliveryResult = await deliverMp4AndNotifyWebhook({
          sourceBucket: env.REELCRAFT_BUCKET,
          mp4R2Key: row.mp4_r2_key,
          jobId,
          workspaceSlug: row.client_slug,
          externalTaskId: row.content_task_id,
          fileName: `${jobId}.mp4`,
          durationSec: safeJsonParse<{ durationSec?: number } | null>(row.qc_report_json, null)?.durationSec ?? null,
          notes: body.note || "Approved via ReelCraft Studio",
          callbackUrl,
          webhookSecret,
          uploadTicket,
          signedDownloadUrl: `${origin}/media/${encodeURIComponent(row.mp4_r2_key)}`,
        });
        if (!deliveryResult.ok) {
          return jsonResponse(
            {
              ok: false,
              approved: false,
              error: deliveryResult.reason || "Webhook delivery failed",
              delivery: deliveryResult,
              reporting: deliveryResult,
            },
            502,
          );
        }
        if (deliveryResult.externalMediaId) {
          externalMediaId = deliveryResult.externalMediaId;
        }
      } else {
        deliveryResult = {
          ok: true,
          skipped: true,
          reason: "No callbackUrl or uploadTicket configured",
        };
      }
    }

    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET approved = 1, approved_at = ?, approved_note = ?, reporting_media_id = ?, updated_at = ? WHERE job_id = ?`,
    )
      .bind(now, body.note ?? "", externalMediaId, now, jobId)
      .run();

    try {
      const approvedSpec = VideoSpecSchema.parse(JSON.parse(row.spec_json));
      await recordJobUsageAndCreativeDna(env, approvedSpec, now);
    } catch {
      // Non-fatal if spec JSON is legacy
    }

    return jsonResponse({
      ok: true,
      approved: true,
      delivery: deliveryResult,
      reporting: deliveryResult,
    });
  }

  return null;
}
