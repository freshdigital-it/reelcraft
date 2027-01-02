import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  STUDIO_CONTRACT_VERSION,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";

const PROXY_SECRET = "wave4-brand-insights-secret-32ch!";
const ENCRYPTION_KEY = "wave4-encryption-key-secret-32ch!";

const MIGRATIONS = [
  "migrations/0001_init.sql",
  "migrations/0002_media_intelligence.sql",
  "migrations/0003_standalone_auth_and_webhooks.sql",
  "migrations/0004_gates_lexicon_presets.sql",
  "migrations/0005_tenant_scoped_daily_attribution.sql",
];

function createTestD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), "utf8"));
  }
  const makeStmt = (sql: string) => {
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
  };
  return {
    sqlite,
    prepare: makeStmt,
    async batch(stmts: Array<ReturnType<typeof makeStmt>>) {
      sqlite.exec("BEGIN;");
      try {
        const results = [];
        for (const s of stmts) results.push(await s.run());
        sqlite.exec("COMMIT;");
        return results;
      } catch (err) {
        sqlite.exec("ROLLBACK;");
        throw err;
      }
    },
  };
}

function createMemoryR2() {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    store,
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string,
      meta?: { httpMetadata?: { contentType?: string } },
    ) {
      const data =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? new Uint8Array(value)
            : new Uint8Array(value);
      store.set(key, {
        data,
        contentType: meta?.httpMetadata?.contentType ?? "application/octet-stream",
      });
    },
    async get(key: string) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        body: entry.data,
        size: entry.data.byteLength,
        httpMetadata: { contentType: entry.contentType },
        async arrayBuffer() {
          return entry.data.slice().buffer;
        },
        async text() {
          return new TextDecoder().decode(entry.data);
        },
      };
    },
  };
}

function createEnv(db: ReturnType<typeof createTestD1>, r2: ReturnType<typeof createMemoryR2>): CloudEnv {
  return {
    REELCRAFT_DB: db as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    STUDIO_PROXY_SECRET: PROXY_SECRET,
    AUTH_MODES: "trusted_proxy,bearer,standalone",
    REELCRAFT_AUTH_SECRET: ENCRYPTION_KEY,
    INTEGRATION_ENCRYPTION_KEY: ENCRYPTION_KEY,
  } as unknown as CloudEnv;
}

async function makeSignedHeaders(ctx: Partial<TrustedProxyContext> & { userId: string; workspaceSlug: string }) {
  const full: TrustedProxyContext = {
    userId: ctx.userId,
    email: ctx.email ?? `${ctx.userId}@example.com`,
    workspaceSlug: ctx.workspaceSlug,
    role: ctx.role ?? "owner",
    isPlatformAdmin: ctx.isPlatformAdmin ?? false,
    capabilities: ctx.capabilities ?? {
      useStudio: true,
      manageMediaLibrary: true,
      overrideCloudGpu: false,
      approveMedia: true,
    },
  };
  const encoded = encodeTrustedProxyContext(full);
  const ts = Math.floor(Date.now() / 1000);
  const sig = await signTrustedProxyContext(PROXY_SECRET, encoded, ts);
  return {
    "X-Studio-Auth-Version": String(STUDIO_CONTRACT_VERSION),
    "X-Studio-Auth-Context": encoded,
    "X-Studio-Auth-Ts": String(ts),
    "X-Studio-Auth-Signature": sig,
    "X-Studio-CSRF": "1",
  };
}

function makeMinimalPng(): Uint8Array<ArrayBuffer> {
  const bytes = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
    0x44, 0xae, 0x42, 0x60, 0x82,
  ];
  const buf = new ArrayBuffer(bytes.length);
  const out = new Uint8Array(buf);
  out.set(bytes);
  return out;
}

function callApi(env: CloudEnv, req: Request) {
  const ctx = {
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as unknown as ExecutionContext;
  return handleApiRequest(req, env, ctx);
}

describe("Wave 4 — Brand Kit Editor, Logo Upload, Integration Secrets & Insights", () => {
  it("PUT /api/clients/:slug validates malformed JSON, array body, schema errors, and RBAC", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const ownerHeaders = await makeSignedHeaders({ userId: "owner-a", workspaceSlug: "tenant-a" });

    // 1. Malformed JSON -> 400
    const badJsonRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(badJsonRes.status).toBe(400);

    // 2. Array body -> 400
    const arrRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify([{ name: "nope" }]),
      }),
    );
    expect(arrRes.status).toBe(400);

    // 3. Invalid BrandKitSchema (empty name & empty logoSrc) -> 400 with details
    const invalidRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "", logoSrc: "" }),
      }),
    );
    expect(invalidRes.status).toBe(400);
    const invalidBody = (await invalidRes.json()) as { details?: { fieldErrors?: Record<string, string[]> } };
    expect(invalidBody.details?.fieldErrors?.name).toBeDefined();
    expect(invalidBody.details?.fieldErrors?.logoSrc).toBeDefined();

    // 4. Valid update -> 200
    const okRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Tenant A Studio",
          locale: "id",
          logoSrc: "r2:brands/tenant-a/logo.png",
          primaryColor: "#112233",
          accentColor: "#445566",
          backgroundColor: "#0F172A",
          textColor: "#FFFFFF",
          whatsappCtaLabel: "Hubungi via WhatsApp",
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as { ok: boolean; brand: { slug: string; name: string } };
    expect(okBody.ok).toBe(true);
    expect(okBody.brand.slug).toBe("tenant-a");
    expect(okBody.brand.name).toBe("Tenant A Studio");

    // 5. Cross-tenant -> 403
    const crossRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-b", {
        method: "PUT",
        headers: { ...ownerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Tenant B", logoSrc: "r2:brands/tenant-b/logo.png" }),
      }),
    );
    expect(crossRes.status).toBe(403);

    // 6. Missing manageMediaLibrary capability -> 403
    const viewerHeaders = await makeSignedHeaders({
      userId: "viewer-a",
      workspaceSlug: "tenant-a",
      role: "viewer",
      capabilities: {
        useStudio: true,
        manageMediaLibrary: false,
        overrideCloudGpu: false,
        approveMedia: false,
      },
    });
    const noCapRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...viewerHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Blocked", logoSrc: "r2:brands/tenant-a/logo.png" }),
      }),
    );
    expect(noCapRes.status).toBe(403);
  });

  it("PUT /api/clients/:slug/logo accepts valid PNG, rejects SVG/HTML spoof, and rejects >2 MiB", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const headers = await makeSignedHeaders({ userId: "owner-a", workspaceSlug: "tenant-a" });

    // Valid PNG -> 200
    const pngRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a/logo", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "image/png" },
        body: makeMinimalPng(),
      }),
    );
    expect(pngRes.status).toBe(200);
    const pngBody = (await pngRes.json()) as { r2Ref: string; contentType: string };
    expect(pngBody.r2Ref).toBe("r2:brands/tenant-a/logo.png");
    expect(pngBody.contentType).toBe("image/png");
    expect(r2.store.has("brands/tenant-a/logo.png")).toBe(true);

    // SVG/HTML spoof -> 400
    const svgRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a/logo", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "image/png" },
        body: new TextEncoder().encode("<svg><script>alert(1)</script></svg>"),
      }),
    );
    expect(svgRes.status).toBe(400);

    // Oversized (> 2 MiB) -> 413
    const oversized = new Uint8Array(new ArrayBuffer(2 * 1024 * 1024 + 1));
    oversized.set(makeMinimalPng(), 0);
    const bigRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a/logo", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "image/png" },
        body: oversized,
      }),
    );
    expect(bigRes.status).toBe(413);
  });

  it("GET/PUT /api/workspaces/:slug/integration encrypts secrets, preserves on omit, clears on null", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const headers = await makeSignedHeaders({ userId: "owner-a", workspaceSlug: "tenant-a" });
    const rawSecret = "whsec_super_secret_value_123";
    const rawToken = "mp_token_super_secret_456";

    // Malformed JSON -> 400
    const badRes = await callApi(
      env,
      new Request("https://rc.test/api/workspaces/tenant-a/integration", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: "{bad",
      }),
    );
    expect(badRes.status).toBe(400);

    // Save initial URLs + secrets
    const saveRes = await callApi(
      env,
      new Request("https://rc.test/api/workspaces/tenant-a/integration", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          webhookUrl: "https://hooks.example.com/reelcraft",
          webhookSecret: rawSecret,
          metricsPullUrl: "https://metrics.example.com/pull",
          metricsPullToken: rawToken,
        }),
      }),
    );
    expect(saveRes.status).toBe(200);

    // Check DB row stores encrypted values, NEVER plaintext
    const dbRow = db.sqlite
      .prepare("SELECT webhook_secret, metrics_pull_token FROM workspace_integrations WHERE workspace_slug = ?")
      .get("tenant-a") as { webhook_secret: string | null; metrics_pull_token: string | null };
    expect(dbRow.webhook_secret).toBeTruthy();
    expect(dbRow.webhook_secret).not.toContain(rawSecret);
    expect(dbRow.metrics_pull_token).toBeTruthy();
    expect(dbRow.metrics_pull_token).not.toContain(rawToken);

    // GET never echoes plaintext secret
    const getRes1 = await callApi(
      env,
      new Request("https://rc.test/api/workspaces/tenant-a/integration", { headers }),
    );
    expect(getRes1.status).toBe(200);
    const getText1 = await getRes1.text();
    expect(getText1).not.toContain(rawSecret);
    expect(getText1).not.toContain(rawToken);
    const getJson1 = JSON.parse(getText1) as {
      integration: { has_webhook_secret: number; has_metrics_token: number };
    };
    expect(getJson1.integration.has_webhook_secret).toBe(1);
    expect(getJson1.integration.has_metrics_token).toBe(1);

    // Update URL only (omit secrets) -> existing secrets preserved
    const patchRes = await callApi(
      env,
      new Request("https://rc.test/api/workspaces/tenant-a/integration", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          webhookUrl: "https://hooks.example.com/reelcraft-v2",
        }),
      }),
    );
    expect(patchRes.status).toBe(200);
    const dbRowAfterOmit = db.sqlite
      .prepare("SELECT webhook_url, webhook_secret, metrics_pull_token FROM workspace_integrations WHERE workspace_slug = ?")
      .get("tenant-a") as { webhook_url: string; webhook_secret: string | null; metrics_pull_token: string | null };
    expect(dbRowAfterOmit.webhook_url).toBe("https://hooks.example.com/reelcraft-v2");
    expect(dbRowAfterOmit.webhook_secret).toBe(dbRow.webhook_secret);
    expect(dbRowAfterOmit.metrics_pull_token).toBe(dbRow.metrics_pull_token);

    // Clear webhookSecret explicitly with null -> removed, metricsPullToken kept
    const clearRes = await callApi(
      env,
      new Request("https://rc.test/api/workspaces/tenant-a/integration", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ webhookSecret: null }),
      }),
    );
    expect(clearRes.status).toBe(200);
    const dbRowAfterClear = db.sqlite
      .prepare("SELECT webhook_secret, metrics_pull_token FROM workspace_integrations WHERE workspace_slug = ?")
      .get("tenant-a") as { webhook_secret: string | null; metrics_pull_token: string | null };
    expect(dbRowAfterClear.webhook_secret).toBeNull();
    expect(dbRowAfterClear.metrics_pull_token).toBe(dbRow.metrics_pull_token);
  });

  it("GET /api/insights/:slug respects days=7|30|90 window and blocks cross-tenant access", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const headers = await makeSignedHeaders({ userId: "owner-a", workspaceSlug: "tenant-a" });

    const daysAgoIso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const nowIso = new Date().toISOString();

    for (const item of [
      { id: "c-recent", date: daysAgoIso(2), pattern: "numeric_proof", score: 1.5 },
      { id: "c-mid", date: daysAgoIso(20), pattern: "before_after", score: 1.2 },
      { id: "c-old", date: daysAgoIso(60), pattern: "myth_bust", score: 0.9 },
    ]) {
      db.sqlite
        .prepare(
          `INSERT INTO creative_items (creative_id, client_slug, content_format, hook_pattern, hook_visual_type, updated_at)
           VALUES (?, 'tenant-a', 'reels', ?, 'close_up_action', ?)`,
        )
        .run(item.id, item.pattern, nowIso);
      db.sqlite
        .prepare(
          `INSERT INTO creative_performance (creative_id, channel, client_slug, metric_date, relative_score, tier, synced_at)
           VALUES (?, 'instagram_organic', 'tenant-a', ?, ?, 'winning', ?)`,
        )
        .run(item.id, item.date, item.score, nowIso);
    }

    for (const [days, expectedCount] of [
      [7, 1],
      [30, 2],
      [90, 3],
    ] as const) {
      const res = await callApi(
        env,
        new Request(`https://rc.test/api/insights/tenant-a?days=${days}`, { headers }),
      );
      expect(res.status).toBe(200);
      const data = (await res.json()) as { windowDays: number; totalEvaluatedItems: number };
      expect(data.windowDays).toBe(days);
      expect(data.totalEvaluatedItems).toBe(expectedCount);
    }

    // Cross-tenant -> 403
    const crossRes = await callApi(
      env,
      new Request("https://rc.test/api/insights/tenant-b?days=30", { headers }),
    );
    expect(crossRes.status).toBe(403);
  });

  it("rejects unsafe logoSrc schemes/SSRF/cross-tenant r2: refs and invalid hex colors", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const headers = await makeSignedHeaders({ userId: "owner-a", workspaceSlug: "tenant-a" });

    for (const badLogo of [
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "file:///etc/passwd",
      "http://example.com/logo.png",
      "https://169.254.169.254/latest/meta-data",
      "https://127.0.0.1/logo.png",
      "../other/logo.png",
      "//evil.example/logo.png",
      "r2:jobs/other/logo.png",
    ]) {
      const res = await callApi(
        env,
        new Request("https://rc.test/api/clients/tenant-a", {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Tenant A", logoSrc: badLogo }),
        }),
      );
      expect(res.status, `expected ${badLogo} to be rejected`).toBe(400);
    }

    // Invalid leading-slash / whitespace-prefixed SSRF bypasses -> 400
    for (const bypassLogo of [
      " https://metadata.google.internal/x",
      "/etc/passwd",
    ]) {
      const res = await callApi(
        env,
        new Request("https://rc.test/api/clients/tenant-a", {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Tenant A", logoSrc: bypassLogo }),
        }),
      );
      expect(res.status, `expected ${JSON.stringify(bypassLogo)} to be rejected`).toBe(400);
    }

    // Cross-tenant r2:brands/tenant-b/... (incl. leading space) & /media/brands/tenant-b/... -> 403/400
    for (const crossLogo of [
      "r2:brands/tenant-b/logo.png",
      " r2:brands/tenant-b/logo.png",
      "/media/brands/tenant-b/logo.png",
    ]) {
      const crossR2Res = await callApi(
        env,
        new Request("https://rc.test/api/clients/tenant-a", {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Tenant A", logoSrc: crossLogo }),
        }),
      );
      expect([400, 403], `expected ${JSON.stringify(crossLogo)} to be blocked`).toContain(crossR2Res.status);
    }

    // Invalid hex color -> 400
    for (const badColor of ["red", "#12345", "rgb(0,0,0)"]) {
      const res = await callApi(
        env,
        new Request("https://rc.test/api/clients/tenant-a", {
          method: "PUT",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Tenant A",
            logoSrc: "r2:brands/tenant-a/logo.png",
            primaryColor: badColor,
          }),
        }),
      );
      expect(res.status, `expected color ${badColor} to be rejected`).toBe(400);
    }
  });

  it("preserves audit_rules_json when omitted on PUT and survives corrupt brand_json row on GET /api/clients", async () => {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const env = createEnv(db, r2);
    const adminHeaders = await makeSignedHeaders({
      userId: "admin-1",
      workspaceSlug: "tenant-a",
      isPlatformAdmin: true,
    });
    const now = new Date().toISOString();
    const existingRules = [
      { id: "r1", label: "No Competitor", description: "Must not show competitor logo", severity: "critical" },
    ];

    db.sqlite
      .prepare(
        `INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        "tenant-a",
        "Tenant A",
        JSON.stringify({
          slug: "tenant-a",
          name: "Tenant A",
          logoSrc: "r2:brands/tenant-a/logo.png",
          auditRules: [],
        }),
        JSON.stringify(existingRules),
        now,
      );

    // Seed a corrupt brand_json row in another slug
    db.sqlite
      .prepare(
        `INSERT INTO brand_kits (slug, name, brand_json, audit_rules_json, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run("corrupt-brand", "Broken", "{invalid-json", "[]", now);

    // GET /api/clients must NOT crash and must merge audit_rules_json even when brand_json.auditRules is []
    const getRes1 = await callApi(env, new Request("https://rc.test/api/clients", { headers: adminHeaders }));
    expect(getRes1.status).toBe(200);
    const getBody1 = (await getRes1.json()) as {
      brands: Array<{ slug: string; auditRules?: Array<{ id: string }> }>;
    };
    const tenantA1 = getBody1.brands.find((b) => b.slug === "tenant-a");
    expect(tenantA1?.auditRules?.[0]?.id).toBe("r1");
    expect(getBody1.brands.find((b) => b.slug === "corrupt-brand")).toBeUndefined();

    // PUT without auditRules key must preserve existing audit_rules_json
    const putRes = await callApi(
      env,
      new Request("https://rc.test/api/clients/tenant-a", {
        method: "PUT",
        headers: { ...adminHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Tenant A Renamed",
          logoSrc: "r2:brands/tenant-a/logo.png",
        }),
      }),
    );
    expect(putRes.status).toBe(200);
    const storedRow = db.sqlite
      .prepare("SELECT audit_rules_json FROM brand_kits WHERE slug = ?")
      .get("tenant-a") as { audit_rules_json: string };
    expect(JSON.parse(storedRow.audit_rules_json)).toEqual(existingRules);
  });
});
