import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

import { BlenderRenderContainer, RemotionRenderContainer } from "../src/cloud/containers.js";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  encodeTrustedProxyContext,
  mintRunCallbackToken,
  signTrustedProxyContext,
  STUDIO_CONTRACT_VERSION,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { isAllowedCallbackBaseUrl } from "../containers/blender/server.js";
import * as blenderServerMod from "../containers/blender/server.js";
import worker from "../src/cloud/worker.js";
import { VideoSpecSchema } from "../src/types.js";

const PROXY_SECRET = "wave3-remediation-secret-32chars!!";
const API_TOKEN = "wave3-master-token-secret-32chars";
const MIGRATIONS = [
  "migrations/0001_init.sql",
  "migrations/0002_media_intelligence.sql",
  "migrations/0003_standalone_auth_and_webhooks.sql",
  "migrations/0004_gates_lexicon_presets.sql",
  "migrations/0005_tenant_scoped_daily_attribution.sql",
];

function createTestD1(opts: { raceContactSheet?: boolean; raceVoUpdate?: boolean } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(process.cwd(), file), "utf8"));
  }
  let csRaceTriggered = false;
  let voRaceTriggered = false;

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
        if (opts.raceContactSheet && !csRaceTriggered && sql.includes("INSERT INTO render_runs")) {
          csRaceTriggered = true;
          sqlite.prepare(`UPDATE jobs SET render_status = 'rendering' WHERE job_id = ?`).run(String(args[1] ?? ""));
        }
        if (opts.raceVoUpdate && !voRaceTriggered && sql.includes("SET spec_json =")) {
          voRaceTriggered = true;
          sqlite.prepare(`UPDATE jobs SET render_status = 'queued' WHERE job_id = ?`).run("job-vo-race");
        }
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

function createMemoryR2(opts: { failDelete?: boolean } = {}) {
  const store = new Map<string, { data: Uint8Array; contentType: string }>();
  return {
    store,
    async put(key: string, value: ArrayBuffer | Uint8Array | string, meta?: { httpMetadata?: { contentType?: string } }) {
      const data =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? new Uint8Array(value)
            : new Uint8Array(value);
      store.set(key, { data, contentType: meta?.httpMetadata?.contentType ?? "application/octet-stream" });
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
      if (opts.failDelete) throw new Error("Simulated R2 delete outage");
      for (const k of Array.isArray(key) ? key : [key]) store.delete(k);
    },
  };
}

async function proxyHeaders(workspaceSlug: string): Promise<Record<string, string>> {
  const payload: TrustedProxyContext = {
    userId: `u_${workspaceSlug}`,
    email: `editor@${workspaceSlug}.test`,
    workspaceSlug,
    role: "owner",
    isPlatformAdmin: false,
    capabilities: { useStudio: true, manageMediaLibrary: true, overrideCloudGpu: true, approveMedia: true },
  };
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

function validGlb(extraBytes = 16, version = 2, declaredLength?: number): Uint8Array<ArrayBuffer> {
  const total = 12 + extraBytes;
  const buf = new ArrayBuffer(total);
  const out = new Uint8Array(buf);
  const view = new DataView(buf);
  out[0] = 0x67;
  out[1] = 0x6c;
  out[2] = 0x54;
  out[3] = 0x46;
  view.setUint32(4, version, true);
  view.setUint32(8, declaredLength ?? total, true);
  return out;
}

function createEnv(opts: {
  failDelete?: boolean;
  raceContactSheet?: boolean;
  raceVoUpdate?: boolean;
  blenderCapture?: Array<Record<string, unknown>>;
  extra?: Partial<CloudEnv>;
} = {}) {
  const db = createTestD1({ raceContactSheet: opts.raceContactSheet, raceVoUpdate: opts.raceVoUpdate });
  const r2 = createMemoryR2({ failDelete: opts.failDelete });
  const blenderStub = {
    async renderContactSheet(payload: Record<string, unknown>) {
      opts.blenderCapture?.push(payload);
      const key = `jobs/${String(payload.jobId)}/contact-sheet.png`;
      await r2.put(key, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        httpMetadata: { contentType: "image/png" },
      });
      return { ok: true, r2Key: key };
    },
    async renderBlenderScene(payload: Record<string, unknown>) {
      opts.blenderCapture?.push(payload);
      return { ok: true, r2Key: `jobs/${String(payload.jobId)}/blender/s1.mp4` };
    },
  };
  const env = {
    REELCRAFT_DB: db as unknown as D1Database,
    REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
    REELCRAFT_API_TOKEN: API_TOKEN,
    STUDIO_PROXY_SECRET: PROXY_SECRET,
    AUTH_MODES: "trusted_proxy,bearer,standalone",
    PUBLIC_ORIGIN: "https://studio.example.com",
    BLENDER_RENDERER: {
      idFromName: (name: string) => name,
      get: () => blenderStub,
    },
    ...opts.extra,
  } as unknown as CloudEnv;
  return { db, r2, env };
}

function seedBrandAndJob(
  db: ReturnType<typeof createTestD1>,
  opts: { jobId: string; clientSlug: string; modelSrc?: string; overlayModelSrc?: string; voText?: string },
) {
  const now = "2026-12-27T10:00:00.000Z";
  db.sqlite
    .prepare(`INSERT OR IGNORE INTO brand_kits (slug, name, brand_json, updated_at) VALUES (?, ?, ?, ?)`)
    .run(
      opts.clientSlug,
      opts.clientSlug,
      JSON.stringify({ slug: opts.clientSlug, name: opts.clientSlug, logoSrc: "https://example.com/logo.png" }),
      now,
    );
  const spec = VideoSpecSchema.parse({
    jobId: opts.jobId,
    client: opts.clientSlug,
    hook: { text: "Hook", durationSec: 2 },
    outro: { headline: "Outro", durationSec: 2, bgImage: "https://example.com/outro.jpg" },
    vo: { text: opts.voText ?? "Uji coba VO." },
    scenes: [
      {
        id: "s3d-1",
        type: "blender-3d",
        durationSec: 3,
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
          ...(opts.modelSrc ? { modelSrc: opts.modelSrc } : {}),
        },
      },
    ],
    overlays: opts.overlayModelSrc
      ? [
          {
            id: "ov-3d",
            kind: "pip-3d",
            startSec: 0,
            durationSec: 2,
            blender: {
              preset: "badge-3d",
              colorTransform: "AgX",
              engine: "EEVEE",
              samples: 16,
              durationSec: 2,
              fps: 30,
              width: 512,
              height: 512,
              outputKind: "mp4",
              transparentBg: true,
              modelSrc: opts.overlayModelSrc,
            },
          },
        ]
      : [],
  });
  db.sqlite
    .prepare(`INSERT INTO jobs (job_id, client_slug, spec_json, render_status, updated_at) VALUES (?, ?, ?, 'idle', ?)`)
    .run(opts.jobId, opts.clientSlug, JSON.stringify(spec), now);
  return spec;
}

describe("Wave 3 Round 2 TDD: P1 Fixes", () => {
  const prevLoopback = process.env.ALLOW_DEV_LOOPBACK;
  afterEach(() => {
    if (prevLoopback === undefined) delete process.env.ALLOW_DEV_LOOPBACK;
    else process.env.ALLOW_DEV_LOOPBACK = prevLoopback;
  });

  it("P1-1: resolves modelAssetUrl for r2:assets3d in contact-sheet, BlenderRenderContainer alarm, and overlays[].blender", async () => {
    const blenderCalls: Array<Record<string, unknown>> = [];
    const { db, r2, env } = createEnv({ blenderCapture: blenderCalls });
    const modelRef = "r2:assets3d/tenant-a/a3d_hero.glb";
    const overlayRef = "r2:assets3d/tenant-a/a3d_badge.glb";
    const spec = seedBrandAndJob(db, {
      jobId: "job-m1",
      clientSlug: "tenant-a",
      modelSrc: modelRef,
      overlayModelSrc: overlayRef,
    });
    await r2.put("assets3d/tenant-a/a3d_hero.glb", validGlb());
    await r2.put("assets3d/tenant-a/a3d_badge.glb", validGlb());

    const hdrs = await proxyHeaders("tenant-a");
    const csResp = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-m1/contact-sheet/generate", {
        method: "POST",
        headers: { ...hdrs, "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId: "s3d-1" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(csResp.status).toBe(200);
    expect(blenderCalls).toHaveLength(1);
    expect(blenderCalls[0].modelAssetUrl).toBe(
      `https://studio.example.com/media/${encodeURIComponent("assets3d/tenant-a/a3d_hero.glb")}`,
    );

    // Check RemotionRenderContainer.alarm() forwards modelAssetUrl from assetUrlMap
    const stored = new Map<string, unknown>();
    stored.set("pending_render", {
      runId: "run_m1",
      jobId: "job-m1",
      origin: "https://studio.example.com",
      specJson: JSON.stringify(spec),
      brandJson: JSON.stringify({ slug: "tenant-a", name: "tenant-a", logoSrc: "https://example.com/logo.png" }),
      assetUrlMap: {
        [modelRef]: `https://studio.example.com/media/${encodeURIComponent("assets3d/tenant-a/a3d_hero.glb")}`,
        [overlayRef]: `https://studio.example.com/media/${encodeURIComponent("assets3d/tenant-a/a3d_badge.glb")}`,
      },
      initialLogs: [],
    });
    const fakeCtx = {
      storage: {
        get: async (k: string) => stored.get(k),
        delete: async (k: string) => void stored.delete(k),
        put: async (k: string, v: unknown) => void stored.set(k, v),
      },
    };
    const remotionDo = new (RemotionRenderContainer as unknown as new (c: unknown, e: CloudEnv) => {
      renderJob: () => Promise<{ ok: boolean; r2Key: string }>;
      alarm: () => Promise<void>;
    })(fakeCtx, env);
    remotionDo.renderJob = async () => ({ ok: true, r2Key: "jobs/job-m1/out.mp4" });
    await remotionDo.alarm();

    const alarmCall = blenderCalls[1];
    expect(alarmCall?.modelAssetUrl).toBe(
      `https://studio.example.com/media/${encodeURIComponent("assets3d/tenant-a/a3d_hero.glb")}`,
    );

    // Ensure jobs.ts dispatches overlays[].blender refs into stored render_runs payload assetUrlMap
    db.sqlite
      .prepare(`INSERT OR REPLACE INTO job_gates (job_id, gate_key, status, updated_at) VALUES ('job-m1', 'vo', 'approved', '2026-12-27T10:00:00.000Z'), ('job-m1', 'contact_sheet', 'approved', '2026-12-27T10:00:00.000Z')`)
      .run();
    const renderEnv = {
      ...env,
      REMOTION_RENDERER: {
        idFromName: (n: string) => n,
        get: () => ({ enqueueRenderWorkflow: async () => undefined }),
      },
    } as unknown as CloudEnv;
    const renderResp = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-m1/render", {
        method: "POST",
        headers: { ...hdrs, "Content-Type": "application/json" },
        body: JSON.stringify({ target: "cloudflare" }),
      }),
      renderEnv,
      {} as ExecutionContext,
    );
    expect([200, 202], await renderResp.clone().text()).toContain(renderResp.status);
    const runRow = db.sqlite
      .prepare(`SELECT payload_json FROM render_runs WHERE job_id = 'job-m1' ORDER BY created_at DESC LIMIT 1`)
      .get() as { payload_json: string };
    const payloadJson = JSON.parse(runRow.payload_json) as { assetUrlMap: Record<string, string> };
    expect(payloadJson.assetUrlMap[modelRef]).toContain("/media/assets3d");
    expect(payloadJson.assetUrlMap[overlayRef]).toContain("/media/assets3d");
  });

  it("P1-2: aborts oversized multipart uploads with 413 even when Content-Length is spoofed and bounds GLTF JSON size", async () => {
    const { env, r2 } = createEnv();
    const hdrs = await proxyHeaders("tenant-a");

    // Spoofed small Content-Length with actual body > 28 MiB
    const boundary = "----wave3bound";
    const prefix = new TextEncoder().encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.glb"\r\nContent-Type: model/gltf-binary\r\n\r\n`,
    );
    const suffix = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
    const bigChunk = validGlb(28 * 1024 * 1024 + 64 * 1024);
    const body = new Uint8Array(prefix.byteLength + bigChunk.byteLength + suffix.byteLength);
    body.set(prefix, 0);
    body.set(bigChunk, prefix.byteLength);
    body.set(suffix, prefix.byteLength + bigChunk.byteLength);

    const req = new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
      method: "POST",
      headers: {
        ...hdrs,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": "100",
      },
      body,
    });
    const resp = await handleApiRequest(req, env, {} as ExecutionContext);
    expect(resp.status).toBe(413);
    expect(r2.store.size).toBe(0);

    // GLTF > 8 MiB rejected without parsing full huge JSON
    const hugeGltf = new Uint8Array(8 * 1024 * 1024 + 128);
    hugeGltf.fill(0x20);
    const gltfHeader = new TextEncoder().encode('{"asset":{"version":"2.0"},"extras":"');
    hugeGltf.set(gltfHeader, 0);
    hugeGltf.set(new TextEncoder().encode('"}'), hugeGltf.byteLength - 2);
    const form = new FormData();
    form.append("file", new File([hugeGltf], "huge.gltf", { type: "model/gltf+json" }));
    const gltfResp = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
        method: "POST",
        headers: hdrs,
        body: form,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(gltfResp.status).toBe(413);
  });

  it("P1-3: enforces strict prod callbackBaseUrl origin, rejects SSRF on /render, and blocks redirects", async () => {
    process.env.ALLOW_DEV_LOOPBACK = "false";
    expect(isAllowedCallbackBaseUrl("https://studio.example.com")).toBe(true);
    expect(isAllowedCallbackBaseUrl("https://studio.example.com/")).toBe(true);
    expect(isAllowedCallbackBaseUrl("https://studio.example.com?x=1")).toBe(false);
    expect(isAllowedCallbackBaseUrl("https://studio.example.com#frag")).toBe(false);
    expect(isAllowedCallbackBaseUrl("https://studio.example.com/api")).toBe(false);
    expect(isAllowedCallbackBaseUrl("https://user:pass@studio.example.com")).toBe(false);
    expect(isAllowedCallbackBaseUrl("http://169.254.169.254")).toBe(false);

    // Verify /render endpoint rejects SSRF callbackBaseUrl with 400
    const handler = (blenderServerMod as unknown as {
      handleBlenderRequest?: (req: IncomingMessage, res: ServerResponse) => void;
    }).handleBlenderRequest;
    expect(typeof handler).toBe("function");

    const srv = createServer((req, res) => handler!(req, res));
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const port = (srv.address() as { port: number }).port;
      const ssrfResp = await fetch(`http://127.0.0.1:${port}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runId: "r1",
          jobId: "j1",
          sceneId: "s1",
          blender: { preset: "turntable", engine: "EEVEE" },
          callbackBaseUrl: "http://169.254.169.254/latest/meta-data",
        }),
      });
      expect(ssrfResp.status).toBe(400);
    } finally {
      srv.close();
    }

    // Verify redirect: "manual" blocks 302 targets
    const redirectSrv = createServer((req, res) => {
      if (req.url === "/bounce") {
        res.writeHead(302, { Location: "/secret" });
        res.end();
        return;
      }
      res.writeHead(200);
      res.end("SECRET");
    });
    await new Promise<void>((r) => redirectSrv.listen(0, "127.0.0.1", r));
    try {
      const port = (redirectSrv.address() as { port: number }).port;
      const downloadFn = (blenderServerMod as unknown as {
        downloadToFile?: (url: string, dest: string, token?: string, origin?: string) => Promise<void>;
      }).downloadToFile;
      expect(typeof downloadFn).toBe("function");
      await expect(
        downloadFn!(
          `http://127.0.0.1:${port}/bounce`,
          "/tmp/rc-should-not-exist-redirect.bin",
          undefined,
          `http://127.0.0.1:${port}`,
        ),
      ).rejects.toThrow();
    } finally {
      redirectSrv.close();
    }
  });

  it("P1-4: scopes run-token R2 access strictly to its job & workspace tenant", async () => {
    const { db, r2, env } = createEnv();
    seedBrandAndJob(db, { jobId: "job-a", clientSlug: "tenant-a" });
    seedBrandAndJob(db, { jobId: "job-b", clientSlug: "tenant-b" });
    db.sqlite
      .prepare(
        `INSERT INTO render_runs (run_id, job_id, kind, target_provider, status, payload_json, created_at)
         VALUES ('run_a', 'job-a', 'blender', 'cloudflare', 'running', '{}', '2026-12-27T10:00:00.000Z')`,
      )
      .run();
    await r2.put("assets3d/tenant-a/a.glb", validGlb());
    await r2.put("assets3d/tenant-b/secret.glb", validGlb());
    await r2.put("jobs/job-a/out.mp4", new Uint8Array([1, 2, 3]));
    await r2.put("jobs/job-b/out.mp4", new Uint8Array([4, 5, 6]));

    const runAToken = await mintRunCallbackToken(API_TOKEN, "run_a", 600);
    const missingRunToken = await mintRunCallbackToken(API_TOKEN, "run_missing", 600);

    const denyBAsset = await handleApiRequest(
      new Request("https://studio.example.com/media/assets3d/tenant-b/secret.glb", {
        headers: { Authorization: `Bearer ${runAToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(denyBAsset.status).toBe(403);

    const denyBJob = await handleApiRequest(
      new Request("https://studio.example.com/media/jobs/job-b/out.mp4", {
        headers: { Authorization: `Bearer ${runAToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(denyBJob.status).toBe(403);

    const allowAAsset = await handleApiRequest(
      new Request("https://studio.example.com/media/assets3d/tenant-a/a.glb", {
        headers: { Authorization: `Bearer ${runAToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(allowAAsset.status).toBe(200);

    const allowAJob = await handleApiRequest(
      new Request("https://studio.example.com/media/jobs/job-a/out.mp4", {
        headers: { Authorization: `Bearer ${runAToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(allowAJob.status).toBe(200);

    const denyMissing = await handleApiRequest(
      new Request("https://studio.example.com/media/assets3d/tenant-a/a.glb", {
        headers: { Authorization: `Bearer ${missingRunToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(denyMissing.status).toBe(403);
  });
});

describe("Wave 3 Round 2 TDD: P2 Fixes", () => {
  it("P2-6: applies SQL ?q= filter before LIMIT and escapes LIKE wildcards", async () => {
    const { db, env } = createEnv();
    const hdrs = await proxyHeaders("tenant-a");
    for (let i = 0; i < 106; i += 1) {
      const ts = new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
      const name = i === 0 ? "Ancient Needle 100%" : i === 1 ? "Decoy 1000" : `Filler Model ${i}`;
      db.sqlite
        .prepare(
          `INSERT INTO workspace_3d_assets (asset_id, workspace_slug, name, format, r2_key, size_bytes, tags_json, created_at, updated_at)
           VALUES (?, 'tenant-a', ?, 'glb', ?, 128, '[]', ?, ?)`,
        )
        .run(`a3d_fill_${i}`, name, `assets3d/tenant-a/a3d_fill_${i}.glb`, ts, ts);
    }

    const resNeedle = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets?q=needle", { headers: hdrs }),
      env,
      {} as ExecutionContext,
    );
    const bodyNeedle = (await resNeedle.json()) as { assets: Array<{ assetId: string }> };
    expect(bodyNeedle.assets.map((a) => a.assetId)).toEqual(["a3d_fill_0"]);

    const resPct = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets?q=100%25", { headers: hdrs }),
      env,
      {} as ExecutionContext,
    );
    const bodyPct = (await resPct.json()) as { assets: Array<{ assetId: string }> };
    expect(bodyPct.assets.map((a) => a.assetId)).toEqual(["a3d_fill_0"]);
  });

  it("P2-7: prevents TOCTOU race in contact-sheet conditional INSERT and vo/generate conditional UPDATE", async () => {
    const hdrs = await proxyHeaders("tenant-a");

    const csCase = createEnv({ raceContactSheet: true });
    seedBrandAndJob(csCase.db, { jobId: "job-cs-race", clientSlug: "tenant-a" });
    const csRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-cs-race/contact-sheet/generate", {
        method: "POST",
        headers: { ...hdrs, "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId: "s3d-1" }),
      }),
      csCase.env,
      {} as ExecutionContext,
    );
    expect(csRes.status).toBe(409);

    const voCase = createEnv({ raceVoUpdate: true });
    seedBrandAndJob(voCase.db, { jobId: "job-vo-race", clientSlug: "tenant-a" });
    const voKey = "jobs/job-vo-race/vo-cache/";
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ audio_base64: Buffer.from("ID3dummy").toString("base64") }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    try {
      const voRes = await handleApiRequest(
        new Request("https://studio.example.com/api/jobs/job-vo-race/vo/generate", {
          method: "POST",
          headers: { ...hdrs, "Content-Type": "application/json" },
          body: JSON.stringify({ text: "Tes VO race" }),
        }),
        { ...voCase.env, ELEVENLABS_API_KEY: "test-key" } as CloudEnv,
        {} as ExecutionContext,
      );
      expect(voRes.status).toBe(409);
      void voKey;
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("P2-8: validates GLB v2 length, accepts gzip/zstd blend, dedupes PATCH tags, flags R2 delete warning, and adds headers on worker redirect", async () => {
    const hdrs = await proxyHeaders("tenant-a");
    const { env, r2 } = createEnv({ failDelete: true });

    // Reject GLB v1 or mismatched byte length
    for (const bad of [validGlb(16, 1), validGlb(16, 2, 9999)]) {
      const form = new FormData();
      form.append("file", new File([bad], "bad.glb"));
      const r = await handleApiRequest(
        new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { method: "POST", headers: hdrs, body: form }),
        env,
        {} as ExecutionContext,
      );
      expect(r.status).toBe(400);
    }

    // Accept gzip & zstd compressed .blend
    const gzipBlend = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const zstdBlend = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58, 0x00, 0x00]);
    for (const [name, bytes] of [
      ["gz.blend", gzipBlend],
      ["zst.blend", zstdBlend],
    ] as const) {
      const form = new FormData();
      form.append("file", new File([bytes], name));
      const r = await handleApiRequest(
        new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { method: "POST", headers: hdrs, body: form }),
        env,
        {} as ExecutionContext,
      );
      expect(r.status, name).toBe(201);
    }

    // Valid GLB -> PATCH dedupe tags & empty notes -> null -> DELETE with r2CleanupWarning: true
    const formOk = new FormData();
    formOk.append("file", new File([validGlb()], "ok.glb"));
    const created = (await (
      await handleApiRequest(
        new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", { method: "POST", headers: hdrs, body: formOk }),
        env,
        {} as ExecutionContext,
      )
    ).json()) as { asset: { assetId: string; r2Key: string } };
    const patchRes = await handleApiRequest(
      new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
        method: "PATCH",
        headers: { ...hdrs, "Content-Type": "application/json" },
        body: JSON.stringify({ tags: ["Hero", "hero", "PPF"], notes: "" }),
      }),
      env,
      {} as ExecutionContext,
    );
    const patched = (await patchRes.json()) as { asset: { tags: string[]; notes: string | null } };
    expect(patched.asset.tags).toEqual(["Hero", "PPF"]);
    expect(patched.asset.notes).toBeNull();

    const delRes = await handleApiRequest(
      new Request(`https://studio.example.com/api/clients/tenant-a/3d-assets/${created.asset.assetId}`, {
        method: "DELETE",
        headers: hdrs,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { ok: boolean; r2CleanupWarning?: boolean };
    expect(delBody.ok).toBe(true);
    expect(delBody.r2CleanupWarning).toBe(true);
    expect(r2.store.has(created.asset.r2Key)).toBe(true);

    // Worker redirect carries all 6 security headers
    const redirectResp = await worker.fetch(
      new Request("https://studio.example.com/"),
      { ...env, TRUSTED_PROXY_REDIRECT_URL: "https://portal.example.com/login" } as CloudEnv,
      {} as ExecutionContext,
    );
    expect(redirectResp.status).toBe(302);
    expect(redirectResp.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(redirectResp.headers.get("Strict-Transport-Security")).toBeTruthy();
    expect(redirectResp.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("R2-1: allows inspect-<fileId> run-token only for its exact asset_cache r2_key", async () => {
    const { db, r2, env } = createEnv();
    seedBrandAndJob(db, { jobId: "job-a", clientSlug: "tenant-a" });
    const ownKey = "cache/tenant-a/gdrive-file123-clip.mp4";
    const sameTenantOtherKey = "assets3d/tenant-a/a.glb";
    const sameTenantCacheOtherKey = "cache/tenant-a/gdrive-other-clip.mp4";
    const otherTenantCacheKey = "cache/tenant-b/gdrive-secret-clip.mp4";
    const otherTenant3dKey = "assets3d/tenant-b/secret.glb";
    const jobKey = "jobs/job-a/out.mp4";

    db.sqlite
      .prepare(
        `INSERT INTO asset_cache (cache_key, client_slug, source_type, source_ref, file_name, mime_type, r2_key, updated_at)
         VALUES ('gdrive:tenant-a:file123', 'tenant-a', 'gdrive', 'file123', 'clip.mp4', 'video/mp4', ?, '2026-12-27T10:00:00.000Z')`,
      )
      .run(ownKey);
    for (const key of [ownKey, sameTenantOtherKey, sameTenantCacheOtherKey, otherTenantCacheKey, otherTenant3dKey, jobKey]) {
      await r2.put(key, new Uint8Array([1, 2, 3, 4]));
    }

    const inspectToken = await mintRunCallbackToken(API_TOKEN, "inspect-file123", 600);
    const emptyInspectToken = await mintRunCallbackToken(API_TOKEN, "inspect-", 600);

    const allowOwn = await handleApiRequest(
      new Request(`https://studio.example.com/media/${encodeURIComponent(ownKey)}`, {
        headers: { Authorization: `Bearer ${inspectToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(allowOwn.status).toBe(200);

    for (const deniedKey of [sameTenantOtherKey, sameTenantCacheOtherKey, otherTenantCacheKey, otherTenant3dKey, jobKey]) {
      const resp = await handleApiRequest(
        new Request(`https://studio.example.com/media/${encodeURIComponent(deniedKey)}`, {
          headers: { Authorization: `Bearer ${inspectToken}` },
        }),
        env,
        {} as ExecutionContext,
      );
      expect(resp.status, `inspect-file123 denied for ${deniedKey}`).toBe(403);
    }

    const denyEmpty = await handleApiRequest(
      new Request(`https://studio.example.com/media/${encodeURIComponent(ownKey)}`, {
        headers: { Authorization: `Bearer ${emptyInspectToken}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(denyEmpty.status).toBe(403);
  });

  it("R2-2: accepts valid .obj with 2-byte UTF-8 character straddling the 64 KiB scan boundary", async () => {
    const { env } = createEnv();
    const hdrs = await proxyHeaders("tenant-a");

    const prefix = "# ";
    const padLen = 65535 - prefix.length;
    const objText = `${prefix}${"a".repeat(padLen)}é\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n`;
    const objBytes = new TextEncoder().encode(objText);
    expect(objBytes[65535]).toBe(0xc3);
    expect(objBytes[65536]).toBe(0xa9);

    const form = new FormData();
    form.append("file", new File([objBytes], "boundary-utf8.obj", { type: "text/plain" }));
    const res = await handleApiRequest(
      new Request("https://studio.example.com/api/clients/tenant-a/3d-assets", {
        method: "POST",
        headers: hdrs,
        body: form,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(201);
  });
});

// Keep BlenderRenderContainer reference used for typecheck clarity
void BlenderRenderContainer;
