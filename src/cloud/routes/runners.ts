import { isInternalSuperAdmin, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";
import { decryptIntegrationSecret } from "../standalone-auth.js";
import { deliverMp4AndNotifyWebhook } from "../webhooks.js";
import {
  forbiddenResponse,
  getRunnerAvailability,
  jsonResponse,
  logEvent,
  mimeFromKey,
  putResponseBodyToR2,
  type JobRow,
  type RenderRunRow,
  type RunnerRow,
} from "./shared.js";

/**
 * Runner management, heartbeat, claim, upload, complete, and internal proxy upload routes.
 */
export async function handleRunnerRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  url: URL,
  auth: AuthContext,
): Promise<Response | null> {
  // --- Internal Proxy Upload (Container Deep Indexer -> R2) ---
  if (request.method === "PUT" && pathname === "/api/internal/proxy-upload") {
    const allowed =
      (auth.kind === "run-token" && Boolean(auth.scopedRunId?.startsWith("idx-"))) ||
      isInternalSuperAdmin(auth);
    if (!allowed) {
      return forbiddenResponse("Proxy upload requires indexer token");
    }
    const r2Key = (url.searchParams.get("key") ?? "").trim();
    if (!r2Key.startsWith("proxies/") || r2Key.includes("..")) {
      return jsonResponse({ error: "Invalid proxy R2 key" }, 400);
    }
    if (auth.kind === "run-token" && auth.scopedRunId) {
      const scopedFileId = auth.scopedRunId.slice("idx-".length);
      const safeFilePattern = new RegExp(
        `^proxies/[a-z0-9-]+/${scopedFileId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(480p\\.mp4|sheet\\.png|preview\\.jpg)$`,
      );
      if (!safeFilePattern.test(r2Key)) {
        return forbiddenResponse("Proxy upload key does not match scoped indexer fileId");
      }
    }
    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      request,
      request.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, r2Key });
  }

  // --- Runner Endpoints ---
  if (request.method === "GET" && pathname === "/api/runners") {
    const availability = await getRunnerAvailability(env);
    if (!isInternalSuperAdmin(auth)) {
      return jsonResponse({ availability, runners: [] });
    }
    const res = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM runners ORDER BY last_heartbeat_at DESC`,
    ).all<RunnerRow>();
    return jsonResponse({ availability, runners: res.results ?? [] });
  }

  if (request.method === "POST" && pathname === "/api/runners/heartbeat") {
    if (auth.kind !== "bearer" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner heartbeat requires API bearer token");
    }
    const body = (await request.json()) as {
      runnerId: string;
      runnerType?: "local-mac" | "cloud-gpu";
      hostname?: string;
      capabilities?: string[];
      activeJobId?: string | null;
    };
    if (!body.runnerId) return jsonResponse({ error: "runnerId required" }, 400);
    const now = new Date().toISOString();
    await env.REELCRAFT_DB.prepare(
      `INSERT OR REPLACE INTO runners (runner_id, runner_type, hostname, capabilities_json, last_heartbeat_at, active_job_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        body.runnerId,
        body.runnerType ?? "local-mac",
        body.hostname ?? "mac",
        JSON.stringify(body.capabilities ?? []),
        now,
        body.activeJobId ?? null,
      )
      .run();
    return jsonResponse({ ok: true, serverTime: now });
  }

  if (request.method === "POST" && pathname === "/api/runners/claim") {
    if (auth.kind !== "bearer" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner claim requires API bearer token");
    }
    const body = (await request.json()) as { runnerId: string; provider?: string };
    if (!body.runnerId) return jsonResponse({ error: "runnerId required" }, 400);
    const provider = body.provider ?? "local-mac";

    const run = await env.REELCRAFT_DB.prepare(
      `SELECT * FROM render_runs WHERE target_provider = ? AND status = 'queued' ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(provider)
      .first<RenderRunRow>();

    if (!run) {
      return jsonResponse({ claimed: false });
    }

    const now = new Date().toISOString();
    const updated = await env.REELCRAFT_DB.prepare(
      `UPDATE render_runs SET status = 'claimed', claimed_by = ?, claimed_at = ?
       WHERE run_id = ? AND status = 'queued'`,
    )
      .bind(body.runnerId, now, run.run_id)
      .run();

    if ((updated.meta?.changes ?? 0) === 0) {
      return jsonResponse({ claimed: false });
    }

    await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET render_status = 'rendering', updated_at = ? WHERE job_id = ?`,
    )
      .bind(now, run.job_id)
      .run();

    return jsonResponse({
      claimed: true,
      runId: run.run_id,
      jobId: run.job_id,
      kind: run.kind,
      payload: JSON.parse(run.payload_json),
    });
  }

  const runUploadMatch = pathname.match(/^\/api\/runners\/([a-zA-Z0-9_-]+)\/upload$/);
  if (request.method === "PUT" && runUploadMatch) {
    if (auth.kind !== "bearer" && auth.kind !== "run-token" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner upload requires bearer or run token");
    }
    const runId = runUploadMatch[1];
    const artifact = url.searchParams.get("artifact") ?? "";
    const run = await env.REELCRAFT_DB.prepare(`SELECT job_id FROM render_runs WHERE run_id = ?`)
      .bind(runId)
      .first<{ job_id: string }>();
    if (!run) return jsonResponse({ error: `Run not found: ${runId}` }, 404);

    const allowed: Record<string, string> = {
      mp4: `jobs/${run.job_id}/${run.job_id}.mp4`,
      "contact-sheet": `jobs/${run.job_id}/${run.job_id}-contact-sheet.png`,
      vo: `jobs/${run.job_id}/vo.mp3`,
      "vo-alignment": `jobs/${run.job_id}/vo-alignment.json`,
      "vo-meta": `jobs/${run.job_id}/vo-meta.json`,
    };
    let r2Key = allowed[artifact];
    if (!r2Key && artifact.startsWith("blender-")) {
      const safeScene = artifact.replace(/[^a-zA-Z0-9._-]/g, "_");
      r2Key = `jobs/${run.job_id}/blender/${safeScene}`;
    }
    if (!r2Key) return jsonResponse({ error: `Unsupported artifact: ${artifact}` }, 400);

    await putResponseBodyToR2(
      env.REELCRAFT_BUCKET,
      r2Key,
      request,
      request.headers.get("Content-Type") || mimeFromKey(r2Key),
    );
    return jsonResponse({ ok: true, r2Key });
  }

  const runCompleteMatch = pathname.match(/^\/api\/runners\/([a-zA-Z0-9_-]+)\/complete$/);
  if (request.method === "POST" && runCompleteMatch) {
    if (auth.kind !== "bearer" && auth.kind !== "run-token" && auth.kind !== "dev-bypass") {
      return forbiddenResponse("Runner complete requires bearer or run token");
    }
    const runId = runCompleteMatch[1];
    const run = await env.REELCRAFT_DB.prepare(`SELECT * FROM render_runs WHERE run_id = ?`)
      .bind(runId)
      .first<RenderRunRow>();
    if (!run) return jsonResponse({ error: `Run not found: ${runId}` }, 404);

    const body = (await request.json()) as {
      ok: boolean;
      error?: string;
      logs?: string[];
      qcReport?: Record<string, unknown>;
      mp4R2Key?: string;
      contactSheetR2Key?: string;
      voR2Key?: string;
      voAlignmentR2Key?: string;
      voTextHash?: string;
    };
    const now = new Date().toISOString();

    await env.REELCRAFT_DB.prepare(
      `UPDATE render_runs SET status = ?, error = ?, finished_at = ? WHERE run_id = ?`,
    )
      .bind(body.ok ? "done" : "error", body.error ?? null, now, runId)
      .run();

    const updateRes = await env.REELCRAFT_DB.prepare(
      `UPDATE jobs SET
        render_status = ?,
        render_error = ?,
        render_logs_json = COALESCE(?, render_logs_json),
        qc_report_json = COALESCE(?, qc_report_json),
        mp4_r2_key = COALESCE(?, mp4_r2_key),
        contact_sheet_r2_key = COALESCE(?, contact_sheet_r2_key),
        vo_r2_key = COALESCE(?, vo_r2_key),
        vo_alignment_r2_key = COALESCE(?, vo_alignment_r2_key),
        vo_text_hash = COALESCE(?, vo_text_hash),
        updated_at = ?
       WHERE job_id = ? AND (active_run_id = ? OR active_run_id IS NULL)`,
    )
      .bind(
        body.ok ? "done" : "error",
        body.error ?? null,
        body.logs ? JSON.stringify(body.logs) : null,
        body.qcReport ? JSON.stringify(body.qcReport) : null,
        body.mp4R2Key ?? null,
        body.contactSheetR2Key ?? null,
        body.voR2Key ?? null,
        body.voAlignmentR2Key ?? null,
        body.voTextHash ?? null,
        now,
        run.job_id,
        runId,
      )
      .run();

    const stale = (updateRes.meta?.changes ?? 0) === 0;
    if (stale) {
      logEvent("render.completed_stale_ignored", { runId, jobId: run.job_id, ok: body.ok });
      return jsonResponse({ ok: true, stale: true, status: body.ok ? "done" : "error" });
    }

    if (!body.ok) {
      const job = await env.REELCRAFT_DB.prepare(`SELECT * FROM jobs WHERE job_id = ?`)
        .bind(run.job_id)
        .first<JobRow>();
      if (job) {
        let wsWebhookUrl: string | null = null;
        let wsWebhookSecret: string | null = null;
        try {
          const integ = await env.REELCRAFT_DB.prepare(
            `SELECT webhook_url, webhook_secret FROM workspace_integrations WHERE workspace_slug = ?`,
          )
            .bind(job.client_slug)
            .first<{ webhook_url: string | null; webhook_secret: string | null }>();
          wsWebhookUrl = integ?.webhook_url ?? null;
          wsWebhookSecret = integ?.webhook_secret
            ? await decryptIntegrationSecret(integ.webhook_secret, env)
            : null;
        } catch {
          // Optional migration 0003 table
        }
        const callbackUrl = job.webhook_url || wsWebhookUrl;
        const webhookSecret = wsWebhookSecret || (callbackUrl ? env.STUDIO_WEBHOOK_SECRET : null) || null;
        if (callbackUrl) {
          try {
            await deliverMp4AndNotifyWebhook({
              sourceBucket: env.REELCRAFT_BUCKET,
              event: "render.failed",
              jobId: job.job_id,
              workspaceSlug: job.client_slug,
              externalTaskId: job.content_task_id,
              fileName: `${job.job_id}.mp4`,
              errorMessage: body.error ?? "Render failed on runner",
              callbackUrl,
              webhookSecret,
            });
          } catch (err) {
            logEvent("render.failed_webhook_error", {
              runId,
              jobId: run.job_id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }

    logEvent("render.completed", { runId, jobId: run.job_id, ok: body.ok });
    return jsonResponse({ ok: true, status: body.ok ? "done" : "error" });
  }

  return null;
}
