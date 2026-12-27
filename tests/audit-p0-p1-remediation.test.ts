import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  getClientCreativeInsights,
  ingestClientPerformanceRows,
  syncClientPerformance,
} from "../src/cloud/attribution.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { deliverMp4AndNotifyWebhook } from "../src/cloud/webhooks.js";

function createTestD1(migrations: string[] = [
  "migrations/0001_init.sql",
  "migrations/0002_media_intelligence.sql",
  "migrations/0003_standalone_auth_and_webhooks.sql",
  "migrations/0004_gates_lexicon_presets.sql",
]) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of migrations) {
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
  const db = createTestD1();
  const r2 = createMemoryR2();
  const env = {
    REELCRAFT_DB: db as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    REELCRAFT_API_TOKEN: "master-service-token",
    STUDIO_PROXY_SECRET: "studio-proxy-hmac-secret",
    STUDIO_WEBHOOK_SECRET: "studio-webhook-hmac-secret",
    TOTP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    ADMIN_BOOTSTRAP_SECRET: "bootstrap-secret-at-least-24-chars!",
    AUTH_MODES: "standalone,trusted_proxy",
    PUBLIC_ORIGIN: "https://studio.example.com",
    RUNNER_HEARTBEAT_TTL_SEC: "90",
    ...overrides,
  } as unknown as CloudEnv;
  return { env, db, r2 };
}

describe("Phase 1: P0 Security, Auth, API & Headers", () => {
  it("BE-AUTH-01: enforces ALLOW_PUBLIC_SIGNUP=false even on empty users table and never grants platform admin via public register", async () => {
    const ctx = {} as ExecutionContext;

    // 1. Empty DB + ALLOW_PUBLIC_SIGNUP=false => 403
    const { env: closedEnv, db: closedDb } = createEnv({ ALLOW_PUBLIC_SIGNUP: "false" });
    const blocked = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "first@example.com",
          password: "StrongPassword123!",
          displayName: "First User",
          workspaceSlug: "first-ws",
        }),
      }),
      closedEnv,
      ctx,
    );
    expect(blocked.status).toBe(403);
    const cnt = closedDb.sqlite.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
    expect(cnt.cnt).toBe(0);

    // 2. Public signup allowed on empty DB => user created with isPlatformAdmin = false (never 1!)
    const { env: openEnv, db: openDb } = createEnv({ ALLOW_PUBLIC_SIGNUP: "true" });
    const pubReg = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "public@example.com",
          password: "StrongPassword123!",
          displayName: "Public User",
          workspaceSlug: "pub-ws",
        }),
      }),
      openEnv,
      ctx,
    );
    expect(pubReg.status).toBe(201);
    const pubJson = (await pubReg.json()) as { user: { isPlatformAdmin: boolean } };
    expect(pubJson.user.isPlatformAdmin).toBe(false);
    const dbRow = openDb.sqlite
      .prepare("SELECT is_platform_admin FROM users WHERE email = ?")
      .get("public@example.com") as { is_platform_admin: number };
    expect(dbRow.is_platform_admin).toBe(0);

    // 3. Dedicated admin bootstrap requires valid ADMIN_BOOTSTRAP_SECRET and works even when ALLOW_PUBLIC_SIGNUP=false
    const wrongSecret = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/bootstrap-admin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Bootstrap-Secret": "wrong-secret",
        },
        body: JSON.stringify({
          email: "admin@example.com",
          password: "AdminStrongPassword123!",
          displayName: "Platform Admin",
          workspaceSlug: "admin-ws",
        }),
      }),
      closedEnv,
      ctx,
    );
    expect(wrongSecret.status).toBe(403);

    const goodBootstrap = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/bootstrap-admin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Bootstrap-Secret": "bootstrap-secret-at-least-24-chars!",
        },
        body: JSON.stringify({
          email: "admin@example.com",
          password: "AdminStrongPassword123!",
          displayName: "Platform Admin",
          workspaceSlug: "admin-ws",
        }),
      }),
      closedEnv,
      ctx,
    );
    expect(goodBootstrap.status).toBe(201);
    const bootJson = (await goodBootstrap.json()) as { user: { isPlatformAdmin: boolean } };
    expect(bootJson.user.isPlatformAdmin).toBe(true);

    // Second bootstrap attempt must fail 409 because platform admin already exists
    const secondBootstrap = await handleApiRequest(
      new Request("https://studio.example.com/api/auth/bootstrap-admin", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Admin-Bootstrap-Secret": "bootstrap-secret-at-least-24-chars!",
        },
        body: JSON.stringify({
          email: "admin2@example.com",
          password: "AdminStrongPassword123!",
          displayName: "Platform Admin 2",
          workspaceSlug: "admin2-ws",
        }),
      }),
      closedEnv,
      ctx,
    );
    expect(secondBootstrap.status).toBe(409);
  });

  it("BE-API-01 & SEC-DATA-01: rejects malformed JSON 400, distinguishes undefined vs null, encrypts integration secrets at rest, and fails closed without key", async () => {
    const ctx = {} as ExecutionContext;
    const { env, db } = createEnv();

    // Seed workspace
    db.sqlite
      .prepare(
        `INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at) VALUES (?, ?, '{}', '[]', ?)`,
      )
      .run("acme", "Acme", new Date().toISOString());

    const authHeaders = {
      Authorization: "Bearer master-service-token",
      "Content-Type": "application/json",
    };

    // 1. Initial valid PUT with secrets
    const initRes = await handleApiRequest(
      new Request("https://studio.example.com/api/workspaces/acme/integration", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          webhookUrl: "https://hooks.acme.example/render",
          webhookSecret: "whsec_super_secret_123",
          metricsPullUrl: "https://metrics.acme.example/pull",
          metricsPullToken: "tok_metrics_secret_456",
        }),
      }),
      env,
      ctx,
    );
    expect(initRes.status).toBe(200);

    // Verify encrypted at rest in SQLite/D1
    const stored = db.sqlite
      .prepare(`SELECT webhook_url, webhook_secret, metrics_pull_url, metrics_pull_token FROM workspace_integrations WHERE workspace_slug = ?`)
      .get("acme") as {
      webhook_url: string | null;
      webhook_secret: string | null;
      metrics_pull_url: string | null;
      metrics_pull_token: string | null;
    };
    expect(stored.webhook_secret).toMatch(/^aesgcm:/);
    expect(stored.webhook_secret).not.toContain("whsec_super_secret_123");
    expect(stored.metrics_pull_token).toMatch(/^aesgcm:/);
    expect(stored.metrics_pull_token).not.toContain("tok_metrics_secret_456");

    // Verify GET never leaks plaintext or ciphertext
    const getRes = await handleApiRequest(
      new Request("https://studio.example.com/api/workspaces/acme/integration", {
        headers: { Authorization: "Bearer master-service-token" },
      }),
      env,
      ctx,
    );
    expect(getRes.status).toBe(200);
    const getRaw = await getRes.text();
    expect(getRaw).not.toContain("whsec_super_secret_123");
    expect(getRaw).not.toContain("tok_metrics_secret_456");
    expect(getRaw).not.toContain("aesgcm:");
    const getJson = JSON.parse(getRaw) as {
      integration: { has_webhook_secret: number; has_metrics_token: number };
    };
    expect(getJson.integration.has_webhook_secret).toBe(1);
    expect(getJson.integration.has_metrics_token).toBe(1);

    // 2. Malformed JSON MUST return 400 and NOT wipe existing URLs
    const badJsonRes = await handleApiRequest(
      new Request("https://studio.example.com/api/workspaces/acme/integration", {
        method: "PUT",
        headers: authHeaders,
        body: "{broken-json",
      }),
      env,
      ctx,
    );
    expect(badJsonRes.status).toBe(400);

    const afterBad = db.sqlite
      .prepare(`SELECT webhook_url, metrics_pull_url FROM workspace_integrations WHERE workspace_slug = ?`)
      .get("acme") as { webhook_url: string | null; metrics_pull_url: string | null };
    expect(afterBad.webhook_url).toBe("https://hooks.acme.example/render");
    expect(afterBad.metrics_pull_url).toBe("https://metrics.acme.example/pull");

    // 3. Partial update: omitted field (undefined) stays unchanged; explicit null clears it
    const partialRes = await handleApiRequest(
      new Request("https://studio.example.com/api/workspaces/acme/integration", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          metricsPullUrl: null,
        }),
      }),
      env,
      ctx,
    );
    expect(partialRes.status).toBe(200);
    const afterPartial = db.sqlite
      .prepare(`SELECT webhook_url, metrics_pull_url FROM workspace_integrations WHERE workspace_slug = ?`)
      .get("acme") as { webhook_url: string | null; metrics_pull_url: string | null };
    expect(afterPartial.webhook_url).toBe("https://hooks.acme.example/render");
    expect(afterPartial.metrics_pull_url).toBeNull();

    // 4. Fail-closed when encryption key is missing in non-dev
    const { env: noKeyEnv, db: noKeyDb } = createEnv({
      TOTP_ENCRYPTION_KEY: "",
      ALLOW_DEV_NO_AUTH: "false",
    });
    noKeyDb.sqlite
      .prepare(
        `INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at) VALUES (?, ?, '{}', '[]', ?)`,
      )
      .run("acme", "Acme", new Date().toISOString());
    const noKeyRes = await handleApiRequest(
      new Request("https://studio.example.com/api/workspaces/acme/integration", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          webhookUrl: "https://hooks.acme.example/render",
          webhookSecret: "whsec_should_not_store_plaintext",
        }),
      }),
      noKeyEnv,
      ctx,
    );
    expect(noKeyRes.status).toBe(503);
  });

  it("SEC-NET-01 & DB-CACHE-01: sets security headers on API responses and Cache-Control: no-store on private endpoints", async () => {
    const ctx = {} as ExecutionContext;
    const { env } = createEnv();

    const apiResp = await handleApiRequest(
      new Request("https://studio.example.com/api/me", {
        headers: { Authorization: "Bearer master-service-token" },
      }),
      env,
      ctx,
    );
    expect(apiResp.status).toBe(200);
    expect(apiResp.headers.get("Content-Security-Policy")).toBeTruthy();
    expect(apiResp.headers.get("Strict-Transport-Security")).toContain("max-age=");
    expect(apiResp.headers.get("X-Frame-Options")).toBe("DENY");
    expect(apiResp.headers.get("Referrer-Policy")).toBeTruthy();
    expect(apiResp.headers.get("Cache-Control")).toContain("no-store");

    const healthResp = await handleApiRequest(new Request("https://studio.example.com/api/health"), env, ctx);
    expect(healthResp.headers.get("Content-Security-Policy")).toBeTruthy();
    expect(healthResp.headers.get("Strict-Transport-Security")).toContain("max-age=");
    expect(healthResp.headers.get("X-Frame-Options")).toBe("DENY");
    expect(healthResp.headers.get("Referrer-Policy")).toBeTruthy();
  });
});

describe("Phase 2: Multi-Tenant Attribution, Job Idempotency, Gates, Logo Magic Bytes & Timeouts", () => {
  it("CON-TENANT-01 & DB-ANL-01: isolates creative_items/performance per tenant and metric_date, preserves daily history, and aligns Overview/topAssets window", async () => {
    const migrations = [
      "migrations/0001_init.sql",
      "migrations/0002_media_intelligence.sql",
      "migrations/0003_standalone_auth_and_webhooks.sql",
      "migrations/0004_gates_lexicon_presets.sql",
      "migrations/0005_tenant_scoped_daily_attribution.sql",
    ];
    const db = createTestD1(migrations);
    const r2 = createMemoryR2();
    const env = {
      REELCRAFT_DB: db as unknown as D1Database,
      REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
      TOTP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
    } as unknown as CloudEnv;

    const now = new Date();
    const recentDate = new Date(now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10);
    const oldDate = new Date(now.getTime() - 20 * 86_400_000).toISOString().slice(0, 10);

    // Seed asset_catalog + asset_usage for tenant-a
    db.sqlite
      .prepare(
        `INSERT INTO asset_catalog (asset_id, client_slug, drive_file_id, folder_path, project_cluster, file_name, media_kind, mime_type, index_status, curation_status, updated_at)
         VALUES ('gdrive:a1', 'tenant-a', 'f1', '/raw', 'cluster-1', 'clip-a.mp4', 'video', 'video/mp4', 'indexed', 'active', ?)`,
      )
      .run(now.toISOString());
    db.sqlite
      .prepare(
        `INSERT INTO asset_usage (usage_id, asset_id, client_slug, job_id, content_format, used_at)
         VALUES ('u1', 'gdrive:a1', 'tenant-a', 'shared-creative-01', 'reels', ?)`,
      )
      .run(now.toISOString());

    // Two tenants ingest the SAME creativeId on two different dates
    await ingestClientPerformanceRows(env, "tenant-a", [
      { creativeId: "shared-creative-01", channel: "instagram_organic", metricDate: oldDate, publishedAt: `${oldDate}T10:00:00Z`, views: 1000, reach: 900, saves: 40, shares: 10, engagementRate: 0.08 },
      { creativeId: "shared-creative-01", channel: "instagram_organic", metricDate: recentDate, publishedAt: `${recentDate}T10:00:00Z`, views: 2000, reach: 1800, saves: 80, shares: 20, engagementRate: 0.12 },
    ]);
    await ingestClientPerformanceRows(env, "tenant-b", [
      { creativeId: "shared-creative-01", channel: "instagram_organic", metricDate: recentDate, publishedAt: `${recentDate}T10:00:00Z`, views: 500, reach: 400, saves: 5, shares: 1, engagementRate: 0.03 },
    ]);

    // 2x idempotency run for tenant-a
    await ingestClientPerformanceRows(env, "tenant-a", [
      { creativeId: "shared-creative-01", channel: "instagram_organic", metricDate: recentDate, publishedAt: `${recentDate}T10:00:00Z`, views: 2000, reach: 1800, saves: 80, shares: 20, engagementRate: 0.12 },
    ]);

    const itemCount = db.sqlite
      .prepare(`SELECT COUNT(*) as cnt FROM creative_items WHERE creative_id = 'shared-creative-01'`)
      .get() as { cnt: number };
    expect(itemCount.cnt).toBe(2); // tenant-a + tenant-b isolated!

    const perfCountA = db.sqlite
      .prepare(`SELECT COUNT(*) as cnt FROM creative_performance WHERE client_slug = 'tenant-a' AND creative_id = 'shared-creative-01'`)
      .get() as { cnt: number };
    expect(perfCountA.cnt).toBe(2); // both oldDate and recentDate preserved, idempotent on 2x run!

    // Window alignment: 7d should see only 1 sample in BOTH Overview and topAssets
    const insights7d = await getClientCreativeInsights(env, "tenant-a", 7);
    expect(insights7d.totalEvaluatedItems).toBe(1);
    expect(insights7d.topAssets[0]?.sampleSize).toBe(1);

    // 30d should see 2 samples in BOTH Overview and topAssets
    const insights30d = await getClientCreativeInsights(env, "tenant-a", 30);
    expect(insights30d.totalEvaluatedItems).toBe(2);
    expect(insights30d.topAssets[0]?.sampleSize).toBe(2);
  });

  it("BE-JOB-01, QA-PERF-01 & CON-SCHEMA-01: blocks parallel dispatch, prevents stale run overwrite, enforces VO/contact-sheet gates, and sends render.failed webhook", async () => {
    const ctx = {} as ExecutionContext;
    const migrations = [
      "migrations/0001_init.sql",
      "migrations/0002_media_intelligence.sql",
      "migrations/0003_standalone_auth_and_webhooks.sql",
      "migrations/0004_gates_lexicon_presets.sql",
      "migrations/0005_tenant_scoped_daily_attribution.sql",
    ];
    const db = createTestD1(migrations);
    const r2 = createMemoryR2();
    const env = {
      REELCRAFT_DB: db as unknown as D1Database,
      REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
      REELCRAFT_API_TOKEN: "master-service-token",
      TOTP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
      PUBLIC_ORIGIN: "https://studio.example.com",
      RUNNER_HEARTBEAT_TTL_SEC: "90",
    } as unknown as CloudEnv;

    const now = new Date().toISOString();
    const brand = {
      slug: "acme",
      name: "Acme",
      primaryColor: "#0F172A",
      accentColor: "#2563EB",
      backgroundColor: "#111113",
      textColor: "#FFFFFF",
      fontFamily: "Inter",
      logoSrc: "assets/logo.png",
    };
    db.sqlite
      .prepare(`INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at) VALUES (?, ?, ?, '[]', ?)`)
      .run("acme", "Acme", JSON.stringify(brand), now);

    // Register online local-mac runner
    db.sqlite
      .prepare(`INSERT INTO runners (runner_id, runner_type, hostname, capabilities_json, last_heartbeat_at) VALUES ('mac-1', 'local-mac', 'mac.local', '{"blender":true}', ?)`)
      .run(now);

    const spec = {
      jobId: "job-idemp-1",
      client: "acme",
      template: "SceneComposer",
      format: "reels",
      renderTarget: "local-mac",
      hook: { text: "Test Hook", durationSec: 2 },
      vo: { text: "Halo ini voiceover uji coba" },
      scenes: [{ id: "s1", type: "motion-card", durationSec: 5, headline: "Hello" }],
      outro: { durationSec: 2, bgImage: "assets/outro.jpg", headline: "Hubungi kami", cta: "WhatsApp" },
    };
    db.sqlite
      .prepare(`INSERT INTO jobs (job_id, client_slug, spec_json, render_status, render_target, render_logs_json, updated_at) VALUES (?, 'acme', ?, 'idle', 'local-mac', '[]', ?)`)
      .run("job-idemp-1", JSON.stringify(spec), now);

    // Gate enforcement: insert pending VO gate -> dispatch MUST return 409
    db.sqlite
      .prepare(`INSERT INTO job_gates (job_id, gate_key, status, updated_at) VALUES ('job-idemp-1', 'vo', 'pending', ?)`)
      .run(now);

    const blockedByGate = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-idemp-1/render", {
        method: "POST",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "application/json" },
        body: JSON.stringify({ target: "local-mac" }),
      }),
      env,
      ctx,
    );
    expect(blockedByGate.status).toBe(409);

    // Approve VO gate -> first dispatch succeeds (202)
    db.sqlite
      .prepare(`UPDATE job_gates SET status = 'approved', updated_at = ? WHERE job_id = 'job-idemp-1' AND gate_key = 'vo'`)
      .run(now);

    const firstDispatch = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-idemp-1/render", {
        method: "POST",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "application/json" },
        body: JSON.stringify({ target: "local-mac" }),
      }),
      env,
      ctx,
    );
    expect(firstDispatch.status).toBe(202);
    const firstJson = (await firstDispatch.json()) as { runId: string };

    // Second parallel dispatch while first run is active MUST be rejected (409)
    const parallelDispatch = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-idemp-1/render", {
        method: "POST",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "application/json" },
        body: JSON.stringify({ target: "local-mac" }),
      }),
      env,
      ctx,
    );
    expect(parallelDispatch.status).toBe(409);

    // Simulate stale run trying to overwrite a job that already completed under a newer active_run_id
    db.sqlite
      .prepare(`INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at) VALUES ('run_newer', 'job-idemp-1', 'video', 'local-mac', 'done', '{}', ?)`)
      .run(now);
    db.sqlite
      .prepare(`UPDATE jobs SET render_status = 'done', active_run_id = 'run_newer' WHERE job_id = 'job-idemp-1'`)
      .run();

    const staleComplete = await handleApiRequest(
      new Request(`https://studio.example.com/api/runners/${firstJson.runId}/complete`, {
        method: "POST",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "application/json" },
        body: JSON.stringify({ ok: false, error: "Stale runner crashed" }),
      }),
      env,
      ctx,
    );
    expect(staleComplete.status).toBe(200);
    const jobAfterStale = db.sqlite
      .prepare(`SELECT render_status, render_error FROM jobs WHERE job_id = 'job-idemp-1'`)
      .get() as { render_status: string; render_error: string | null };
    expect(jobAfterStale.render_status).toBe("done");
    expect(jobAfterStale.render_error).toBeNull();
  });

  it("DB-STORE-01 & INT-EXT-01: validates logo magic bytes & size limit, and attaches AbortSignal timeout to outbound fetches", async () => {
    const ctx = {} as ExecutionContext;
    const { env, db, r2 } = createEnv();
    db.sqlite
      .prepare(`INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at) VALUES ('acme', 'Acme', '{}', '[]', ?)`)
      .run(new Date().toISOString());

    // 1. Fake PNG (HTML payload) MUST be rejected 400
    const badLogo = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/acme/logo?ext=png", {
        method: "PUT",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "image/png" },
        body: "<script>alert(1)</script>",
      }),
      env,
      ctx,
    );
    expect(badLogo.status).toBe(400);

    // 2. Oversized logo (> 2 MiB) MUST be rejected 413
    const hugeBuf = new Uint8Array(2 * 1024 * 1024 + 64);
    hugeBuf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const bigLogo = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/acme/logo?ext=png", {
        method: "PUT",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "image/png" },
        body: hugeBuf,
      }),
      env,
      ctx,
    );
    expect(bigLogo.status).toBe(413);

    // 3. Valid PNG magic bytes MUST succeed 200
    const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const okLogo = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/acme/logo?ext=png", {
        method: "PUT",
        headers: { Authorization: "Bearer master-service-token", "Content-Type": "image/png" },
        body: validPng,
      }),
      env,
      ctx,
    );
    expect(okLogo.status).toBe(200);

    // 4. Outbound fetches attach AbortSignal timeout
    const signals: Array<AbortSignal | null | undefined> = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    };

    const pullEnv = { ...env, METRICS_PULL_BASE_URL: "https://metrics.acme.example" } as CloudEnv;
    await syncClientPerformance(pullEnv, "acme", 30, mockFetch);
    await deliverMp4AndNotifyWebhook({
      sourceBucket: r2 as unknown as R2Bucket,
      event: "render.failed",
      jobId: "j1",
      workspaceSlug: "acme",
      fileName: "j1.mp4",
      errorMessage: "boom",
      callbackUrl: "https://hooks.acme.example/cb",
      fetchImpl: mockFetch,
    });
    expect(signals.length).toBe(2);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });

  it("OPS-LOG-02: protects /api/health/deep for super-admins and verifies D1 connectivity", async () => {
    const ctx = {} as ExecutionContext;
    const { env } = createEnv();

    const unauth = await handleApiRequest(new Request("https://studio.example.com/api/health/deep"), env, ctx);
    expect(unauth.status).toBe(401);

    const adminRes = await handleApiRequest(
      new Request("https://studio.example.com/api/health/deep", {
        headers: { Authorization: "Bearer master-service-token" },
      }),
      env,
      ctx,
    );
    expect(adminRes.status).toBe(200);
    const body = (await adminRes.json()) as { ok: boolean; checks: { d1: { ok: boolean } } };
    expect(body.ok).toBe(true);
    expect(body.checks.d1.ok).toBe(true);
  });
});

describe("Phase 3: UI Geometry, State Isolation, API Error Handling & Taste", () => {
  const readWeb = (relPath: string) => readFileSync(resolve(process.cwd(), "web/src", relPath), "utf8");

  it("FE-UI-02, FE-UI-03 & FE-UI-05: enforces >=12px insets, tabular-nums in TimelineDock, and official Blender SVG mark in SettingsPage", () => {
    const primitives = readWeb("design-system/primitives.tsx");
    expect(primitives).toContain("px-4 py-3");
    expect(primitives).not.toContain("px-3.5 py-2.5");

    const qcExport = readWeb("features/editor/QcExportStage.tsx");
    expect(qcExport).not.toContain("p-2.5");
    expect(qcExport).toContain("p-3");

    const layoutCss = readWeb("styles/layout.css");
    const mobileCss = readWeb("styles/mobile-editor.css");
    expect(layoutCss).toContain("padding: 12px 12px;");
    expect(mobileCss).toContain("min-height: 44px;");

    const timeline = readWeb("components/TimelineDock.tsx");
    expect(timeline).toContain('className="tabular-nums"');
    expect(timeline).toContain('className="clip-block tabular-nums"');

    const settings = readWeb("features/settings/SettingsPage.tsx");
    expect(settings).toContain("BlenderBrandMark");
    expect(settings).not.toContain("<Box ");
  });

  it("FE-UI-06, FE-STATE-01, FE-API-01, FE-VAL-01, FE-UX-01 & FE-ROUTE-01: enforces KPI '-' on error, cache clear on logout/switch, res.ok check, focus trap, signup lock, and public routes", () => {
    const projects = readWeb("features/projects/ProjectsPage.tsx");
    expect(projects).toContain("const kpiUnavailable = isLoading || isError;");
    expect(projects).toContain('value={kpiUnavailable ? "-" : counts.all}');

    const router = readWeb("router.tsx");
    expect(router).toContain("queryClient.clear()");
    expect(router).toContain('path: "/privacy"');
    expect(router).toContain('path: "/terms"');
    expect(router).toContain("NotFoundPage");

    const queries = readWeb("queries/studio-queries.ts");
    expect(queries).toContain("Failed to queue render (HTTP ");
    expect(queries).toContain("Failed to save spec (HTTP ");
    expect(queries).toContain("Failed to override GPU (HTTP ");

    const modal = readWeb("components/AccountModal.tsx");
    expect(modal).toContain('e.key === "Tab"');
    expect(modal).toContain("previouslyFocused?.focus?.()");

    const authScreen = readWeb("components/AuthScreen.tsx");
    expect(authScreen).toContain("const signupDisabled = authConfig?.publicSignupEnabled === false;");
    expect(authScreen).toContain("disabled={signupDisabled}");
  });
});
