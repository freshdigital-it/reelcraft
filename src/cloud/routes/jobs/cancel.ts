import { VideoSpecSchema } from "../../../types.js";
import { recordJobUsageAndCreativeDna } from "../../attribution.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import { decryptIntegrationSecret } from "../../standalone-auth.js";
import { validateSafeOutboundHttpsUrl } from "../../url-guard.js";
import { deliverMp4AndNotifyWebhook, type UploadTicketSpec } from "../../webhooks.js";
import { forbiddenResponse, jsonResponse, safeJsonParse, type JobRow } from "../shared.js";
import { findBlockingGates } from "./artifacts.js";

/**
 * Job completion / approval and optional webhook/upload-ticket delivery routes.
 */
export async function handleJobApprovalRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
  origin: string,
): Promise<Response | null> {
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
