import {
  GateDecisionSchema,
  GateKeySchema,
  type GateKey,
  type JobGateRecord,
} from "../../types.js";
import { canAccessTenant, hasCapability, type AuthContext } from "../auth.js";
import type { CloudEnv } from "../env.js";

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

interface GateRow {
  job_id: string;
  gate_key: GateKey;
  status: JobGateRecord["status"];
  artifact_r2_key: string | null;
  artifact_hash: string | null;
  reviewer_user_id: string | null;
  reviewer_email: string | null;
  note: string | null;
  decided_at: string | null;
  updated_at: string;
}

const DEFAULT_GATE_KEYS: readonly GateKey[] = ["vo", "contact_sheet", "final_qc"];

function toGateRecord(row: GateRow): JobGateRecord {
  return {
    jobId: row.job_id,
    gateKey: row.gate_key,
    status: row.status,
    artifactR2Key: row.artifact_r2_key,
    artifactHash: row.artifact_hash,
    reviewerUserId: row.reviewer_user_id,
    reviewerEmail: row.reviewer_email,
    note: row.note,
    decidedAt: row.decided_at,
    updatedAt: row.updated_at,
  };
}

function emptyGate(jobId: string, gateKey: GateKey): JobGateRecord {
  return {
    jobId,
    gateKey,
    status: "pending",
    artifactR2Key: null,
    artifactHash: null,
    reviewerUserId: null,
    reviewerEmail: null,
    note: null,
    decidedAt: null,
    updatedAt: "",
  };
}

export async function handleGateRoutes(
  request: Request,
  env: CloudEnv,
  pathname: string,
  auth: AuthContext,
): Promise<Response | null> {
  const listMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/gates$/);
  if (request.method === "GET" && listMatch) {
    const jobId = listMatch[1];
    const job = await env.REELCRAFT_DB.prepare(
      `SELECT job_id, client_slug FROM jobs WHERE job_id = ? LIMIT 1`,
    )
      .bind(jobId)
      .first<{ job_id: string; client_slug: string }>();
    if (!job) return json({ error: "Job not found" }, 404);
    if (!canAccessTenant(auth, job.client_slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }

    const res = await env.REELCRAFT_DB.prepare(
      `SELECT job_id, gate_key, status, artifact_r2_key, artifact_hash,
              reviewer_user_id, reviewer_email, note, decided_at, updated_at
       FROM job_gates WHERE job_id = ?`,
    )
      .bind(jobId)
      .all<GateRow>();

    const byKey = new Map<GateKey, JobGateRecord>();
    for (const row of res.results ?? []) {
      byKey.set(row.gate_key, toGateRecord(row));
    }
    const gates: Record<GateKey, JobGateRecord> = {
      vo: byKey.get("vo") ?? emptyGate(jobId, "vo"),
      contact_sheet: byKey.get("contact_sheet") ?? emptyGate(jobId, "contact_sheet"),
      final_qc: byKey.get("final_qc") ?? emptyGate(jobId, "final_qc"),
    };
    return json({ ok: true, jobId, gates, order: DEFAULT_GATE_KEYS });
  }

  const putMatch = pathname.match(/^\/api\/jobs\/([a-zA-Z0-9_-]{1,64})\/gates\/([a-z_]+)$/);
  if (request.method === "PUT" && putMatch) {
    const jobId = putMatch[1];
    const gateParse = GateKeySchema.safeParse(putMatch[2]);
    if (!gateParse.success) {
      return json({ error: "Invalid gate key. Expected vo, contact_sheet, or final_qc." }, 400);
    }
    const gateKey = gateParse.data;

    const job = await env.REELCRAFT_DB.prepare(
      `SELECT job_id, client_slug FROM jobs WHERE job_id = ? LIMIT 1`,
    )
      .bind(jobId)
      .first<{ job_id: string; client_slug: string }>();
    if (!job) return json({ error: "Job not found" }, 404);
    if (!canAccessTenant(auth, job.client_slug)) {
      return json({ error: "Forbidden", reason: "Workspace access denied" }, 403);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
    const parsed = GateDecisionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
    }

    const input = parsed.data;
    const isDecision = input.status === "approved" || input.status === "rejected";
    if (isDecision && !hasCapability(auth, "canApproveMedia")) {
      return json({ error: "Forbidden", reason: "approveMedia capability required" }, 403);
    }
    if (!isDecision && !hasCapability(auth, "canUseReelcraftStudio") && !hasCapability(auth, "canApproveMedia")) {
      return json({ error: "Forbidden", reason: "useStudio or approveMedia capability required" }, 403);
    }
    if (!isDecision) {
      const existing = await env.REELCRAFT_DB.prepare(
        `SELECT status FROM job_gates WHERE job_id = ? AND gate_key = ? LIMIT 1`,
      )
        .bind(jobId, gateKey)
        .first<{ status: GateRow["status"] }>();
      if (
        existing &&
        (existing.status === "approved" || existing.status === "rejected") &&
        !hasCapability(auth, "canApproveMedia")
      ) {
        return json({ error: "Forbidden", reason: "approveMedia capability required to reset decided gate" }, 403);
      }
    }

    const now = new Date().toISOString();
    const decidedAt = isDecision ? now : null;
    const reviewerUserId = isDecision ? (auth.userId ?? null) : null;
    const reviewerEmail = isDecision ? (auth.identity ?? null) : null;

    await env.REELCRAFT_DB.prepare(
      `INSERT INTO job_gates (
         job_id, gate_key, status, artifact_r2_key, artifact_hash,
         reviewer_user_id, reviewer_email, note, decided_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, gate_key) DO UPDATE SET
         status = excluded.status,
         artifact_r2_key = COALESCE(excluded.artifact_r2_key, job_gates.artifact_r2_key),
         artifact_hash = COALESCE(excluded.artifact_hash, job_gates.artifact_hash),
         reviewer_user_id = excluded.reviewer_user_id,
         reviewer_email = excluded.reviewer_email,
         note = excluded.note,
         decided_at = excluded.decided_at,
         updated_at = excluded.updated_at`,
    )
      .bind(
        jobId,
        gateKey,
        input.status,
        input.artifactR2Key ?? null,
        input.artifactHash ?? null,
        reviewerUserId,
        reviewerEmail,
        input.note ?? null,
        decidedAt,
        now,
      )
      .run();

    const updated = await env.REELCRAFT_DB.prepare(
      `SELECT job_id, gate_key, status, artifact_r2_key, artifact_hash,
              reviewer_user_id, reviewer_email, note, decided_at, updated_at
       FROM job_gates WHERE job_id = ? AND gate_key = ? LIMIT 1`,
    )
      .bind(jobId, gateKey)
      .first<GateRow>();

    return json({ ok: true, gate: updated ? toGateRecord(updated) : emptyGate(jobId, gateKey) });
  }

  return null;
}
