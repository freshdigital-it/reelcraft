import { classifyRenderWorkload } from "../../../routing.js";
import {
  AutoDraftRequestSchema,
  BrandKitSchema,
  RenderTargetSchema,
  VideoSpecSchema,
  type RenderTarget,
} from "../../../types.js";
import { validateVideoSpecObject } from "../../../validator-core.js";
import { recordJobUsageAndCreativeDna } from "../../attribution.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../../auth.js";
import type { CloudEnv } from "../../env.js";
import { generateAutoDraftStoryboard } from "../../planning-tools.js";
import { validateSafeOutboundHttpsUrl } from "../../url-guard.js";
import type { UploadTicketSpec } from "../../webhooks.js";
import { forbiddenResponse, jsonResponse, type BrandRow, type JobRow } from "../shared.js";
import { dispatchJobRender } from "./dispatch.js";

export async function handleJobCreateRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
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

  return null;
}
