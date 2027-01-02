import {
  BrandKitSchema,
  type BrandKit,
  type GateKey,
  type JobGateRecord,
} from "../../types.js";
import type { CloudEnv } from "../env.js";
import { validateSafeOutboundHttpsUrl } from "../url-guard.js";
import { safeJsonParse, type BrandRow } from "./shared.js";

export const DEFAULT_ELEVENLABS_API_BASE = "https://api.elevenlabs.io";

export interface GateRow {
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

export function toGateRecord(row: GateRow): JobGateRecord {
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

export async function sha256HexBytes(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256HexString(input: string): Promise<string> {
  return sha256HexBytes(new TextEncoder().encode(input));
}

export function validateElevenLabsBaseUrl(raw: string | undefined, env: CloudEnv): string | null {
  const candidate = (raw ?? "").trim();
  if (!candidate) return DEFAULT_ELEVENLABS_API_BASE;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== "/") return null;

  const host = parsed.hostname.toLowerCase();
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (isLoopback) {
    if (env.ALLOW_DEV_NO_AUTH !== "true") return null;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  }

  const check = validateSafeOutboundHttpsUrl(parsed.origin);
  return check.valid ? parsed.origin : null;
}

export function normalizeLangPrefix(code?: string): "id" | "en" {
  const clean = (code ?? "id").trim().toLowerCase();
  return clean.startsWith("en") ? "en" : "id";
}

export function resolveBrandKit(brandRow: BrandRow | null, clientSlug: string): BrandKit {
  if (brandRow?.brand_json) {
    const parsed = safeJsonParse<Record<string, unknown> | null>(brandRow.brand_json, null);
    if (parsed) {
      const checked = BrandKitSchema.safeParse({ ...parsed, slug: clientSlug });
      if (checked.success) return checked.data;
    }
  }
  return BrandKitSchema.parse({
    slug: clientSlug,
    name: clientSlug,
    logoSrc: "/assets/brand-logo.svg",
  });
}

export function isOwnedR2Ref(r2Key: string, clientSlug: string, jobId: string): boolean {
  if (!r2Key || r2Key.includes("\0") || r2Key.startsWith("/") || r2Key.includes("\\") || r2Key.includes("//")) {
    return false;
  }
  if (r2Key.split("/").some((segment) => segment === "..")) return false;
  return (
    r2Key.startsWith(`proxies/${clientSlug}/`) ||
    r2Key.startsWith(`brands/${clientSlug}/`) ||
    r2Key.startsWith(`cache/${clientSlug}/`) ||
    r2Key.startsWith(`assets3d/${clientSlug}/`) ||
    r2Key.startsWith(`jobs/${jobId}/`)
  );
}

export function buildResetGateStatement(
  db: D1Database,
  jobId: string,
  gateKey: GateKey,
  artifactR2Key: string,
  artifactHash: string,
  now: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO job_gates (
         job_id, gate_key, status, artifact_r2_key, artifact_hash,
         reviewer_user_id, reviewer_email, note, decided_at, updated_at
       ) VALUES (?, ?, 'in_review', ?, ?, NULL, NULL, NULL, NULL, ?)
       ON CONFLICT(job_id, gate_key) DO UPDATE SET
         status = 'in_review',
         artifact_r2_key = excluded.artifact_r2_key,
         artifact_hash = excluded.artifact_hash,
         reviewer_user_id = NULL,
         reviewer_email = NULL,
         note = NULL,
         decided_at = NULL,
         updated_at = excluded.updated_at`,
    )
    .bind(jobId, gateKey, artifactR2Key, artifactHash, now);
}

export async function runAtomicBatch(
  db: D1Database,
  stmts: D1PreparedStatement[],
): Promise<Array<{ meta?: { changes?: number } }>> {
  if (typeof db.batch === "function") {
    return (await db.batch(stmts)) as Array<{ meta?: { changes?: number } }>;
  }
  const results: Array<{ meta?: { changes?: number } }> = [];
  for (const s of stmts) {
    results.push((await s.run()) as { meta?: { changes?: number } });
  }
  return results;
}

export async function readGateRecord(
  db: D1Database,
  jobId: string,
  gateKey: GateKey,
): Promise<GateRow | null> {
  return db
    .prepare(
      `SELECT job_id, gate_key, status, artifact_r2_key, artifact_hash,
              reviewer_user_id, reviewer_email, note, decided_at, updated_at
       FROM job_gates WHERE job_id = ? AND gate_key = ? LIMIT 1`,
    )
    .bind(jobId, gateKey)
    .first<GateRow>();
}
