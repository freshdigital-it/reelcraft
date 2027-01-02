/// <reference path="../../worker-configuration.d.ts" />

export interface ContainerRenderResponse {
  ok: boolean;
  r2Key?: string;
  qcReport?: {
    file: string;
    durationSec: number;
    sizeMiB: number;
    integratedLufs: number;
    truePeakDb: number;
    passed: boolean;
    reasons: string[];
  };
  voCacheHit?: boolean;
  error?: string;
}

export interface ContainerInspectResponse {
  ok: boolean;
  durationSec: number;
  width: number;
  height: number;
  contactSheetBase64?: string;
  error?: string;
}

export interface InspectAssetRpcPayload {
  mediaUrl: string;
  authToken: string;
  authOrigin: string;
  fileName: string;
}

export interface DeepIndexRpcPayload {
  clientSlug: string;
  fileId: string;
  fileName: string;
  mimeType: string;
  mediaKind: "video" | "photo" | "audio";
  driveAccessToken: string;
  callbackBaseUrl: string;
  callbackToken: string;
}

export interface DeepIndexContainerResponse {
  ok: boolean;
  durationSec: number;
  width: number;
  height: number;
  orientation: "portrait" | "landscape" | "square";
  fps: number;
  hasAudio: boolean;
  audioRmsDb: number | null;
  blackIntervals: Array<{ startSec: number; endSec: number }>;
  proxyR2Key?: string;
  contactSheetR2Key?: string;
  keyframeBase64List: Array<{ atSec: number; base64: string }>;
  audioSampleBase64?: string;
  error?: string;
}

export interface BlenderRenderRpcPayload {
  runId: string;
  jobId: string;
  sceneId: string;
  blenderJson: string;
  sceneAssetUrl?: string;
  modelAssetUrl?: string;
  scriptAssetUrl?: string;
  callbackBaseUrl: string;
  callbackToken: string;
}

export interface BlenderContactSheetRpcPayload extends BlenderRenderRpcPayload {
  cellWidth?: number;
}

export interface StoredRenderWorkflowPayload {
  runId: string;
  jobId: string;
  origin: string;
  specJson: string;
  brandJson: string;
  assetUrlMap: Record<string, string>;
  cachedVoUrl?: string;
  cachedAlignmentUrl?: string;
  cachedVoTextHash?: string;
  initialLogs: string[];
}

export interface StoredDriveIndexWorkflowPayload {
  clientSlug: string;
  origin: string;
  maxFiles?: number;
  force?: boolean;
}

/**
 * Runtime environment contract for ReelCraft Cloud Worker.
 * Extends Wrangler-generated `Env` with optional secrets and generic integration variables.
 */
export interface CloudEnv
  extends Omit<Env, "PUBLIC_ORIGIN" | "AUTH_MODES" | "RUNNER_HEARTBEAT_TTL_SEC"> {
  ALLOW_DEV_NO_AUTH?: string;
  ALLOW_PUBLIC_SIGNUP?: string; // "false" strictly disables all public self-registration (even on empty users table)
  ADMIN_BOOTSTRAP_SECRET?: string; // dedicated secret (min 16 chars) for one-time POST /api/auth/bootstrap-admin
  INTEGRATION_ENCRYPTION_KEY?: string; // AES-GCM key (min 16 chars) for workspace integration secrets; falls back to TOTP_ENCRYPTION_KEY
  PUBLIC_ORIGIN?: string;
  STAGING_NOINDEX?: string; // "true" emits X-Robots-Tag: noindex, nofollow on all responses
  AUTH_MODES?: string; // comma-separated: "standalone,trusted_proxy" (default: "standalone,trusted_proxy")
  TRUSTED_PROXY_REDIRECT_URL?: string; // optional redirect for unauthenticated root visits
  RUNNER_HEARTBEAT_TTL_SEC?: string;

  // Optional Cloudflare Access Zero Trust settings (for self-hosters who use CF Access)
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  ALLOWED_ACCESS_DOMAIN?: string;
  ALLOWED_ACCESS_EMAILS?: string;

  // Generic external integration settings (configured via wrangler secrets / env)
  STUDIO_PROXY_SECRET?: string; // HMAC secret for X-Studio-Auth-* trusted-proxy headers
  STUDIO_WEBHOOK_SECRET?: string; // default HMAC secret for outbound X-Studio-Webhook-* callbacks
  METRICS_PULL_BASE_URL?: string; // optional fallback base URL for daily creative metrics pull
  METRICS_PULL_TOKEN?: string; // optional Bearer token for METRICS_PULL_BASE_URL

  // Standalone Google OAuth 2.0 + TOTP encryption
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  GOOGLE_OAUTH_REDIRECT_URI?: string;
  TOTP_ENCRYPTION_KEY?: string;

  // Service & media provider secrets
  REELCRAFT_API_TOKEN?: string;
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  ELEVENLABS_API_KEY?: string;
  ELEVENLABS_API_BASE?: string; // optional override (HTTPS or loopback http://127.0.0.1 for local Digital Twin tests)
  ELEVENLABS_VOICE_ID?: string;
  AI_USAGE_LEDGER_URL?: string;
  AI_USAGE_LEDGER_INGEST_TOKEN?: string;
  PEXELS_API_KEY?: string;
  PIXABAY_API_KEY?: string;
  RUNPOD_API_KEY?: string;
  RUNPOD_ENDPOINT_ID?: string;
}
