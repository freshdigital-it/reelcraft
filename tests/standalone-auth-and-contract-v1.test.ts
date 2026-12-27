import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  STUDIO_CONTRACT_VERSION,
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  verifyTrustedProxyHeaders,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import {
  createGoogleOAuthStartUrl,
  exchangeGoogleOAuthCallback,
  generateTotpCode,
  sanitizeRelativeRedirect,
} from "../src/cloud/standalone-auth.js";
import { validateSafeOutboundHttpsUrl } from "../src/cloud/url-guard.js";
import { deliverMp4AndNotifyWebhook, signWebhookPayload } from "../src/cloud/webhooks.js";

function createFullSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "migrations/0001_init.sql",
    "migrations/0002_media_intelligence.sql",
    "migrations/0003_standalone_auth_and_webhooks.sql",
    "migrations/0004_gates_lexicon_presets.sql",
    "migrations/0005_tenant_scoped_daily_attribution.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), "utf8"));
  }
  return {
    sqlite,
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) {
          args = b;
          return stmt;
        },
        async first<T>() {
          const row = sqlite.prepare(sql).get(...(args as Array<string | number | null | Uint8Array>));
          return (row ?? null) as T | null;
        },
        async all<T>() {
          const rows = sqlite.prepare(sql).all(...(args as Array<string | number | null | Uint8Array>));
          return { results: rows as T[], success: true };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...(args as Array<string | number | null | Uint8Array>));
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmt;
    },
  };
}

function createMemoryR2() {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    store,
    async put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }) {
      const data =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      store.set(key, { data, contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream" });
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        size: item.data.byteLength,
        httpMetadata: { contentType: item.contentType },
        async arrayBuffer() {
          return item.data.buffer.slice(item.data.byteOffset, item.data.byteOffset + item.data.byteLength);
        },
        async text() {
          return new TextDecoder().decode(item.data);
        },
      };
    },
  };
}

function createEnv(overrides: Partial<CloudEnv> = {}) {
  const db = createFullSqliteD1();
  const r2 = createMemoryR2();
  const env = {
    REELCRAFT_DB: db as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    REELCRAFT_API_TOKEN: "master-service-token",
    STUDIO_PROXY_SECRET: "studio-proxy-hmac-secret",
    STUDIO_WEBHOOK_SECRET: "studio-webhook-hmac-secret",
    TOTP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    GOOGLE_OAUTH_CLIENT_ID: "google-client-id.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "google-client-secret-test",
    AUTH_MODES: "standalone,trusted_proxy",
    PUBLIC_ORIGIN: "https://studio.example.com",
    RUNNER_HEARTBEAT_TTL_SEC: "90",
    ...overrides,
  } as unknown as CloudEnv;
  return { env, db, r2 };
}

function extractCookieHeader(resp: Response): string {
  const setCookie = resp.headers.get("Set-Cookie") || "";
  return setCookie.split(";")[0] || "";
}

describe("Standalone Auth: Email/Password, 2FA TOTP, Google OAuth PKCE, Workspaces & API Keys", () => {
  it("runs full register -> login -> CSRF enforcement -> 2FA TOTP lifecycle -> API key scoping & revocation", async () => {
    const { env } = createEnv();
    const ctx = {} as ExecutionContext;

    // 1. Contract v1 health handshake
    const healthRes = await handleApiRequest(new Request("https://studio.example.com/api/v1/health"), env, ctx);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      ok: boolean;
      contractVersion: number;
      features: { standaloneAuth: boolean; trustedProxy: boolean; googleOAuth: boolean; totp2fa: boolean };
    };
    expect(health.ok).toBe(true);
    expect(health.contractVersion).toBe(STUDIO_CONTRACT_VERSION);
    expect(health.features.standaloneAuth).toBe(true);
    expect(health.features.trustedProxy).toBe(true);
    expect(health.features.googleOAuth).toBe(true);
    expect(health.features.totp2fa).toBe(true);

    // 2. First user registers publicly -> regular workspace owner (NOT platform admin; admin requires dedicated bootstrap)
    const regAdmin = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "founder@example.com",
          password: "StrongPassword123!",
          displayName: "Founder",
          workspaceName: "Alpha Studio",
          workspaceSlug: "alpha-studio",
        }),
      }),
      env,
      ctx,
    );
    expect(regAdmin.status).toBe(201);
    const adminCookie = extractCookieHeader(regAdmin);
    expect(adminCookie).toContain("rc_session=");
    const adminRegJson = (await regAdmin.json()) as { user: { isPlatformAdmin: boolean } };
    expect(adminRegJson.user.isPlatformAdmin).toBe(false);

    // 2b. Anti-takeover: registering with an existing workspaceSlug MUST return 409 Conflict
    const takeoverAttempt = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "attacker@example.com",
          password: "StrongPassword123!",
          displayName: "Attacker",
          workspaceSlug: "alpha-studio",
        }),
      }),
      env,
      ctx,
    );
    expect(takeoverAttempt.status).toBe(409);

    // 3. Second user registers -> NOT platform admin, isolated to beta-studio
    const regUser2 = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "creator@example.com",
          password: "AnotherStrongPassword123!",
          displayName: "Creator Two",
          workspaceName: "Beta Studio",
          workspaceSlug: "beta-studio",
        }),
      }),
      env,
      ctx,
    );
    expect(regUser2.status).toBe(201);
    const user2Cookie = extractCookieHeader(regUser2);
    const user2Json = (await regUser2.json()) as { user: { isPlatformAdmin: boolean } };
    expect(user2Json.user.isPlatformAdmin).toBe(false);

    // Cross-workspace isolation for standalone user2
    const crossWsRes = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/alpha-studio/insights", {
        headers: { Cookie: user2Cookie },
      }),
      env,
      ctx,
    );
    expect(crossWsRes.status).toBe(403);

    const ownWsRes = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/beta-studio/insights", {
        headers: { Cookie: user2Cookie },
      }),
      env,
      ctx,
    );
    expect(ownWsRes.status).toBe(200);

    // 3b. CSRF enforcement: cookie-authenticated mutation WITHOUT X-Studio-CSRF: 1 MUST fail 403
    const noCsrfSetup = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/setup", {
        method: "POST",
        headers: { Cookie: user2Cookie },
      }),
      env,
      ctx,
    );
    expect(noCsrfSetup.status).toBe(403);

    const badOriginSetup = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/setup", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", Origin: "https://evil.example.net" },
      }),
      env,
      ctx,
    );
    expect(badOriginSetup.status).toBe(403);

    // 4. Enable 2FA TOTP for user2 (with X-Studio-CSRF: 1)
    const setup2fa = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/setup", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1" },
      }),
      env,
      ctx,
    );
    expect(setup2fa.status).toBe(200);
    const setupJson = (await setup2fa.json()) as {
      secret: string;
      otpauthUri: string;
      recoveryCodes: string[];
    };
    expect(setupJson.secret.length).toBeGreaterThan(10);
    expect(setupJson.otpauthUri).toContain("otpauth://totp/");
    expect(setupJson.recoveryCodes.length).toBe(8);

    const validTotp = await generateTotpCode(setupJson.secret);
    const enable2fa = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/enable", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ code: validTotp }),
      }),
      env,
      ctx,
    );
    expect(enable2fa.status).toBe(200);

    // Calling /2fa/setup again while active MUST return 409 (prevents silent overwrite)
    const overwrite2fa = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/setup", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1" },
      }),
      env,
      ctx,
    );
    expect(overwrite2fa.status).toBe(409);

    // 5. Re-login -> requires2fa: true, all studio endpoints FAIL-CLOSED (403) until verified
    const login2 = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "creator@example.com", password: "AnotherStrongPassword123!" }),
      }),
      env,
      ctx,
    );
    expect(login2.status).toBe(200);
    const login2Cookie = extractCookieHeader(login2);
    const login2Json = (await login2.json()) as { requires2fa: boolean };
    expect(login2Json.requires2fa).toBe(true);

    const gatedRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs", { headers: { Cookie: login2Cookie } }),
      env,
      ctx,
    );
    expect(gatedRes.status).toBe(403);

    // Replaying the exact same TOTP code used during enable MUST be rejected (RFC 6238 §5.2 anti-replay)
    const replayTotpRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/verify", {
        method: "POST",
        headers: { Cookie: login2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ code: validTotp }),
      }),
      env,
      ctx,
    );
    expect(replayTotpRes.status).toBe(401);

    // Verify using single-use recovery code -> unlocks session
    const verifyRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/verify", {
        method: "POST",
        headers: { Cookie: login2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ code: setupJson.recoveryCodes[0] }),
      }),
      env,
      ctx,
    );
    expect(verifyRes.status).toBe(200);

    const unlockedRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs", { headers: { Cookie: login2Cookie } }),
      env,
      ctx,
    );
    expect(unlockedRes.status).toBe(200);

    // 6. Workspace-scoped API key (`rc_...`) with narrow scopes
    const createKeyRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/api-keys", {
        method: "POST",
        headers: { Cookie: login2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Insights Only Key",
          workspaceSlug: "beta-studio",
          scopes: ["insights"],
        }),
      }),
      env,
      ctx,
    );
    expect(createKeyRes.status).toBe(201);
    const keyJson = (await createKeyRes.json()) as { keyId: string; rawKey: string };
    expect(keyJson.rawKey.startsWith("rc_")).toBe(true);

    // Narrow insights-only key can read insights, MUST get 403 on jobs & media & other workspace
    const readOwnInsights = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/beta-studio/insights", {
        headers: { Authorization: `Bearer ${keyJson.rawKey}` },
      }),
      env,
      ctx,
    );
    expect(readOwnInsights.status).toBe(200);

    const readJobsDenied = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs", {
        headers: { Authorization: `Bearer ${keyJson.rawKey}` },
      }),
      env,
      ctx,
    );
    expect(readJobsDenied.status).toBe(403);

    const readOtherInsightsDenied = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/alpha-studio/insights", {
        headers: { Authorization: `Bearer ${keyJson.rawKey}` },
      }),
      env,
      ctx,
    );
    expect(readOtherInsightsDenied.status).toBe(403);

    // Revoke key -> 401
    const revokeRes = await handleApiRequest(
      new Request(`https://studio.example.com/api/auth/api-keys/${keyJson.keyId}`, {
        method: "DELETE",
        headers: { Cookie: login2Cookie, "X-Studio-CSRF": "1" },
      }),
      env,
      ctx,
    );
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/beta-studio/insights", {
        headers: { Authorization: `Bearer ${keyJson.rawKey}` },
      }),
      env,
      ctx,
    );
    expect(afterRevoke.status).toBe(401);
  });

  it("blocks multi-workspace capability confusion, viewer->owner escalation, and cross-tenant render asset exfiltration", async () => {
    const { env, db, r2 } = createEnv();
    const ctx = {} as ExecutionContext;
    await r2.put("proxies/alpha-studio/secret.mp4", "secret-bytes", { httpMetadata: { contentType: "video/mp4" } });

    // Founder creates alpha-studio
    await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "founder@example.com",
          password: "StrongPassword123!",
          displayName: "Founder",
          workspaceSlug: "alpha-studio",
        }),
      }),
      env,
      ctx,
    );

    // User 2 owns beta-studio, and is added as read-only viewer in alpha-studio
    const reg2 = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "viewer@example.com",
          password: "StrongPassword123!",
          displayName: "Viewer",
          workspaceSlug: "beta-studio",
        }),
      }),
      env,
      ctx,
    );
    const user2Cookie = extractCookieHeader(reg2);
    const user2Id = ((await reg2.json()) as { user: { userId: string } }).user.userId;

    db.sqlite
      .prepare(
        `INSERT INTO workspace_members (
          workspace_slug, user_id, role, can_use_studio, can_manage_media_library,
          can_override_cloud_gpu, can_approve_media, created_at
        ) VALUES ('alpha-studio', ?, 'viewer', 0, 0, 0, 0, ?)`,
      )
      .run(user2Id, new Date().toISOString());

    // 1. Viewer CANNOT escalate role to owner via POST /api/auth/workspaces
    const escRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/workspaces", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "alpha-studio", name: "Hijacked" }),
      }),
      env,
      ctx,
    );
    expect(escRes.status).toBe(409);

    // 2. Active workspace is beta-studio (owner), but mutating alpha-studio (viewer) MUST be 403
    const mutateAlphaRes = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/alpha-studio", {
        method: "PUT",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "alpha-studio", name: "Hacked Brand" }),
      }),
      env,
      ctx,
    );
    expect(mutateAlphaRes.status).toBe(403);

    // 3. Viewer CANNOT create API key for alpha-studio
    const keyAlphaRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/api-keys", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Evil Key", workspaceSlug: "alpha-studio", scopes: ["studio"] }),
      }),
      env,
      ctx,
    );
    expect(keyAlphaRes.status).toBe(403);

    // 4. Cross-tenant R2 asset exfiltration via render-jobs MUST return 403
    const exfilRender = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/render-jobs", {
        method: "POST",
        headers: { Cookie: user2Cookie, "X-Studio-CSRF": "1", "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "exfil-1",
          workspaceSlug: "beta-studio",
          spec: {
            template: "SceneComposer",
            scenes: [{ id: "s1", type: "footage", durationSec: 4, mediaSrc: "r2:proxies/alpha-studio/secret.mp4" }],
            hook: { text: "Test", durationSec: 2 },
            vo: { text: "Test" },
            outro: { bgImage: "https://example.com/outro.jpg", headline: "Outro", durationSec: 3 },
          },
        }),
      }),
      env,
      ctx,
    );
    expect(exfilRender.status).toBe(403);
  });

  it("enforces fail-closed TOTP_ENCRYPTION_KEY and blocks Google OAuth open redirect & pre-account takeover", async () => {
    // 1. Open redirect sanitization
    expect(sanitizeRelativeRedirect("//evil.com")).toBe("/");
    expect(sanitizeRelativeRedirect("/\\evil.com")).toBe("/");
    expect(sanitizeRelativeRedirect("https://evil.com")).toBe("/");
    expect(sanitizeRelativeRedirect("/?view=library")).toBe("/?view=library");

    // 2. Fail-closed when TOTP_ENCRYPTION_KEY is missing
    const { env: noTotpKeyEnv } = createEnv({ TOTP_ENCRYPTION_KEY: "" });
    const ctx = {} as ExecutionContext;
    const reg = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "user@example.com",
          password: "StrongPassword123!",
          displayName: "User",
          workspaceSlug: "user-studio",
        }),
      }),
      noTotpKeyEnv,
      ctx,
    );
    const cookie = extractCookieHeader(reg);
    const setupFail = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/2fa/setup", {
        method: "POST",
        headers: { Cookie: cookie, "X-Studio-CSRF": "1" },
      }),
      noTotpKeyEnv,
      ctx,
    );
    expect(setupFail.status).toBe(503);

    // 3. Google OAuth PKCE flow, replay rejection, and pre-account takeover prevention
    const { env } = createEnv();
    const { authUrl, state } = await createGoogleOAuthStartUrl(env, "https://studio.example.com", "//evil.com");
    expect(authUrl).toContain("code_challenge_method=S256");

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.mock-token" }), { status: 200 });
      }
      if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
        return new Response(
          JSON.stringify({
            sub: "google-sub-999",
            email: "oauth-user@example.com",
            email_verified: true,
            name: "OAuth User",
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const result = await exchangeGoogleOAuthCallback(
      env,
      "https://studio.example.com",
      "mock-auth-code",
      state,
      mockFetch,
    );
    expect(result.user.email).toBe("oauth-user@example.com");
    expect(result.redirectTo).toBe("/"); // //evil.com sanitized

    // Replaying same state MUST fail
    await expect(
      exchangeGoogleOAuthCallback(env, "https://studio.example.com", "mock-auth-code", state, mockFetch),
    ).rejects.toThrow("OAuth state invalid or expired");

    // Pre-account takeover blocked: existing password user cannot be silently linked via OAuth
    await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "victim@example.com",
          password: "StrongPassword123!",
          displayName: "Victim",
          workspaceSlug: "victim-studio",
        }),
      }),
      env,
      ctx,
    );
    const { state: state2 } = await createGoogleOAuthStartUrl(env, "https://studio.example.com", "/");
    const victimFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(JSON.stringify({ access_token: "ya29.mock-token" }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ sub: "google-sub-victim", email: "victim@example.com", email_verified: true, name: "Victim" }),
        { status: 200 },
      );
    };
    await expect(
      exchangeGoogleOAuthCallback(env, "https://studio.example.com", "code2", state2, victimFetch),
    ).rejects.toThrow("An account with this email already exists");
  });
});

describe("Studio Integration Contract v1: SSRF Guard, Trusted-Proxy HMAC & Zero-Shared-R2 Webhook Delivery", () => {
  it("blocks SSRF private/loopback/metadata/non-HTTPS URLs across integration endpoints and webhooks", async () => {
    for (const badUrl of [
      "http://host.example.com/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/internal",
      "https://192.168.1.10/hook",
      "https://[::1]/hook",
      "https://service.internal/hook",
      "https://localhost/hook",
      "https://user:pass@host.example.com/hook",
    ]) {
      expect(validateSafeOutboundHttpsUrl(badUrl).valid, `Expected SSRF block for ${badUrl}`).toBe(false);
    }
    expect(validateSafeOutboundHttpsUrl("https://host.example.com/api/webhooks/studio").valid).toBe(true);

    const { env } = createEnv();
    const ctx = {} as ExecutionContext;
    const ssrfRes = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/workspaces/demo-studio/integration", {
        method: "PUT",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "application/json" },
        body: JSON.stringify({ webhookUrl: "https://169.254.169.254/latest/meta-data" }),
      }),
      env,
      ctx,
    );
    expect(ssrfRes.status).toBe(400);
  });

  it("verifies X-Studio-Auth-* contract v1 headers and rejects wrong version or missing capability", async () => {
    const { env } = createEnv();
    const ctx = {} as ExecutionContext;
    const nowSec = Math.floor(Date.now() / 1000);
    const contextObj = {
      userId: "ext_u1",
      email: "member@host.example.com",
      workspaceSlug: "client-a",
      isPlatformAdmin: false,
      capabilities: {
        useStudio: false,
        manageMediaLibrary: true,
        overrideCloudGpu: false,
        approveMedia: false,
      },
    };
    const ctxB64 = encodeTrustedProxyContext(contextObj);
    const sig = await signTrustedProxyContext("studio-proxy-hmac-secret", ctxB64, nowSec);

    const reqNoCap = new Request("https://studio.example.com/api/v1/me", {
      headers: {
        "X-Studio-Auth-Version": "1",
        "X-Studio-Auth-Ts": String(nowSec),
        "X-Studio-Auth-Context": ctxB64,
        "X-Studio-Auth-Signature": sig,
      },
    });
    expect((await verifyTrustedProxyHeaders(reqNoCap, "studio-proxy-hmac-secret")).valid).toBe(true);
    const resNoCap = await handleApiRequest(reqNoCap, env, ctx);
    expect(resNoCap.status).toBe(401);

    const reqBadVer = new Request("https://studio.example.com/api/v1/me", {
      headers: {
        "X-Studio-Auth-Version": "99",
        "X-Studio-Auth-Ts": String(nowSec),
        "X-Studio-Auth-Context": ctxB64,
        "X-Studio-Auth-Signature": sig,
      },
    });
    expect((await verifyTrustedProxyHeaders(reqBadVer, "studio-proxy-hmac-secret")).valid).toBe(false);
  });

  it("uploads rendered MP4 to host upload ticket via HTTP PUT and sends HMAC-signed webhook (zero shared R2)", async () => {
    const { r2 } = createEnv();
    const mp4Bytes = new TextEncoder().encode("FAKE-MP4-BINARY-PAYLOAD-FOR-TEST");
    await r2.put("jobs/job_101/final.mp4", mp4Bytes, { httpMetadata: { contentType: "video/mp4" } });

    let uploadedBodyLen = 0;
    let receivedWebhookBody = "";
    let receivedWebhookSig = "";
    let receivedWebhookTs = "";

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://host.example.com/upload/ticket-123") {
        expect(init?.redirect).toBe("error");
        const buf = init?.body as ArrayBuffer;
        uploadedBodyLen = buf.byteLength;
        return new Response(JSON.stringify({ ok: true, mediaVersionId: "mv_777" }), { status: 200 });
      }
      if (url === "https://host.example.com/webhooks/studio") {
        expect(init?.redirect).toBe("error");
        receivedWebhookBody = String(init?.body ?? "");
        const h = new Headers(init?.headers);
        receivedWebhookSig = h.get("X-Studio-Webhook-Signature") ?? "";
        receivedWebhookTs = h.get("X-Studio-Webhook-Ts") ?? "";
        return new Response(JSON.stringify({ ok: true, externalMediaId: "mv_777" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await deliverMp4AndNotifyWebhook({
      sourceBucket: r2 as unknown as R2Bucket,
      mp4R2Key: "jobs/job_101/final.mp4",
      jobId: "job_101",
      workspaceSlug: "demo-studio",
      externalTaskId: "task_abc",
      fileName: "job_101.mp4",
      durationSec: 18.5,
      notes: "QC passed",
      callbackUrl: "https://host.example.com/webhooks/studio",
      webhookSecret: "my-webhook-secret",
      uploadTicket: {
        uploadUrl: "https://host.example.com/upload/ticket-123",
        method: "PUT",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
      fetchImpl: mockFetch,
    });

    expect(result.ok).toBe(true);
    expect(result.uploadedViaTicket).toBe(true);
    expect(result.externalMediaId).toBe("mv_777");
    expect(uploadedBodyLen).toBe(mp4Bytes.byteLength);

    const expectedSig = await signWebhookPayload(
      "my-webhook-secret",
      Number.parseInt(receivedWebhookTs, 10),
      receivedWebhookBody,
    );
    expect(receivedWebhookSig).toBe(expectedSig);
    const parsedPayload = JSON.parse(receivedWebhookBody) as {
      contractVersion: number;
      event: string;
      uploadedViaTicket: boolean;
      sha256: string;
    };
    expect(parsedPayload.contractVersion).toBe(1);
    expect(parsedPayload.event).toBe("render.approved");
    expect(parsedPayload.uploadedViaTicket).toBe(true);
    expect(parsedPayload.sha256).toHaveLength(64);
  });

  it("blocks public registration with 403 when ALLOW_PUBLIC_SIGNUP=false even on an empty users table", async () => {
    const { env } = createEnv({ ALLOW_PUBLIC_SIGNUP: "false" });
    const ctx = {} as ExecutionContext;
    const regRes = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "intruder@example.com",
          password: "Password123!",
          displayName: "Intruder",
        }),
      }),
      env,
      ctx,
    );
    expect(regRes.status).toBe(403);
  });
});
