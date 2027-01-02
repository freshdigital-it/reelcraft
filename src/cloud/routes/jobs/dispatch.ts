import { RunPodServerlessAdapter, type RenderDispatchRequest } from "../../../adapters/render-worker.js";
import { resolveRenderDispatch } from "../../../routing.js";
import {
  BrandKitSchema,
  RenderTargetSchema,
  VideoSpecSchema,
  type RenderTarget,
} from "../../../types.js";
import { validateVideoSpecObject } from "../../../validator-core.js";
import {
  canAccessTenant,
  hasCapability,
  mintRunCallbackToken,
  type AuthContext,
} from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import {
  forbiddenResponse,
  getRunnerAvailability,
  jsonResponse,
  logEvent,
  safeJsonParse,
  type BrandRow,
  type JobRow,
} from "../shared.js";
import { findBlockingGates, resolveAssetUrlsForRender } from "./artifacts.js";

export async function dispatchJobRender(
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
    `SELECT run_id, status FROM render_runs WHERE job_id = ? AND status IN ('queued', 'running', 'claimed') LIMIT 1`,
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

export async function handleJobDispatchRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
  // --- Batch Render (must precede /api/jobs/:id) ---
  if (request.method === "POST" && pathname === "/api/jobs/batch-render") {
    const body = (await request.json()) as { jobIds: string[]; target?: RenderTarget };
    const jobIds = body.jobIds ?? [];
    const uniqueJobIds = [...new Set(jobIds)];
    const rowsById = new Map<string, JobRow>();
    if (uniqueJobIds.length > 0) {
      const found = await env.REELCRAFT_DB.prepare(
        `SELECT * FROM jobs WHERE job_id IN (SELECT value FROM json_each(?))`,
      )
        .bind(JSON.stringify(uniqueJobIds))
        .all<JobRow>();
      for (const r of found.results ?? []) {
        rowsById.set(r.job_id, r);
      }
    }
    const results: Array<{ jobId: string; status: number; result: unknown }> = [];
    for (const jobId of jobIds) {
      const row = rowsById.get(jobId);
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

  return null;
}
