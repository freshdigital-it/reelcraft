import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject {},
}));

import { isAllowedCallbackBaseUrl } from "../containers/blender/server.js";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  STUDIO_CONTRACT_VERSION,
  type AuthContext,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { isOwnedR2Ref } from "../src/cloud/routes/gate-artifact-helpers.js";
import { canAccessR2Key } from "../src/cloud/routes/shared.js";
import worker from "../src/cloud/worker.js";
import { VideoSpecSchema } from "../src/types.js";

const PROXY_SECRET = "wave3-test-proxy-secret-32-chars-min";
const MIGRATIONS = [
  "migrations/0001_init.sql",
  "migrations/0002_media_intelligence.sql",
  "migrations/0003_standalone_auth_and_webhooks.sql",
  "migrations/0004_gates_lexicon_presets.sql",
  "migrations/0005_tenant_scoped_daily_attribution.sql",
];

function createTestD1(opts: { failAsset3dInsert?: boolean } = {}) {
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
        if (opts.failAsset3dInsert && sql.includes("INSERT INTO workspace_3d_assets")) {
          throw new Error("Simulated D1 insert failure");
        }
        const info = sqlite.prepare(sql).run(...(args as Array<string | number | null | Uint8Array>));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return stmt;
  };
  return { sqlite, prepare: makeStmt };
}

function createMemoryR2() {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  const deletedKeys: string[] = [];
  return {
    store,
    deletedKeys,
    async put(
      key: string,
      value: ArrayBuffer | Uint8Array | string | ReadableStream,
      opts?: { httpMetadata?: { contentType?: string } },
    ) {
      const data =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? new Uint8Array(value)
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : new Uint8Array(await new Response(value).arrayBuffer());
      store.set(key, {
        data,
        contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
      });
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.data,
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
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return { size: item.data.byteLength, httpMetadata: { contentType: item.contentType } };
    },
    async delete(key: string | string[]) {
      const keys = Array.isArray(key) ? key : [key];
      for (const k of keys) {
        deletedKeys.push(k);
        store.delete(k);
      }
    },
  };
}

function createEnv(opts: { failAsset3dInsert?: boolean; dbOverride?: D1Database } = {}) {
  const db = createTestD1({ failAsset3dInsert: opts.failAsset3dInsert });
  const r2 = createMemoryR2();
  const env = {
    REELCRAFT_DB: (opts.dbOverride ?? db) as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    REELCRAFT_API_TOKEN: "master-service-token",
    STUDIO_PROXY_SECRET: PROXY_SECRET,
    AUTH_MODES: "trusted_proxy,bearer,standalone",
    PUBLIC_ORIGIN: "https://studio.example.com",
    ASSETS: {
      fetch: async () =>
        new Response("<!doctype html><html><body>Studio</body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    },
  } as unknown as CloudEnv;
  return { db, r2, env };
}

async function proxyHeaders(payload: TrustedProxyContext): Promise<Record<string, string>> {
  const encoded = encodeTrustedProxyContext(payload);
  const ts = Math.floor(Date.now() / 1000);
  const sig = await signTrustedProxyContext(PROXY_SECRET, encoded, ts);
  return {
    "X-Studio-Auth-Version": String(STUDIO_CONTRACT_VERSION),
    "X-Studio-Auth-Context": encoded,
    "X-Studio-Auth-Ts": String(ts),
    "X-Studio-Auth-Signature": sig,
  };
}

function makeEditorContext(
  workspaceSlug: string,
  caps?: Partial<TrustedProxyContext["capabilities"]>,
): TrustedProxyContext {
  return {
    userId: `u_${workspaceSlug}`,
    email: `editor@${workspaceSlug}.test`,
    workspaceSlug,
    role: "member",
    isPlatformAdmin: false,
    capabilities: {
      useStudio: true,
      manageMediaLibrary: true,
      overrideCloudGpu: false,
      approveMedia: false,
      ...caps,
    },
  };
}

function asFile(data: Uint8Array | string, name: string, type?: string): File {
  const part: BlobPart = typeof data === "string" ? data : new Uint8Array(data);
  return new File([part], name, type ? { type } : undefined);
}

function glbBytes(extra = 16): Uint8Array {
  const total = 12 + extra;
  const buf = new ArrayBuffer(total);
  const out = new Uint8Array(buf);
  const view = new DataView(buf);
  out[0] = 0x67; // g
  out[1] = 0x6c; // l
  out[2] = 0x54; // T
  out[3] = 0x46; // F
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, total, true); // exact byte length
  return out;
}

function pngBytes(): Uint8Array {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
}

function assertAllSixSecurityHeaders(resp: Response) {
  expect(resp.headers.get("Content-Security-Policy")).toBeTruthy();
  expect(resp.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(resp.headers.get("X-Frame-Options")).toBe("DENY");
  expect(resp.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
  expect(resp.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(resp.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
}

function seedJobWithStatus(db: ReturnType<typeof createTestD1>, jobId: string, clientSlug: string, status: string) {
  const now = "2026-12-27T09:00:00.000Z";
  db.sqlite
    .prepare(`INSERT OR IGNORE INTO brand_kits (slug, name, brand_json, updated_at) VALUES (?, ?, ?, ?)`)
    .run(clientSlug, clientSlug, JSON.stringify({ slug: clientSlug, name: clientSlug, logoSrc: "https://example.com/logo.png" }), now);
  const spec = VideoSpecSchema.parse({
    jobId,
    client: clientSlug,
    hook: { text: "Hook", durationSec: 2 },
    outro: { headline: "Outro", durationSec: 2 },
    vo: { text: "Halo dunia PPF." },
    scenes: [
      {
        id: "s3d-1",
        type: "blender-3d",
        durationSec: 3,
        headline: "3D Scene",
        blender: {
          preset: "turntable",
          colorTransform: "AgX",
          engine: "EEVEE",
          samples: 16,
          durationSec: 3,
          fps: 30,
          width: 1080,
          height: 1920,
          outputKind: "mp4",
          transparentBg: false,
        },
      },
    ],
  });
  db.sqlite
    .prepare(`INSERT INTO jobs (job_id, client_slug, spec_json, render_status, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(jobId, clientSlug, JSON.stringify(spec), status, now);
}

describe("Wave 3: Security Headers (6/6 incl. Permissions-Policy)", () => {
  it("applies all 6 security headers to API, health, HTML, 401/404, and unhandled 500 responses", async () => {
    const ctx = {} as ExecutionContext;
    const { env } = createEnv();

    const health = await handleApiRequest(new Request("https://studio.example.com/api/health"), env, ctx);
    expect(health.status).toBe(200);
    assertAllSixSecurityHeaders(health);

    const api200 = await handleApiRequest(
      new Request("https://studio.example.com/api/me", { headers: await proxyHeaders(makeEditorContext("tenant-a")) }),
      env,
      ctx,
    );
    expect(api200.status).toBe(200);
    assertAllSixSecurityHeaders(api200);

    const api401 = await handleApiRequest(new Request("https://studio.example.com/api/me"), env, ctx);
    expect(api401.status).toBe(401);
    assertAllSixSecurityHeaders(api401);

    const api404 = await handleApiRequest(
      new Request("https://studio.example.com/api/does-not-exist", {
        headers: await proxyHeaders(makeEditorContext("tenant-a")),
      }),
      env,
      ctx,
    );
    expect(api404.status).toBe(404);
    assertAllSixSecurityHeaders(api404);

    const htmlResp = await worker.fetch(new Request("https://studio.example.com/w/tenant-a/projects"), env, ctx);
    expect(htmlResp.status).toBe(200);
    assertAllSixSecurityHeaders(htmlResp);

    const brokenEnv = createEnv({
      dbOverride: {
        prepare() {
          throw new Error("boom");
        },
      } as unknown as D1Database,
    }).env;
    const err500 = await worker.fetch(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
        headers: await proxyHeaders(makeEditorContext("tenant-a")),
      }),
      brokenEnv,
      ctx,
    );
    expect(err500.status).toBe(500);
    assertAllSixSecurityHeaders(err500);
  });
});

describe("Wave 3: workspace_3d_assets Catalog CRUD & Security", () => {
  it("supports full CRUD for glb/blend/gltf/obj/fbx (binary+ascii) with PNG thumbnail and cleans R2 on DELETE", async () => {
    const ctx = {} as ExecutionContext;
    const { db, r2, env } = createEnv();
    const hdrs = await proxyHeaders(makeEditorContext("tenant-a"));

    const uploads: Array<{ name: string; bytes: Uint8Array; format: string; withThumb?: boolean }> = [
      { name: "bottle.glb", bytes: glbBytes(), format: "glb", withThumb: true },
      { name: "scene.blend", bytes: new TextEncoder().encode("BLENDER-v402"), format: "blend" },
      { name: "widget.gltf", bytes: new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" } })), format: "gltf" },
      { name: "mesh.obj", bytes: new TextEncoder().encode("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"), format: "obj" },
      { name: "rig-bin.fbx", bytes: new TextEncoder().encode("Kaydara FBX Binary  \0\x1a\0"), format: "fbx" },
      { name: "rig-ascii.fbx", bytes: new TextEncoder().encode("; FBX 7.4.0\nFBXHeaderExtension: {}\n"), format: "fbx" },
    ];

    const createdIds: string[] = [];
    for (const item of uploads) {
      const form = new FormData();
      form.append("file", asFile(item.bytes, item.name));
      form.append("name", `Asset ${item.name}`);
      form.append("tags", JSON.stringify(["hero", item.format]));
      form.append("notes", `Notes for ${item.name}`);
      if (item.withThumb) {
        form.append("thumbnail", asFile(pngBytes(), "thumb.png", "image/png"));
      }
      const res = await handleApiRequest(
        new Request("https://studio.example.com/api/v1/clients/tenant-a/3d-assets", {
          method: "POST",
          headers: hdrs,
          body: form,
        }),
        env,
        ctx,
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        ok: boolean;
        asset: { assetId: string; format: string; r2Key: string; downloadUrl: string; thumbnailUrl: string | null; tags: string[] };
      };
      expect(body.ok).toBe(true);
      expect(body.asset.format).toBe(item.format);
      expect(body.asset.r2Key).toMatch(new RegExp(`^assets3d/tenant-a/a3d_[a-f0-9]+\\.${item.format}$`));
      expect(r2.store.has(body.asset.r2Key)).toBe(true);
      if (item.withThumb) {
        expect(body.asset.thumbnailUrl).toBeTruthy();
        const thumbKey = body.asset.r2Key.replace(/\.glb$/, "-thumb.png");
        expect(r2.store.has(thumbKey)).toBe(true);

        // Verify model download sets Content-Disposition: attachment + nosniff
        const dlResp = await handleApiRequest(
          new Request(`https://studio.example.com${body.asset.downloadUrl}`, { headers: hdrs }),
          env,
          ctx,
        );
        expect(dlResp.status).toBe(200);
        expect(dlResp.headers.get("Content-Disposition")).toContain("attachment;");
        expect(dlResp.headers.get("X-Content-Type-Options")).toBe("nosniff");

        // Verify thumbnail renders inline (no forced attachment)
        const thumbResp = await handleApiRequest(
          new Request(`https://studio.example.com${body.asset.thumbnailUrl}`, { headers: hdrs }),
          env,
          ctx,
        );
        expect(thumbResp.status).toBe(200);
        expect(thumbResp.headers.get("Content-Disposition")).toBeNull();
        expect(thumbResp.headers.get("Content-Type")).toBe("image/png");
      }
      createdIds.push(body.asset.assetId);
    }

    // List & filter
    const listAll = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { headers: hdrs }),
      env,
      ctx,
    );
    expect(((await listAll.json()) as { assets: unknown[] }).assets).toHaveLength(6);

    const listGlb = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets?format=glb&q=bottle", { headers: hdrs }),
      env,
      ctx,
    );
    expect(((await listGlb.json()) as { assets: Array<{ assetId: string }> }).assets.map((a) => a.assetId)).toEqual([
      createdIds[0],
    ]);

    // PATCH
    const patchRes = await handleApiRequest(
      new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${createdIds[0]}`, {
        method: "PATCH",
        headers: { ...hdrs, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Serum Bottle v2", tags: ["v2", "packshot"], notes: "Updated shader" }),
      }),
      env,
      ctx,
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { asset: { name: string; tags: string[]; notes: string } };
    expect(patched.asset.name).toBe("Serum Bottle v2");
    expect(patched.asset.tags).toEqual(["v2", "packshot"]);
    expect(patched.asset.notes).toBe("Updated shader");

    // DELETE cleans D1 + model R2 + thumbnail R2
    const beforeRow = db.sqlite
      .prepare(`SELECT r2_key, thumbnail_r2_key FROM workspace_3d_assets WHERE asset_id = ?`)
      .get(createdIds[0]) as { r2_key: string; thumbnail_r2_key: string };
    const delRes = await handleApiRequest(
      new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${createdIds[0]}`, {
        method: "DELETE",
        headers: hdrs,
      }),
      env,
      ctx,
    );
    expect(delRes.status).toBe(200);
    expect(r2.store.has(beforeRow.r2_key)).toBe(false);
    expect(r2.store.has(beforeRow.thumbnail_r2_key)).toBe(false);
    const afterRow = db.sqlite
      .prepare(`SELECT asset_id FROM workspace_3d_assets WHERE asset_id = ?`)
      .get(createdIds[0]);
    expect(afterRow).toBeUndefined();
  });

  it("rejects invalid extensions, spoofed magic bytes, XSS payloads, traversal filenames, oversized files, and bad thumbnails", async () => {
    const ctx = {} as ExecutionContext;
    const { env, r2 } = createEnv();
    const hdrs = await proxyHeaders(makeEditorContext("tenant-a"));

    const badCases: Array<{ file: File; thumb?: File; expectedStatus: number }> = [
      { file: asFile("<svg></svg>", "bad.svg"), expectedStatus: 400 },
      { file: asFile("<html></html>", "bad.html"), expectedStatus: 400 },
      { file: asFile("alert(1)", "bad.js"), expectedStatus: 400 },
      { file: asFile("MZ", "bad.exe"), expectedStatus: 400 },
      { file: asFile(glbBytes(), "../evil.glb"), expectedStatus: 400 },
      { file: asFile(glbBytes(), "dir\\evil.glb"), expectedStatus: 400 },
      { file: asFile("NOT_GLTF_HEADER", "fake.glb"), expectedStatus: 400 },
      { file: asFile("NOT_BLENDER", "fake.blend"), expectedStatus: 400 },
      { file: asFile("not fbx", "fake.fbx"), expectedStatus: 400 },
      { file: asFile("{not json", "bad.gltf"), expectedStatus: 400 },
      { file: asFile(JSON.stringify([1, 2]), "array.gltf"), expectedStatus: 400 },
      { file: asFile(JSON.stringify({ nodes: [] }), "no-asset.gltf"), expectedStatus: 400 },
      { file: asFile("<script>alert(1)</script>", "xss.obj"), expectedStatus: 400 },
      { file: asFile(new Uint8Array([0x76, 0x00, 0x31]), "bin.obj"), expectedStatus: 400 },
      {
        file: asFile(glbBytes(), "valid.glb"),
        thumb: asFile("<svg onload=alert(1)></svg>", "thumb.svg", "image/svg+xml"),
        expectedStatus: 400,
      },
      {
        file: asFile(glbBytes(), "valid.glb"),
        thumb: asFile(new Uint8Array(2 * 1024 * 1024 + 1), "huge.png", "image/png"),
        expectedStatus: 413,
      },
      {
        file: asFile(glbBytes(25 * 1024 * 1024), "huge.glb"),
        expectedStatus: 413,
      },
    ];

    for (const tc of badCases) {
      const form = new FormData();
      form.append("file", tc.file);
      if (tc.thumb) form.append("thumbnail", tc.thumb);
      const res = await handleApiRequest(
        new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
          method: "POST",
          headers: hdrs,
          body: form,
        }),
        env,
        ctx,
      );
      expect(res.status, `case ${tc.file.name}/${tc.thumb?.name ?? ""}`).toBe(tc.expectedStatus);
    }
    expect(r2.store.size).toBe(0);
  });

  it("cleans up uploaded model & thumbnail from R2 when D1 INSERT fails (anti-orphan)", async () => {
    const ctx = {} as ExecutionContext;
    const { env, r2 } = createEnv({ failAsset3dInsert: true });
    const hdrs = await proxyHeaders(makeEditorContext("tenant-a"));

    const form = new FormData();
    form.append("file", asFile(glbBytes(), "orphan.glb"));
    form.append("thumbnail", asFile(pngBytes(), "thumb.png", "image/png"));

    const res = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
        method: "POST",
        headers: hdrs,
        body: form,
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).not.toContain("Simulated D1");
    expect(r2.deletedKeys.length).toBe(2);
    expect(r2.store.size).toBe(0);
  });

  it("enforces tenant isolation, canAccessR2Key traversal blocks, capabilities, 401, and requires2fa", async () => {
    const ctx = {} as ExecutionContext;
    const { env, r2 } = createEnv();
    const hdrsA = await proxyHeaders(makeEditorContext("tenant-a"));
    const hdrsB = await proxyHeaders(makeEditorContext("tenant-b"));
    const viewerA = await proxyHeaders(makeEditorContext("tenant-a", { manageMediaLibrary: false }));

    const form = new FormData();
    form.append("file", asFile(glbBytes(), "a.glb"));
    const created = (await (
      await handleApiRequest(
        new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
          method: "POST",
          headers: hdrsA,
          body: form,
        }),
        env,
        ctx,
      )
    ).json()) as { asset: { assetId: string; r2Key: string; downloadUrl: string } };

    // 401 unauth
    expect(
      (await handleApiRequest(new Request("https://studio.example.com/api/clients/tenant-a/3d-assets"), env, ctx))
        .status,
    ).toBe(401);

    // 403 viewer missing canManageMediaLibrary on mutations (GET allowed)
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { headers: viewerA }),
          env,
          ctx,
        )
      ).status,
    ).toBe(200);
    const viewerForm = new FormData();
    viewerForm.append("file", asFile(glbBytes(), "v.glb"));
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
            method: "POST",
            headers: viewerA,
            body: viewerForm,
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleApiRequest(
          new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
            method: "PATCH",
            headers: { ...viewerA, "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Nope" }),
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleApiRequest(
          new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
            method: "DELETE",
            headers: viewerA,
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);

    // 403 cross-tenant CRUD & media download
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { headers: hdrsB }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    const formB = new FormData();
    formB.append("file", asFile(glbBytes(), "b.glb"));
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
            method: "POST",
            headers: hdrsB,
            body: formB,
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleApiRequest(
          new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
            method: "PATCH",
            headers: { ...hdrsB, "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Cross" }),
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleApiRequest(
          new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
            method: "DELETE",
            headers: hdrsB,
          }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await handleApiRequest(
          new Request(`https://studio.example.com${created.asset.downloadUrl}`, { headers: hdrsB }),
          env,
          ctx,
        )
      ).status,
    ).toBe(403);

    // Direct canAccessR2Key & isOwnedR2Ref checks
    const authA: AuthContext = {
      authenticated: true,
      kind: "trusted-proxy",
      activeWorkspaceSlug: "tenant-a",
      memberships: [{ workspace_slug: "tenant-a", role: "member" } as never],
    };
    const authB: AuthContext = {
      authenticated: true,
      kind: "trusted-proxy",
      activeWorkspaceSlug: "tenant-b",
      memberships: [{ workspace_slug: "tenant-b", role: "member" } as never],
    };
    const authSuper: AuthContext = { authenticated: true, kind: "bearer", isPlatformAdmin: true };

    expect(await canAccessR2Key(env, authA, created.asset.r2Key)).toBe(true);
    expect(await canAccessR2Key(env, authB, created.asset.r2Key)).toBe(false);
    expect(await canAccessR2Key(env, authA, "assets3d/tenant-a/../tenant-b/x.glb")).toBe(false);
    expect(await canAccessR2Key(env, authA, "assets3d/tenant-a\\x.glb")).toBe(false);
    expect(await canAccessR2Key(env, authA, "assets3d/tenant-a//x.glb")).toBe(false);
    expect(await canAccessR2Key(env, authSuper, "assets3d/tenant-a/../tenant-b/x.glb")).toBe(false);
    expect(isOwnedR2Ref(created.asset.r2Key, "tenant-a", "job-1")).toBe(true);
    expect(isOwnedR2Ref(created.asset.r2Key, "tenant-b", "job-1")).toBe(false);
    expect(isOwnedR2Ref("assets3d/tenant-a/../tenant-b/x.glb", "tenant-a", "job-1")).toBe(false);
    expect(r2.store.has(created.asset.r2Key)).toBe(true);

    // 403 when standalone session has requires2fa = 1 (verified via DB session)
    const now = new Date().toISOString();
    const exp = new Date(Date.now() + 3_600_000).toISOString();
    const rawSessToken = "wave3_2fa_sess_token_123456";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawSessToken));
    const tokenHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const db = env.REELCRAFT_DB as unknown as ReturnType<typeof createTestD1>;
    db.sqlite
      .prepare(
        `INSERT INTO users (user_id, email, display_name, password_hash, totp_enabled, is_platform_admin, created_at, updated_at)
         VALUES ('u-2fa', 'twofa@tenant-a.test', '2FA User', 'hash', 1, 0, ?, ?)`,
      )
      .run(now, now);
    db.sqlite
      .prepare(
        `INSERT INTO workspace_members (workspace_slug, user_id, role, can_use_studio, can_manage_media_library, can_override_cloud_gpu, can_approve_media, created_at)
         VALUES ('tenant-a', 'u-2fa', 'owner', 1, 1, 1, 1, ?)`,
      )
      .run(now);
    db.sqlite
      .prepare(
        `INSERT INTO user_sessions (session_id, user_id, token_hash, active_workspace_slug, totp_verified, expires_at, created_at, last_seen_at)
         VALUES ('s-2fa', 'u-2fa', ?, 'tenant-a', 0, ?, ?, ?)`,
      )
      .run(tokenHash, exp, now, now);

    const twoFaResp = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
        headers: { Cookie: `rc_session=${rawSessToken}` },
      }),
      env,
      ctx,
    );
    expect(twoFaResp.status).toBe(403);
    expect(((await twoFaResp.json()) as { requires2fa?: boolean }).requires2fa).toBe(true);
  });
});

describe("Wave 3: P2 Guards (queued/active render_runs 409 & Blender loopback URL)", () => {
  const prevLoopback = process.env.ALLOW_DEV_LOOPBACK;
  afterEach(() => {
    if (prevLoopback === undefined) delete process.env.ALLOW_DEV_LOOPBACK;
    else process.env.ALLOW_DEV_LOOPBACK = prevLoopback;
  });

  it("returns 409 on vo/generate and contact-sheet/generate when job is queued or has active render_runs", async () => {
    const ctx = {} as ExecutionContext;
    const { db, env } = createEnv();
    const hdrs = await proxyHeaders(makeEditorContext("tenant-a"));

    seedJobWithStatus(db, "job-q", "tenant-a", "queued");
    seedJobWithStatus(db, "job-run", "tenant-a", "idle");
    seedJobWithStatus(db, "job-claimed", "tenant-a", "idle");
    db.sqlite
      .prepare(
        `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
         VALUES ('run_1', 'job-run', 'video', 'cloudflare', 'running', '{}', '2026-12-27T09:00:00.000Z')`,
      )
      .run();
    db.sqlite
      .prepare(
        `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
         VALUES ('run_2', 'job-claimed', 'blender', 'local-mac', 'claimed', '{}', '2026-12-27T09:00:00.000Z')`,
      )
      .run();

    for (const jobId of ["job-q", "job-run", "job-claimed"]) {
      const voRes = await handleApiRequest(
        new Request(`https://studio.example.com/api/jobs/${jobId}/vo/generate`, {
          method: "POST",
          headers: { ...hdrs, "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Updated VO" }),
        }),
        env,
        ctx,
      );
      expect(voRes.status, `vo/generate ${jobId}`).toBe(409);

      const csRes = await handleApiRequest(
        new Request(`https://studio.example.com/api/jobs/${jobId}/contact-sheet/generate`, {
          method: "POST",
          headers: { ...hdrs, "Content-Type": "application/json" },
          body: JSON.stringify({ sceneId: "s3d-1" }),
        }),
        env,
        ctx,
      );
      expect(csRes.status, `contact-sheet/generate ${jobId}`).toBe(409);
    }
  });

  it("hardens isAllowedCallbackBaseUrl against query, hash, and userinfo in loopback mode", () => {
    process.env.ALLOW_DEV_LOOPBACK = "true";
    expect(isAllowedCallbackBaseUrl("http://127.0.0.1:8787")).toBe(true);
    expect(isAllowedCallbackBaseUrl("http://localhost:8787")).toBe(true);
    expect(isAllowedCallbackBaseUrl("http://127.0.0.1:8787?q=1")).toBe(false);
    expect(isAllowedCallbackBaseUrl("http://127.0.0.1:8787#frag")).toBe(false);
    expect(isAllowedCallbackBaseUrl("http://user:pass@127.0.0.1:8787")).toBe(false);

    process.env.ALLOW_DEV_LOOPBACK = "false";
    expect(isAllowedCallbackBaseUrl("http://127.0.0.1:8787")).toBe(false);
  });
});
