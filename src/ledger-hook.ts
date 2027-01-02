import { z } from "zod";
import { validateSafeOutboundHttpsUrl } from "./cloud/url-guard.js";

export const KNOWN_ELEVENLABS_MODELS = ["eleven_multilingual_v2", "eleven_flash_v2_5", "eleven_turbo_v2_5", "scribe_v1"] as const;
export const ELEVENLABS_LEDGER_MODELS = KNOWN_ELEVENLABS_MODELS;
export const LEDGER_UNIT_TYPES = ["credits", "audio_seconds"] as const;
export const LEDGER_WORK_TYPES = ["client", "product", "internal_infra", "experiment_personal"] as const;

export type ElevenLabsLedgerModel = (typeof KNOWN_ELEVENLABS_MODELS)[number];
export type LedgerUnitType = (typeof LEDGER_UNIT_TYPES)[number];
export type LedgerWorkType = (typeof LEDGER_WORK_TYPES)[number];

export const ElevenLabsLedgerPayloadSchema = z
  .object({
    request_id: z.string().trim().min(1).max(200),
    model_id: z.string().trim().min(1).max(128),
    voice_id: z.string().trim().min(1).max(120),
    character_count: z.number().finite().nonnegative(),
    character_cost: z.number().finite().nonnegative(),
    billable_units: z.number().finite().nonnegative(),
    audio_duration_sec: z.number().finite().nonnegative().nullable(),
    unit_type: z.enum(LEDGER_UNIT_TYPES),
    job_id: z.string().trim().min(1).max(128).nullable(),
    artifact_ref: z.string().trim().min(1).max(512).nullable(),
    client: z.string().trim().min(1).max(128).nullable(),
    work_type: z.enum(LEDGER_WORK_TYPES),
    ts: z.iso.datetime({ offset: true }),
    source: z.literal("reelcraft_hook"),
  })
  .strict();

export type ElevenLabsLedgerPayload = z.infer<typeof ElevenLabsLedgerPayloadSchema>;

export interface BuildElevenLabsLedgerPayloadInput {
  requestId?: string | null;
  fallbackRequestId?: string | null;
  modelId: string;
  voiceId: string;
  characterCount: number;
  characterCost: number;
  billableUnits: number;
  audioDurationSec?: number | null;
  unitType: LedgerUnitType;
  jobId?: string | null;
  artifactRef?: string | null;
  client?: string | null;
  workType?: LedgerWorkType;
  ts?: string;
}

export interface LedgerHookConfig {
  ledgerUrl?: string;
  ingestToken?: string;
  allowLoopback?: boolean;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ElevenLabsUsageContext {
  jobId?: string | null;
  artifactRef?: string | null;
  client?: string | null;
  workType?: LedgerWorkType;
  ledgerConfig?: LedgerHookConfig;
}

export interface LedgerReportResult {
  sent: boolean;
  skipped: boolean;
  reason?: "not_configured" | "invalid_url" | "invalid_payload";
  status?: number;
  error?: string;
}

const DEFAULT_LEDGER_TIMEOUT_MS = 3_000;
const MAX_LEDGER_TIMEOUT_MS = 3_000;

function parseNonNegativeHeaderNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function normalizeNullableString(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseElevenLabsUsageHeaders(
  headers: Headers,
  fallbackCharacterCount: number,
): { requestId: string | null; characterCost: number; hasHeaderCost: boolean } {
  const safeFallback = Number.isFinite(fallbackCharacterCount) && fallbackCharacterCount >= 0 ? fallbackCharacterCount : 0;
  const headerCost = parseNonNegativeHeaderNumber(headers.get("character-cost")) ?? parseNonNegativeHeaderNumber(headers.get("xi-character-cost"));
  return {
    requestId: normalizeNullableString(headers.get("request-id")),
    characterCost: headerCost ?? safeFallback,
    hasHeaderCost: headerCost !== null,
  };
}

export function extractAudioDurationFromAlignment(alignment: unknown): number | null {
  if (!alignment || typeof alignment !== "object") return null;
  const ends = (alignment as { character_end_times_seconds?: unknown }).character_end_times_seconds;
  if (!Array.isArray(ends) || ends.length === 0) return null;
  let maxEnd = -1;
  for (const val of ends) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0 && val > maxEnd) maxEnd = val;
  }
  return maxEnd >= 0 ? Number(maxEnd.toFixed(3)) : null;
}

export function validateLedgerBaseUrl(rawUrl: string | undefined, opts: { allowLoopback?: boolean } = {}): string | null {
  const candidate = (rawUrl ?? "").trim();
  if (!candidate) return null;
  let parsed: URL;
  try { parsed = new URL(candidate); } catch { return null; }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== "/") return null;

  const host = parsed.hostname.toLowerCase();
  if (host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]") {
    if (!opts.allowLoopback || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
    return parsed.origin;
  }
  const check = validateSafeOutboundHttpsUrl(parsed.origin);
  return check.valid ? parsed.origin : null;
}

export function buildElevenLabsLedgerPayload(input: BuildElevenLabsLedgerPayloadInput): ElevenLabsLedgerPayload {
  const client = normalizeNullableString(input.client);
  const requestId = normalizeNullableString(input.requestId) ?? normalizeNullableString(input.fallbackRequestId) ?? `rc_el_${crypto.randomUUID()}`;
  const audioDurationSec = typeof input.audioDurationSec === "number" && Number.isFinite(input.audioDurationSec) && input.audioDurationSec >= 0 ? input.audioDurationSec : null;

  return ElevenLabsLedgerPayloadSchema.parse({
    request_id: requestId,
    model_id: input.modelId,
    voice_id: input.voiceId,
    character_count: input.characterCount,
    character_cost: input.characterCost,
    billable_units: input.billableUnits,
    audio_duration_sec: audioDurationSec,
    unit_type: input.unitType,
    job_id: normalizeNullableString(input.jobId),
    artifact_ref: normalizeNullableString(input.artifactRef),
    client,
    work_type: input.workType ?? (client ? "client" : "product"),
    ts: input.ts ?? new Date().toISOString(),
    source: "reelcraft_hook",
  });
}

export async function reportElevenLabsUsage(payload: ElevenLabsLedgerPayload, config?: LedgerHookConfig): Promise<LedgerReportResult> {
  try {
    const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    const rawUrl = (config && "ledgerUrl" in config ? config.ledgerUrl : procEnv?.AI_USAGE_LEDGER_URL)?.trim();
    const token = (config && "ingestToken" in config ? config.ingestToken : procEnv?.AI_USAGE_LEDGER_INGEST_TOKEN)?.trim();
    if (!rawUrl || !token) return { sent: false, skipped: true, reason: "not_configured" };

    const baseOrigin = validateLedgerBaseUrl(rawUrl, { allowLoopback: config?.allowLoopback });
    if (!baseOrigin) {
      console.warn(JSON.stringify({ event: "ledger.hook_invalid_url" }));
      return { sent: false, skipped: true, reason: "invalid_url" };
    }

    const validated = ElevenLabsLedgerPayloadSchema.safeParse(payload);
    if (!validated.success) {
      console.warn(JSON.stringify({ event: "ledger.hook_invalid_payload" }));
      return { sent: false, skipped: true, reason: "invalid_payload" };
    }

    const rawTimeout = typeof config?.timeoutMs === "number" && Number.isFinite(config.timeoutMs) ? config.timeoutMs : DEFAULT_LEDGER_TIMEOUT_MS;
    const timeoutMs = Math.max(1, Math.min(rawTimeout, MAX_LEDGER_TIMEOUT_MS));
    const resp = await (config?.fetchImpl ?? fetch)(`${baseOrigin}/v1/ingest/elevenlabs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(validated.data),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) {
      console.warn(JSON.stringify({ event: "ledger.hook_http_error", status: resp.status, requestId: validated.data.request_id }));
      return { sent: false, skipped: false, status: resp.status, error: `HTTP ${resp.status}` };
    }
    return { sent: true, skipped: false, status: resp.status };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(JSON.stringify({ event: "ledger.hook_network_error", error }));
    return { sent: false, skipped: false, error };
  }
}

export async function reportElevenLabsUsageSafe(input: BuildElevenLabsLedgerPayloadInput, config?: LedgerHookConfig): Promise<LedgerReportResult> {
  try {
    return await reportElevenLabsUsage(buildElevenLabsLedgerPayload(input), config);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(JSON.stringify({ event: "ledger.hook_payload_error", error }));
    return { sent: false, skipped: true, reason: "invalid_payload", error };
  }
}
