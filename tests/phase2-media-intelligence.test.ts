import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  classifyHookPattern,
  computeClientPerformanceTiers,
  getAgencyPlaybook,
  getClientCreativeInsights,
  recordJobUsageAndCreativeDna,
  syncClientPerformance,
} from "../src/cloud/attribution.js";
import {
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  verifyTrustedProxyHeaders,
  verifyRunCallbackToken,
  mintRunCallbackToken,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { selectFilesToIndex } from "../src/cloud/media-indexer.js";
import { generateAutoDraftStoryboard, getClientCoverageGaps } from "../src/cloud/planning-tools.js";
import { handleJsonRpc, MCP_TOOLS } from "../src/mcp/server.js";
import { ReelCraftCloudClient } from "../src/client/cloud-client.js";
import { VideoSpecSchema } from "../src/types.js";

function toBase64Url(str: string): string {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function createSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const m1 = readFileSync(resolve(process.cwd(), "migrations/0001_init.sql"), "utf8");
  const m2 = readFileSync(resolve(process.cwd(), "migrations/0002_media_intelligence.sql"), "utf8");
  const m3 = readFileSync(resolve(process.cwd(), "migrations/0003_standalone_auth_and_webhooks.sql"), "utf8");
  const m4 = readFileSync(resolve(process.cwd(), "migrations/0004_gates_lexicon_presets.sql"), "utf8");
  const m5 = readFileSync(resolve(process.cwd(), "migrations/0005_tenant_scoped_daily_attribution.sql"), "utf8");
  sqlite.exec(m1);
  sqlite.exec(m2);
  sqlite.exec(m3);
  sqlite.exec(m4);
  sqlite.exec(m5);

  const db = {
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
  return db;
}

function createMemoryR2() {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    store,
    async put(key: string, body: ArrayBuffer | Uint8Array | ReadableStream | string, opts?: { httpMetadata?: { contentType?: string } }) {
      let bytes: Uint8Array;
      if (typeof body === "string") {
        bytes = new TextEncoder().encode(body);
      } else if (body instanceof Uint8Array) {
        bytes = body;
      } else if (body instanceof ArrayBuffer) {
        bytes = new Uint8Array(body);
      } else {
        const reader = body.getReader();
        const chunks: Uint8Array[] = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        bytes = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.byteLength;
        }
      }
      store.set(key, { data: bytes, contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream" });
    },
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return { size: item.data.byteLength, httpMetadata: { contentType: item.contentType } };
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        size: item.data.byteLength,
        httpMetadata: { contentType: item.contentType },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(item.data);
            controller.close();
          },
        }),
        async text() {
          return new TextDecoder().decode(item.data);
        },
      };
    },
  };
}

function createTestEnv(overrides: Partial<CloudEnv> = {}) {
  const db = createSqliteD1();
  const r2 = createMemoryR2();
  const queuedSyncs: unknown[] = [];

  const env = {
    REELCRAFT_DB: db as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    REELCRAFT_API_TOKEN: "master-api-token-test",
    STUDIO_PROXY_SECRET: "shared-bridge-secret-test",
    STUDIO_WEBHOOK_SECRET: "webhook-secret-test",
    AUTH_MODES: "standalone,trusted_proxy",
    PUBLIC_ORIGIN: "https://studio.example.com",
    RUNNER_HEARTBEAT_TTL_SEC: "90",
    REMOTION_RENDERER: {
      idFromName: (name: string) => name as unknown as DurableObjectId,
      get: () => ({
        enqueueDriveIndexWorkflow: async (payload: unknown) => {
          queuedSyncs.push(payload);
        },
        enqueueRenderWorkflow: async () => {},
      }),
    } as unknown as CloudEnv["REMOTION_RENDERER"],
    ...overrides,
  } as unknown as CloudEnv;

  return { env, db, r2, queuedSyncs };
}

async function makeSignedBridgeHeaders(
  secret: string,
  ctx: TrustedProxyContext,
  ts = Math.floor(Date.now() / 1000),
) {
  const ctxB64 = encodeTrustedProxyContext(ctx);
  const sig = await signTrustedProxyContext(secret, ctxB64, ts);
  return {
    "X-Studio-Auth-Version": "1",
    "X-Studio-Auth-Context": ctxB64,
    "X-Studio-Auth-Signature": sig,
    "X-Studio-Auth-Ts": String(ts),
  };
}

function seedBrandAndCatalog(db: ReturnType<typeof createSqliteD1>, slug = "demo-studio") {
  const now = new Date().toISOString();
  const brand = {
    slug,
    name: slug === "demo-studio" ? "Demo Studio" : "Client B",
    googleDriveFolderId: `folder_${slug}`,
    logoSrc: `r2:brands/${slug}/logo.png`,
    primaryColor: "#BC1F2D",
    accentColor: "#E53945",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    whatsappCtaLabel: "Konsultasi via WhatsApp",
  };
  db.sqlite
    .prepare(
      `INSERT INTO brand_kits (slug, name, google_drive_folder_id, brand_json, audit_rules_json, updated_at)
       VALUES (?, ?, ?, ?, '[]', ?)`,
    )
    .run(slug, brand.name, brand.googleDriveFolderId, JSON.stringify(brand), now);

  const insertAsset = db.sqlite.prepare(
    `INSERT INTO asset_catalog (
      asset_id, client_slug, drive_file_id, folder_path, project_cluster, file_name,
      media_kind, mime_type, drive_md5, drive_modified_time, duration_sec, width, height,
      orientation, fps, has_audio, audio_type, audio_rms_db, summary, tags_json, defects_json,
      usable_for_outro, usable_for_formats_json, proxy_r2_key, contact_sheet_r2_key,
      approved_for_ads, sensitive_flag, embargo_until, curation_status, index_status, used_count, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'indexed', ?, ?)`,
  );

  insertAsset.run(
    `gdrive:${slug}_vid1`,
    slug,
    `${slug}_vid1`,
    "BMW 320i PPF",
    "BMW 320i PPF",
    "bmw-close-up.mp4",
    "video",
    "video/mp4",
    "md5_1",
    now,
    8.5,
    1080,
    1920,
    "portrait",
    30,
    1,
    "asmr",
    -24,
    "Close-up pemasangan PPF pada kap BMW 320i tanpa blur",
    JSON.stringify(["bmw", "ppf", "close-up", "asmr"]),
    JSON.stringify([]),
    0,
    JSON.stringify(["reels", "ads"]),
    `proxies/${slug}/${slug}_vid1-480p.mp4`,
    `proxies/${slug}/${slug}_vid1-sheet.png`,
    1,
    null,
    null,
    "active",
    0,
    now,
  );

  insertAsset.run(
    `gdrive:${slug}_vid2`,
    slug,
    `${slug}_vid2`,
    "BMW 320i PPF",
    "BMW 320i PPF",
    "bmw-before-after.mp4",
    "video",
    "video/mp4",
    "md5_2",
    now,
    10.0,
    1080,
    1920,
    "portrait",
    30,
    1,
    "ambient",
    -35,
    "Transformasi before after coating gloss mobil BMW 320i",
    JSON.stringify(["bmw", "before", "after", "coating"]),
    JSON.stringify(["dark_intro"]),
    0,
    JSON.stringify(["reels"]),
    `proxies/${slug}/${slug}_vid2-480p.mp4`,
    `proxies/${slug}/${slug}_vid2-sheet.png`,
    1,
    null,
    null,
    "active",
    0,
    now,
  );

  insertAsset.run(
    `gdrive:${slug}_photo1`,
    slug,
    `${slug}_photo1`,
    "Studio Hero",
    "Studio Hero",
    "outro-clean.jpg",
    "photo",
    "image/jpeg",
    "md5_3",
    now,
    0,
    1080,
    1920,
    "portrait",
    0,
    0,
    "silent",
    null,
    "Foto hero studio bersih untuk outro CTA",
    JSON.stringify(["studio", "outro", "hero"]),
    JSON.stringify([]),
    1,
    JSON.stringify(["carousel", "feed", "outro"]),
    `proxies/${slug}/${slug}_photo1-preview.jpg`,
    `proxies/${slug}/${slug}_photo1-preview.jpg`,
    1,
    null,
    null,
    "favorite",
    0,
    now,
  );

  insertAsset.run(
    `gdrive:${slug}_rejected`,
    slug,
    `${slug}_rejected`,
    "Raw",
    "Raw",
    "shaky-plate.mp4",
    "video",
    "video/mp4",
    "md5_4",
    now,
    6.0,
    1080,
    1920,
    "portrait",
    30,
    0,
    "silent",
    null,
    "Klip goyang dengan plat nomor terlihat",
    JSON.stringify(["raw"]),
    JSON.stringify(["shaky", "blur"]),
    0,
    JSON.stringify([]),
    null,
    null,
    0,
    "license_plate",
    null,
    "rejected",
    0,
    now,
  );
}

describe("Phase 2: Trusted-Proxy Auth, Tenant Isolation & Capability Gating", () => {
  it("verifies signed X-Studio-Auth-* headers and rejects tampered/expired signatures", async () => {
    const ctx: TrustedProxyContext = {
      userId: "u_ops",
      email: "ops@example.com",
      workspaceSlug: "demo-studio",
      isPlatformAdmin: false,
      capabilities: {
        useStudio: true,
        manageMediaLibrary: true,
        overrideCloudGpu: false,
        approveMedia: true,
      },
    };
    const headers = await makeSignedBridgeHeaders("shared-bridge-secret-test", ctx);
    const req = new Request("https://studio.example.com/api/me", { headers });
    const verified = await verifyTrustedProxyHeaders(req, "shared-bridge-secret-test");
    expect(verified.valid).toBe(true);
    expect(verified.context?.workspaceSlug).toBe("demo-studio");

    const badSigReq = new Request("https://studio.example.com/api/me", {
      headers: { ...headers, "X-Studio-Auth-Signature": "tampered" },
    });
    expect((await verifyTrustedProxyHeaders(badSigReq, "shared-bridge-secret-test")).valid).toBe(false);

    const expiredHeaders = await makeSignedBridgeHeaders(
      "shared-bridge-secret-test",
      ctx,
      Math.floor(Date.now() / 1000) - 120,
    );
    const expReq = new Request("https://studio.example.com/api/me", { headers: expiredHeaders });
    expect((await verifyTrustedProxyHeaders(expReq, "shared-bridge-secret-test")).valid).toBe(false);
  });

  it("enforces tenant isolation, capability gating, and super-admin lock on Agency Playbook", async () => {
    const { env, db, r2 } = createTestEnv();
    seedBrandAndCatalog(db, "demo-studio");
    seedBrandAndCatalog(db, "other-client");
    await r2.put("proxies/other-client/secret.mp4", "secret-video", {
      httpMetadata: { contentType: "video/mp4" },
    });

    const limitedUser: TrustedProxyContext = {
      userId: "u_client",
      email: "editor@demo.example.com",
      workspaceSlug: "demo-studio",
      isPlatformAdmin: false,
      capabilities: {
        useStudio: true,
        manageMediaLibrary: false,
        overrideCloudGpu: false,
        approveMedia: false,
      },
    };
    const headers = await makeSignedBridgeHeaders("shared-bridge-secret-test", limitedUser);
    const execCtx = {} as ExecutionContext;

    // 1. /api/me returns exact RBAC flags
    const meRes = await handleApiRequest(
      new Request("https://studio.example.com/api/me", { headers }),
      env,
      execCtx,
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { isSuperAdmin: boolean; capabilities: Record<string, boolean> };
    expect(meJson.isSuperAdmin).toBe(false);
    expect(meJson.capabilities.canUseReelcraftStudio).toBe(true);
    expect(meJson.capabilities.canManageMediaLibrary).toBe(false);
    expect(meJson.capabilities.canOverrideCloudGpu).toBe(false);

    // 2. Cross-tenant catalog, insights, coverage-gaps, and media keys MUST be 403
    for (const path of [
      "/api/clients/other-client/catalog",
      "/api/insights/other-client",
      "/api/clients/other-client/coverage-gaps",
      "/media/proxies/other-client/secret.mp4",
    ]) {
      const res = await handleApiRequest(
        new Request(`https://studio.example.com${path}`, { headers }),
        env,
        execCtx,
      );
      expect(res.status, `Expected 403 for ${path}`).toBe(403);
    }

    // 3. Curation & Drive Sync require canManageMediaLibrary
    const patchRes = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/demo-studio/catalog/demo-studio_vid1", {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ approvedForAds: false }),
      }),
      env,
      execCtx,
    );
    expect(patchRes.status).toBe(403);

    // 4. Agency Playbook HARD-LOCKED to platform admin only
    const pbClientRes = await handleApiRequest(
      new Request("https://studio.example.com/api/agency/playbook", { headers }),
      env,
      execCtx,
    );
    expect(pbClientRes.status).toBe(403);

    const pbAdminRes = await handleApiRequest(
      new Request("https://studio.example.com/api/agency/playbook", {
        headers: { Authorization: "Bearer master-api-token-test" },
      }),
      env,
      execCtx,
    );
    expect(pbAdminRes.status).toBe(200);
    const pbJson = (await pbAdminRes.json()) as { scope: string };
    expect(pbJson.scope).toBe("agency_anonymized");

    // 5. Cross-tenant job & creative hijacking MUST be 403
    db.sqlite
      .prepare(
        `INSERT INTO jobs (job_id, client_slug, spec_json, render_target, updated_at)
         VALUES ('other-job-1', 'other-client', '{}', 'auto', ?)`,
      )
      .run(new Date().toISOString());
    const hijackJobRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/other-job-1/spec", {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId: "other-job-1",
          client: "demo-studio",
          template: "SceneComposer",
          scenes: [{ id: "s1", type: "footage", durationSec: 4, mediaSrc: "gdrive:demo-studio_vid1" }],
          hook: { text: "Hijack test", durationSec: 2 },
          vo: { text: "Hijack test" },
          outro: { bgImage: "gdrive:demo-studio_photo1", headline: "Demo Studio" },
        }),
      }),
      env,
      execCtx,
    );
    expect(hijackJobRes.status).toBe(403);

    // 6. Cross-tenant arbitrary Drive fileId streaming & download-stock on missing job blocked
    const streamLeak = await handleApiRequest(
      new Request("https://studio.example.com/api/assets/stream?client=demo-studio&fileId=other-client_vid1", {
        headers,
      }),
      env,
      execCtx,
    );
    expect(streamLeak.status).toBe(403);

    const stockMissing = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/nonexistent-job/download-stock", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ url: "https://images.pexels.com/a.jpg", id: "1" }),
      }),
      env,
      execCtx,
    );
    expect(stockMissing.status).toBe(404);
  });

  it("scopes idx-* run tokens strictly to proxy-upload and matching fileId", async () => {
    const { env } = createTestEnv();
    const idxToken = await mintRunCallbackToken("master-api-token-test", "idx-file123", 600);
    expect(
      (await verifyRunCallbackToken("master-api-token-test", idxToken, "/api/internal/proxy-upload", "PUT")).valid,
    ).toBe(true);
    expect(
      (await verifyRunCallbackToken("master-api-token-test", idxToken, "/api/clients/demo-studio/catalog", "GET"))
        .valid,
    ).toBe(false);

    const mismatchKey = await handleApiRequest(
      new Request(
        "https://studio.example.com/api/internal/proxy-upload?key=proxies/demo-studio/otherfile-480p.mp4",
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${idxToken}`, "Content-Type": "video/mp4" },
          body: "bytes",
        },
      ),
      env,
      {} as ExecutionContext,
    );
    expect(mismatchKey.status).toBe(403);

    const matchingKey = await handleApiRequest(
      new Request(
        "https://studio.example.com/api/internal/proxy-upload?key=proxies/demo-studio/file123-480p.mp4",
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${idxToken}`, "Content-Type": "video/mp4" },
          body: "bytes",
        },
      ),
      env,
      {} as ExecutionContext,
    );
    expect(matchingKey.status).toBe(200);
  });
});

describe("Phase 2: Incremental Indexing, Catalog, Usage Tracking & Creative DNA", () => {
  it("skips unchanged Drive files by MD5/modifiedTime unless force=true", () => {
    const driveFiles = [
      {
        id: "f1",
        name: "a.mp4",
        mimeType: "video/mp4",
        isDir: false,
        isMedia: true,
        mediaKind: "video" as const,
        md5Checksum: "aaa",
        modifiedTime: "2026-12-10T00:00:00Z",
        folderPath: "Root",
        projectCluster: "Root",
      },
      {
        id: "f2",
        name: "b.mp4",
        mimeType: "video/mp4",
        isDir: false,
        isMedia: true,
        mediaKind: "video" as const,
        md5Checksum: "bbb_new",
        modifiedTime: "2026-12-15T00:00:00Z",
        folderPath: "Root",
        projectCluster: "Root",
      },
      {
        id: "f3",
        name: "c.jpg",
        mimeType: "image/jpeg",
        isDir: false,
        isMedia: true,
        mediaKind: "photo" as const,
        md5Checksum: "ccc",
        modifiedTime: "2026-12-15T00:00:00Z",
        folderPath: "Root",
        projectCluster: "Root",
      },
    ];
    const existing = [
      { asset_id: "gdrive:f1", drive_md5: "aaa", drive_modified_time: "2026-12-10T00:00:00Z", index_status: "indexed" },
      { asset_id: "gdrive:f2", drive_md5: "bbb_old", drive_modified_time: "2026-12-10T00:00:00Z", index_status: "indexed" },
    ];
    const diff = selectFilesToIndex(driveFiles, existing, false);
    expect(diff.map((f) => f.id)).toEqual(["f2", "f3"]);
    expect(selectFilesToIndex(driveFiles, existing, true).map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
  });

  it("tracks asset usage idempotently on spec save and supports static Carousel Creative DNA", async () => {
    const { env, db } = createTestEnv();
    seedBrandAndCatalog(db, "demo-studio");

    const spec = VideoSpecSchema.parse({
      jobId: "spec-usage-1",
      client: "demo-studio",
      contentTaskId: "cu_task_100",
      template: "SceneComposer",
      scenes: [
        { id: "s1", type: "footage", durationSec: 4, mediaSrc: "gdrive:demo-studio_vid1", clipStartSec: 1 },
      ],
      hook: { text: "Kenapa cat BMW cepat baret?", durationSec: 2.5 },
      vo: { text: "Lindungi cat BMW kamu dengan PPF resmi." },
      outro: { bgImage: "gdrive:demo-studio_photo1", headline: "Demo Studio", durationSec: 3.5 },
    });

    await recordJobUsageAndCreativeDna(env, spec);
    // Re-saving same job must NOT double-count used_count
    await recordJobUsageAndCreativeDna(env, spec);

    const vidRow = db.sqlite
      .prepare(`SELECT used_count FROM asset_catalog WHERE asset_id = 'gdrive:demo-studio_vid1'`)
      .get() as { used_count: number };
    expect(vidRow.used_count).toBe(1);

    const dnaRow = db.sqlite
      .prepare(`SELECT hook_pattern, content_format FROM creative_items WHERE creative_id = 'spec-usage-1'`)
      .get() as { hook_pattern: string; content_format: string };
    expect(dnaRow.hook_pattern).toBe("problem_question");
    expect(dnaRow.content_format).toBe("reels");

    // Static Carousel Creative DNA via API
    const carouselRes = await handleApiRequest(
      new Request("https://studio.example.com/api/creatives/carousel-01", {
        method: "PUT",
        headers: {
          Authorization: "Bearer master-api-token-test",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client: "demo-studio",
          contentTaskId: "cu_carousel_01",
          contentFormat: "carousel",
          hookText: "5 alasan wajib pasang PPF sebelum keluar showroom",
          hookVisualType: "photo_hero",
          audioStyle: "none",
          assetIds: ["gdrive:demo-studio_photo1"],
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(carouselRes.status).toBe(200);

    const photoRow = db.sqlite
      .prepare(`SELECT used_count FROM asset_catalog WHERE asset_id = 'gdrive:demo-studio_photo1'`)
      .get() as { used_count: number };
    // Used once in video outro + once in static carousel = 2
    expect(photoRow.used_count).toBe(2);
  });
});

describe("Phase 2: Attribution Guardrails (n>=5), Anonymized Playbook, Coverage Gaps & Auto-Draft", () => {
  it("computes client-relative tiers, enforces n>=5 guardrail, and anonymizes Agency Playbook", async () => {
    expect(classifyHookPattern("5 alasan wajib PPF")).toBe("numeric_proof");
    expect(classifyHookPattern("Mitos salah tentang coating")).toBe("myth_bust");

    const { env, db } = createTestEnv({
      METRICS_PULL_BASE_URL: "https://metrics.example.com/api/workspaces",
      METRICS_PULL_TOKEN: "metrics-pull-token-test",
    });
    seedBrandAndCatalog(db, "demo-studio");

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            { creativeId: "c1", channel: "instagram_organic", contentFormat: "reels", caption: "5 alasan PPF", views: 50000, reach: 45000, saves: 900, shares: 300, engagementRate: 0.12 },
            { creativeId: "c2", channel: "instagram_organic", contentFormat: "reels", caption: "3 tips coating", views: 42000, reach: 38000, saves: 700, shares: 250, engagementRate: 0.1 },
            { creativeId: "c3", channel: "instagram_organic", contentFormat: "reels", caption: "7 fakta PPF", views: 38000, reach: 35000, saves: 500, shares: 180, engagementRate: 0.09 },
            { creativeId: "c4", channel: "instagram_organic", contentFormat: "reels", caption: "4 rahasia gloss", views: 30000, reach: 28000, saves: 400, shares: 100, engagementRate: 0.08 },
            { creativeId: "c5", channel: "instagram_organic", contentFormat: "reels", caption: "2 langkah rawat cat", views: 25000, reach: 22000, saves: 300, shares: 80, engagementRate: 0.07 },
            { creativeId: "c6", channel: "instagram_organic", contentFormat: "carousel", caption: "Mitos coating mobil", views: 4000, reach: 3800, saves: 10, shares: 2, engagementRate: 0.015 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const syncRes = await syncClientPerformance(env, "demo-studio", 90, mockFetch);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.synced).toBe(6);

    const insights = await getClientCreativeInsights(env, "demo-studio", 90);
    const numPattern = insights.byHookPattern.find((p) => p.key === "numeric_proof");
    const mythPattern = insights.byHookPattern.find((p) => p.key === "myth_bust");
    expect(numPattern?.sampleSize).toBe(5);
    expect(numPattern?.confidence).not.toBe("early_observation");
    expect(mythPattern?.sampleSize).toBe(1);
    expect(mythPattern?.confidence).toBe("early_observation");
    expect(insights.freshAdsAssets.length).toBeGreaterThanOrEqual(2);

    const playbook = await getAgencyPlaybook(env, 90);
    const serialized = JSON.stringify(playbook);
    expect(serialized).not.toContain("demo-studio");
    expect(serialized).not.toContain("bmw-close-up.mp4");
    expect(serialized).not.toContain("5 alasan PPF");
    expect(playbook.totalSamples).toBe(6);
  });

  it("computes coverage gaps and generates valid Auto-Draft Storyboard honoring forAds & dark_intro offset", async () => {
    const { env, db } = createTestEnv();
    seedBrandAndCatalog(db, "demo-studio");

    const gaps = await getClientCoverageGaps(env, "demo-studio");
    expect(gaps.indexedActiveAssets).toBe(3); // excludes rejected asset
    expect(gaps.shotList.length).toBeGreaterThan(0);

    const draft = await generateAutoDraftStoryboard(env, {
      client: "demo-studio",
      brief: "Pemasangan PPF BMW 320i anti baret",
      pillar: "edukasi",
      format: "reels",
      targetDurationSec: 12,
      preferUnused: true,
      forAds: true,
      excludeDefects: ["blur", "shaky"],
    });
    expect(draft.ok).toBe(true);
    expect(draft.spec.scenes?.length).toBeGreaterThanOrEqual(2);
    // Must never pick rejected asset
    const usedSrcs = (draft.spec.scenes ?? []).map((s) => s.mediaSrc);
    expect(usedSrcs).not.toContain("gdrive:demo-studio_rejected");
    // dark_intro clip automatically starts at 1.5s
    const darkIntroScene = (draft.spec.scenes ?? []).find((s) => s.mediaSrc === "gdrive:demo-studio_vid2");
    if (darkIntroScene) {
      expect(darkIntroScene.clipStartSec).toBe(1.5);
    }
  });

  it("exposes all 17 MCP tools including Phase 2 Media Intelligence & Attribution tools", async () => {
    const client = new ReelCraftCloudClient({ baseUrl: "http://127.0.0.1:8787", apiToken: "tok" });
    const listResp = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, client);
    const tools = ((listResp?.result as { tools: typeof MCP_TOOLS }).tools ?? []).map((t) => t.name);
    expect(tools.length).toBe(17);
    expect(tools).toContain("reelcraft_sync_drive");
    expect(tools).toContain("reelcraft_search_assets");
    expect(tools).toContain("reelcraft_curate_asset");
    expect(tools).toContain("reelcraft_upsert_creative_dna");
    expect(tools).toContain("reelcraft_coverage_gaps");
    expect(tools).toContain("reelcraft_creative_insights");
    expect(tools).toContain("reelcraft_agency_playbook");
    expect(tools).toContain("reelcraft_auto_draft_storyboard");
  });

  it("scores Meta Ads channels by ROAS/CPL/CTR independently", () => {
    const scored = computeClientPerformanceTiers([
      { resolvedCreativeId: "a1", channel: "meta_ads", cplIdr: 15000, ctr: 0.03 },
      { resolvedCreativeId: "a2", channel: "meta_ads", cplIdr: 30000, ctr: 0.02 },
      { resolvedCreativeId: "a3", channel: "meta_ads", cplIdr: 45000, ctr: 0.015 },
      { resolvedCreativeId: "a4", channel: "meta_ads", cplIdr: 80000, ctr: 0.01 },
    ]);
    expect(scored.find((s) => s.resolvedCreativeId === "a1")?.tier).toBe("winning");
    expect(scored.find((s) => s.resolvedCreativeId === "a4")?.tier).toBe("weak");
  });
});
