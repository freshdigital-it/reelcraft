/// <reference path="../../worker-configuration.d.ts" />
import { STUDIO_CONTRACT_VERSION, signHmacHex } from "./auth.js";
import { validateSafeOutboundHttpsUrl } from "./url-guard.js";

export interface UploadTicketSpec {
  uploadUrl: string;
  method?: "PUT" | "POST";
  headers?: Record<string, string>;
  expiresAt?: string;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  uploadedViaTicket?: boolean;
  webhookStatus?: number;
  sha256?: string;
  byteSize?: number;
  externalMediaId?: string;
}

const ALLOWED_UPLOAD_HEADER_PREFIXES = ["x-amz-", "x-upload-"];
const ALLOWED_UPLOAD_HEADER_NAMES = new Set(["content-type", "x-content-sha256", "content-md5"]);

function sanitizeUploadHeaders(raw?: Record<string, string>): Headers {
  const out = new Headers();
  if (raw) {
    for (const [k, v] of Object.entries(raw)) {
      const lower = k.trim().toLowerCase();
      if (
        ALLOWED_UPLOAD_HEADER_NAMES.has(lower) ||
        ALLOWED_UPLOAD_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
      ) {
        out.set(k.trim(), String(v));
      }
    }
  }
  if (!out.has("Content-Type")) {
    out.set("Content-Type", "video/mp4");
  }
  return out;
}

async function sha256HexBuffer(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signWebhookPayload(
  secret: string,
  timestampSec: number,
  rawBody: string,
): Promise<string> {
  return signHmacHex(secret, `${timestampSec}.${rawBody}`);
}

/**
 * Generic Studio Integration Contract v1 delivery:
 * 1. Validates outbound URLs against SSRF (HTTPS public hostnames only, redirect: "error").
 * 2. Computes SHA-256 of rendered MP4 in ReelCraft R2 (zero shared R2 bucket across repos).
 * 3. If a non-expired single-use `uploadTicket` is provided, uploads MP4 via HTTP PUT/POST.
 * 4. Sends an HMAC-SHA256 signed webhook (`X-Studio-Webhook-*`) to `callbackUrl` with metadata,
 *    upload receipt, or a short-lived signed download URL.
 */
export async function deliverMp4AndNotifyWebhook(params: {
  sourceBucket: R2Bucket;
  mp4R2Key?: string | null;
  event?: "render.approved" | "render.failed";
  jobId: string;
  workspaceSlug: string;
  externalTaskId?: string | null;
  fileName: string;
  durationSec?: number | null;
  notes?: string;
  errorMessage?: string | null;
  callbackUrl?: string | null;
  webhookSecret?: string | null;
  uploadTicket?: UploadTicketSpec | null;
  signedDownloadUrl?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<WebhookDeliveryResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const eventType = params.event ?? "render.approved";

  if (!params.callbackUrl && !params.uploadTicket) {
    return { ok: true, skipped: true, reason: "No callbackUrl or uploadTicket configured" };
  }

  if (params.callbackUrl) {
    const check = validateSafeOutboundHttpsUrl(params.callbackUrl);
    if (!check.valid) {
      return { ok: false, reason: `Unsafe callbackUrl: ${check.reason}` };
    }
  }

  let sha256: string | undefined;
  let byteSize: number | undefined;
  let uploadedViaTicket = false;
  let uploadReceipt: unknown = null;

  if (eventType === "render.approved") {
    if (!params.mp4R2Key) {
      return { ok: false, reason: "Missing rendered MP4 key" };
    }
    const obj = await params.sourceBucket.get(params.mp4R2Key);
    if (!obj) {
      return { ok: false, reason: "Rendered MP4 not found in storage" };
    }
    const mp4Buf = await obj.arrayBuffer();
    sha256 = await sha256HexBuffer(mp4Buf);
    byteSize = mp4Buf.byteLength;

    if (params.uploadTicket?.uploadUrl) {
      const ticketCheck = validateSafeOutboundHttpsUrl(params.uploadTicket.uploadUrl);
      if (!ticketCheck.valid) {
        return { ok: false, sha256, byteSize, reason: `Unsafe uploadTicket URL: ${ticketCheck.reason}` };
      }
      const expired =
        Boolean(params.uploadTicket.expiresAt) &&
        Date.parse(params.uploadTicket.expiresAt!) <= Date.now();
      if (!expired) {
        const uploadHeaders = sanitizeUploadHeaders(params.uploadTicket.headers);
        uploadHeaders.set("X-Content-SHA256", sha256);

        const uploadResp = await fetchImpl(params.uploadTicket.uploadUrl, {
          method: params.uploadTicket.method === "POST" ? "POST" : "PUT",
          headers: uploadHeaders,
          body: mp4Buf,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        });
        if (!uploadResp.ok) {
          return {
            ok: false,
            sha256,
            byteSize,
            reason: `Upload ticket request failed (HTTP ${uploadResp.status})`,
          };
        }
        uploadedViaTicket = true;
        uploadReceipt = await uploadResp.json().catch(() => ({ ok: true }));
      }
    }
  }

  let externalMediaId: string | undefined;
  if (uploadReceipt && typeof uploadReceipt === "object" && "mediaVersionId" in uploadReceipt) {
    externalMediaId = String((uploadReceipt as { mediaVersionId?: string }).mediaVersionId || "");
  }

  if (!params.callbackUrl) {
    return {
      ok: true,
      uploadedViaTicket,
      sha256,
      byteSize,
      externalMediaId,
    };
  }

  const payload = {
    contractVersion: STUDIO_CONTRACT_VERSION,
    event: eventType,
    jobId: params.jobId,
    workspaceSlug: params.workspaceSlug,
    externalTaskId: params.externalTaskId ?? null,
    fileName: params.fileName,
    mimeType: "video/mp4",
    byteSize: byteSize ?? null,
    sha256: sha256 ?? null,
    durationSec: params.durationSec ?? null,
    notes: params.notes ?? "",
    error: eventType === "render.failed" ? (params.errorMessage ?? "Render failed") : null,
    uploadedViaTicket,
    uploadReceipt,
    signedDownloadUrl: uploadedViaTicket || eventType === "render.failed" ? null : (params.signedDownloadUrl ?? null),
    timestamp: new Date().toISOString(),
  };

  const rawBody = JSON.stringify(payload);
  const tsSec = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "X-Studio-Webhook-Version": String(STUDIO_CONTRACT_VERSION),
    "X-Studio-Webhook-Ts": String(tsSec),
  };
  if (params.webhookSecret) {
    headers["X-Studio-Webhook-Signature"] = await signWebhookPayload(
      params.webhookSecret,
      tsSec,
      rawBody,
    );
  }

  const hookResp = await fetchImpl(params.callbackUrl, {
    method: "POST",
    headers,
    body: rawBody,
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });

  if (!hookResp.ok) {
    return {
      ok: false,
      uploadedViaTicket,
      webhookStatus: hookResp.status,
      sha256,
      byteSize,
      reason: `Webhook callback failed (HTTP ${hookResp.status})`,
    };
  }

  const hookData = (await hookResp.json().catch(() => ({}))) as { mediaVersionId?: string; externalMediaId?: string };
  return {
    ok: true,
    uploadedViaTicket,
    webhookStatus: hookResp.status,
    sha256,
    byteSize,
    externalMediaId: hookData.externalMediaId || hookData.mediaVersionId || externalMediaId,
  };
}
