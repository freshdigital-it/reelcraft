import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  STUDIO_CONTRACT_VERSION,
  type AuthContext,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { handleStudioDomainRoutes } from "../src/cloud/routes/index.js";
import { VideoSpecSchema } from "../src/types.js";

function createTestD1(opts: { failLexiconQuery?: boolean } = {}) {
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
  const makeStmt = (sql: string) => {
    let args: unknown[] = [];
    const stmt = {
      sql,
      getArgs: () => args,
      bind(...b: unknown[]) {
        args = b;
        return stmt;
      },
      async first<T>() {
        if (opts.failLexiconQuery && sql.includes("workspace_lexicon_entries")) {
          throw new Error("Simulated D1 lexicon read failure");
        }
        const row = sqlite.prepare(sql).get(...(args as Array<string | number | null | Uint8Array>));
        return (row ?? null) as T | null;
      },
      async all<T>() {
        if (opts.failLexiconQuery && sql.includes("workspace_lexicon_entries")) {
          throw new Error("Simulated D1 lexicon read failure");
        }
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
    batchCalls: 0,
    prepare: makeStmt,
    async batch(stmts: Array<ReturnType<typeof makeStmt>>) {
      this.batchCalls += 1;
      sqlite.exec("BEGIN;");
      try {
        const results = [];
        for (const s of stmts) {
          results.push(await s.run());
        }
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
      value: ArrayBuffer | Uint8Array | string | ReadableStream,
      opts?: { httpMetadata?: { contentType?: string } },
    ) {
      let data: Uint8Array;
      if (typeof value === "string") {
        data = new TextEncoder().encode(value);
      } else if (value instanceof Uint8Array) {
        data = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        data = new Uint8Array(value);
      } else {
        const res = new Response(value);
        data = new Uint8Array(await res.arrayBuffer());
      }
      store.set(key, {
        data,
        contentType: opts?.httpMetadata?.contentType ?? "application/octet-stream",
      });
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
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return { size: item.data.byteLength, httpMetadata: { contentType: item.contentType } };
    },
  };
}

async function signProxyHeaders(secret: string, payload: TrustedProxyContext): Promise<Record<string, string>> {
  const encoded = encodeTrustedProxyContext(payload);
  const ts = Math.floor(Date.now() / 1000);
  const sig = await signTrustedProxyContext(secret, encoded, ts);
  return {
    "X-Studio-Auth-Version": String(STUDIO_CONTRACT_VERSION),
    "X-Studio-Auth-Context": encoded,
    "X-Studio-Auth-Ts": String(ts),
    "X-Studio-Auth-Signature": sig,
  };
}

function seedJob(
  db: ReturnType<typeof createTestD1>,
  opts: {
    jobId: string;
    clientSlug: string;
    withBlenderScene?: boolean;
    voText?: string;
    approvedGate?: "vo" | "contact_sheet";
    renderStatus?: string;
  },
) {
  const now = "2026-12-27T07:00:00.000Z";
  db.sqlite
    .prepare(`INSERT OR IGNORE INTO brand_kits (slug, name, brand_json, updated_at) VALUES (?, ?, ?, ?)`)
    .run(
      opts.clientSlug,
      opts.clientSlug,
      JSON.stringify({
        slug: opts.clientSlug,
        name: opts.clientSlug,
        locale: "id",
        logoSrc: "https://example.com/logo.png",
        pronunciationLexicon: { PPF: "pe pe ef" },
      }),
      now,
    );

  const spec = VideoSpecSchema.parse({
    jobId: opts.jobId,
    client: opts.clientSlug,
    hook: { text: "Test Hook", durationSec: 2 },
    outro: { headline: "Test Outro", durationSec: 2 },
    vo: { text: opts.voText ?? "Lapisan PPF tahan cat kusam mulai Rp 3 jutaan." },
    scenes: opts.withBlenderScene
      ? [
          {
            id: "s3d-hero",
            type: "blender-3d",
            durationSec: 3,
            headline: "3D Hero",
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
        ]
      : [{ id: "s1-card", type: "motion-card", durationSec: 3, headline: "Card 1" }],
  });

  db.sqlite
    .prepare(`INSERT INTO jobs (job_id, client_slug, spec_json, render_status, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(opts.jobId, opts.clientSlug, JSON.stringify(spec), opts.renderStatus ?? "idle", now);

  if (opts.approvedGate) {
    db.sqlite
      .prepare(
        `INSERT INTO job_gates (job_id, gate_key, status, artifact_r2_key, artifact_hash, reviewer_user_id, reviewer_email, note, decided_at, updated_at)
         VALUES (?, ?, 'approved', 'old/key', 'oldhash123', 'rev-1', 'reviewer@example.com', 'looks good', ?, ?)`,
      )
      .run(opts.jobId, opts.approvedGate, now, now);
  }
}

describe("P0-3 & QA Remediation: Gate 1 VO & Gate 2 Contact Sheet", () => {
  const proxySecret = "p0-test-proxy-hmac-secret-32chars!";
  let ttsCalls: Array<{ path: string; body: Record<string, unknown>; apiKey: string | undefined }> = [];
  let ttsMode: "ok" | "bad-base64" | "empty-audio" | "http-error" = "ok";
  let ttsBaseUrl = "";
  let ttsServer: ReturnType<typeof createServer>;

  beforeAll(async () => {
    ttsServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      ttsCalls.push({ path: req.url ?? "", body, apiKey: req.headers["xi-api-key"] as string | undefined });

      if (ttsMode === "http-error") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "SECRET_UPSTREAM_STACK_TRACE_TOKEN_XYZ" }));
        return;
      }
      if (ttsMode === "bad-base64") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ audio_base64: "%%%NOT-BASE64%%%", alignment: { characters: ["a"] } }));
        return;
      }
      if (ttsMode === "empty-audio") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            audio_base64: "",
            alignment: {
              characters: ["a"],
              character_start_times_seconds: [0],
              character_end_times_seconds: [0.1],
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          audio_base64: Buffer.from("ID3-fake-mp3-digital-twin-bytes").toString("base64"),
          alignment: {
            characters: ["o", "k"],
            character_start_times_seconds: [0, 0.1],
            character_end_times_seconds: [0.1, 0.2],
          },
        }),
      );
    });
    await new Promise<void>((resolveListen) => ttsServer.listen(0, "127.0.0.1", () => resolveListen()));
    const addr = ttsServer.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind Digital Twin TTS server");
    ttsBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => ttsServer.close(() => resolveClose()));
  });

  function createEnv(overrides: Partial<CloudEnv> = {}, dbOpts: { failLexiconQuery?: boolean } = {}) {
    const db = createTestD1(dbOpts);
    const r2 = createMemoryR2();
    const env = {
      REELCRAFT_DB: db as unknown as D1Database,
      REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
      REELCRAFT_API_TOKEN: "master-token-for-run-signing",
      STUDIO_PROXY_SECRET: proxySecret,
      AUTH_MODES: "trusted_proxy",
      ALLOW_DEV_NO_AUTH: "true",
      PUBLIC_ORIGIN: "https://studio.example.com",
      ELEVENLABS_API_KEY: "test-eleven-key",
      ELEVENLABS_API_BASE: ttsBaseUrl,
      ...overrides,
    } as unknown as CloudEnv;
    return { env, db, r2 };
  }

  async function editorHeaders(workspaceSlug = "acme-studio") {
    return {
      ...(await signProxyHeaders(proxySecret, {
        userId: "u-editor",
        email: "editor@acme.test",
        workspaceSlug,
        isPlatformAdmin: false,
        capabilities: { useStudio: true, manageMediaLibrary: false, overrideCloudGpu: false, approveMedia: false },
      })),
      "Content-Type": "application/json",
    };
  }

  it("applies lexicon + vo-normalizer, hits R2 cache, preserves approved gate on identical hash (P1-1), and resets on new hash", async () => {
    ttsMode = "ok";
    ttsCalls = [];
    const { env, db, r2 } = createEnv();
    seedJob(db, {
      jobId: "job-vo-1",
      clientSlug: "acme-studio",
      approvedGate: "vo",
      voText: "Perlindungan Hyrox PPF menahan cat kusam mulai Rp 3 jutaan.",
    });
    db.sqlite
      .prepare(
        `INSERT INTO workspace_lexicon_entries (id, workspace_slug, term, spoken, language_code, created_at, updated_at)
         VALUES ('lex-1', 'acme-studio', 'Hyrox', 'Hai Roks', 'id-ID', '2026-12-27T07:00:00Z', '2026-12-27T07:00:00Z')`,
      )
      .run();
    const headers = await editorHeaders();

    const res1 = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/jobs/job-vo-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "Perlindungan Hyrox PPF menahan cat kusam mulai Rp 3 jutaan.",
          voiceId: "voice-test-1",
          languageCode: "id",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as {
      cached: boolean;
      appliedLexiconCount: number;
      artifactR2Key: string;
      artifactHash: string;
      gate: { status: string; reviewerEmail: string | null; decidedAt: string | null };
    };
    expect(data1.cached).toBe(false);
    expect(data1.appliedLexiconCount).toBe(2);
    expect(data1.gate.status).toBe("in_review");
    expect(data1.gate.reviewerEmail).toBeNull();
    expect(r2.store.has(data1.artifactR2Key)).toBe(true);
    expect(db.batchCalls).toBeGreaterThanOrEqual(1);

    const sentText = String(ttsCalls[0].body.text);
    expect(sentText).toContain("Hai Roks");
    expect(sentText).toContain("pe pe ef");
    expect(sentText).toContain("cet");
    expect(sentText).toContain("tiga jutaan rupiah");

    // P1-1: approve gate on exact artifact_hash, then repeat generate -> cache hit MUST preserve approved gate!
    db.sqlite
      .prepare(
        `UPDATE job_gates SET status = 'approved', reviewer_user_id = 'boss-1', reviewer_email = 'boss@acme.test', note = 'ok sip', decided_at = '2026-12-27T07:10:00Z'
         WHERE job_id = 'job-vo-1' AND gate_key = 'vo'`,
      )
      .run();

    const res2 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-vo-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "Perlindungan Hyrox PPF menahan cat kusam mulai Rp 3 jutaan.",
          voiceId: "voice-test-1",
          languageCode: "id",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as {
      cached: boolean;
      artifactHash: string;
      gate: { status: string; reviewerEmail: string | null; note: string | null; decidedAt: string | null };
    };
    expect(data2.cached).toBe(true);
    expect(data2.artifactHash).toBe(data1.artifactHash);
    expect(data2.gate.status).toBe("approved");
    expect(data2.gate.reviewerEmail).toBe("boss@acme.test");
    expect(data2.gate.note).toBe("ok sip");
    expect(ttsCalls).toHaveLength(1);

    // Changing lexicon => new hash => re-synth & reset approved -> in_review
    db.sqlite.prepare(`UPDATE workspace_lexicon_entries SET spoken = 'Ha-i Roks' WHERE id = 'lex-1'`).run();
    const res3 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-vo-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "Perlindungan Hyrox PPF menahan cat kusam mulai Rp 3 jutaan.",
          voiceId: "voice-test-1",
          languageCode: "id",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res3.status).toBe(200);
    const data3 = (await res3.json()) as { cached: boolean; artifactHash: string; gate: { status: string; reviewerEmail: string | null } };
    expect(data3.cached).toBe(false);
    expect(data3.artifactHash).not.toBe(data1.artifactHash);
    expect(data3.gate.status).toBe("in_review");
    expect(data3.gate.reviewerEmail).toBeNull();
    expect(ttsCalls).toHaveLength(2);
  });

  it("P1-2: rejects conflicting text + sceneBeats with 400 and uses sceneBeats cleanly when solo", async () => {
    ttsMode = "ok";
    ttsCalls = [];
    const { env, db } = createEnv();
    seedJob(db, { jobId: "job-vo-conflict", clientSlug: "acme-studio", voText: "Old text" });
    const headers = await editorHeaders();

    const conflictRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-vo-conflict/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: "Teks utama berbeda",
          sceneBeats: [{ sceneId: "s1-card", voText: "Narasi scene satu" }],
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(conflictRes.status).toBe(400);
    expect(((await conflictRes.json()) as { code: string }).code).toBe("CONFLICTING_VO_SOURCE");
    expect(ttsCalls).toHaveLength(0);

    const beatsOnlyRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-vo-conflict/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({
          sceneBeats: [{ sceneId: "s1-card", voText: "Narasi scene satu PPF" }],
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(beatsOnlyRes.status).toBe(200);
    const beatData = (await beatsOnlyRes.json()) as { appliedLexiconCount: number; ttsTextPreview: string };
    expect(beatData.appliedLexiconCount).toBe(1);
    expect(beatData.ttsTextPreview).toContain("pe pe ef");
    expect(ttsCalls).toHaveLength(1);
    expect(String(ttsCalls[0].body.text)).toContain("Narasi scene satu");
  });

  it("P1-3, P1-4, P1-5, P1-8, P1-9, P2-render-lock: handles malformed base64, empty audio (no orphan align), D1 lexicon error 503, SSRF guard, redacted upstream errors, and 409 while rendering", async () => {
    const headers = await editorHeaders();

    // P1-3: invalid audio_base64 => 502 (not 500)
    ttsMode = "bad-base64";
    const { env: e3, db: db3, r2: r2_3 } = createEnv();
    seedJob(db3, { jobId: "job-b64", clientSlug: "acme-studio" });
    const resB64 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-b64/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji base64" }) }),
      e3,
      {} as ExecutionContext,
    );
    expect(resB64.status).toBe(502);
    expect(((await resB64.json()) as { code: string }).code).toBe("VO_PROVIDER_ERROR");
    expect(r2_3.store.size).toBe(0);

    // P1-4: empty audio => 502 and NO orphan alignment JSON in R2
    ttsMode = "empty-audio";
    const { env: e4, db: db4, r2: r2_4 } = createEnv();
    seedJob(db4, { jobId: "job-empty", clientSlug: "acme-studio" });
    const resEmpty = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-empty/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji kosong" }) }),
      e4,
      {} as ExecutionContext,
    );
    expect(resEmpty.status).toBe(502);
    expect(r2_4.store.size).toBe(0);

    // P1-5: D1 lexicon query failure => fail-closed 503
    ttsMode = "ok";
    const { env: e5, db: db5 } = createEnv({}, { failLexiconQuery: true });
    seedJob(db5, { jobId: "job-lexerr", clientSlug: "acme-studio" });
    const resLex = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-lexerr/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji lexicon gagal" }) }),
      e5,
      {} as ExecutionContext,
    );
    expect(resLex.status).toBe(503);
    expect(((await resLex.json()) as { code: string }).code).toBe("LEXICON_READ_ERROR");

    // P1-8: loopback ELEVENLABS_API_BASE rejected when ALLOW_DEV_NO_AUTH !== "true" + path/query rejected
    const { env: e8a, db: db8a } = createEnv({ ALLOW_DEV_NO_AUTH: "false" });
    seedJob(db8a, { jobId: "job-ssrf1", clientSlug: "acme-studio" });
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/jobs/job-ssrf1/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji SSRF loopback" }) }),
          e8a,
          {} as ExecutionContext,
        )
      ).status,
    ).toBe(503);

    const { env: e8b, db: db8b } = createEnv({ ELEVENLABS_API_BASE: "https://169.254.169.254/latest?x=1" });
    seedJob(db8b, { jobId: "job-ssrf2", clientSlug: "acme-studio" });
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/jobs/job-ssrf2/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji SSRF metadata" }) }),
          e8b,
          {} as ExecutionContext,
        )
      ).status,
    ).toBe(503);

    // P1-9: upstream error body must NOT leak to client
    ttsMode = "http-error";
    const { env: e9, db: db9 } = createEnv();
    seedJob(db9, { jobId: "job-redact", clientSlug: "acme-studio" });
    const resRedact = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-redact/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Uji redact" }) }),
      e9,
      {} as ExecutionContext,
    );
    expect(resRedact.status).toBe(502);
    const redactText = await resRedact.text();
    expect(redactText).not.toContain("SECRET_UPSTREAM_STACK_TRACE_TOKEN_XYZ");
    expect(redactText).toContain("HTTP 401");

    // P2: 409 when job is actively rendering
    ttsMode = "ok";
    const { env: eBusy, db: dbBusy } = createEnv();
    seedJob(dbBusy, { jobId: "job-busy", clientSlug: "acme-studio", renderStatus: "rendering" });
    const resBusy = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-busy/vo/generate", { method: "POST", headers, body: JSON.stringify({ text: "Sedang render" }) }),
      eBusy,
      {} as ExecutionContext,
    );
    expect(resBusy.status).toBe(409);
  });

  it("P0-1: creates render_runs row before container upload so PUT /api/runners/:runId/upload succeeds and marks run done/error", async () => {
    const { env, db, r2 } = createEnv({ BLENDER_RENDERER: undefined });
    seedJob(db, { jobId: "job-no-3d", clientSlug: "acme-studio", withBlenderScene: false });
    seedJob(db, { jobId: "job-with-3d", clientSlug: "acme-studio", withBlenderScene: true, approvedGate: "contact_sheet" });
    const headers = await editorHeaders();

    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/v1/jobs/job-no-3d/contact-sheet/generate", { method: "POST", headers, body: JSON.stringify({}) }),
          env,
          {} as ExecutionContext,
        )
      ).status,
    ).toBe(400);

    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/v1/jobs/job-with-3d/contact-sheet/generate", { method: "POST", headers, body: JSON.stringify({ sceneId: "s3d-hero" }) }),
          env,
          {} as ExecutionContext,
        )
      ).status,
    ).toBe(503);
    expect(r2.store.size).toBe(0);

    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04]);
    let seenRunId = "";
    let uploadStatus = 0;

    const envWithRealUpload = {
      ...env,
      BLENDER_RENDERER: {
        idFromName: (name: string) => name,
        get: () => ({
          async renderContactSheet(payload: { runId: string; callbackBaseUrl: string; callbackToken: string }) {
            seenRunId = payload.runId;
            // Perform REAL runner upload through handleApiRequest (NOT direct r2.put!)
            const uploadRes = await handleApiRequest(
              new Request(`${payload.callbackBaseUrl}/api/runners/${encodeURIComponent(payload.runId)}/upload?artifact=contact-sheet`, {
                method: "PUT",
                headers: {
                  "Content-Type": "image/png",
                  Authorization: `Bearer ${payload.callbackToken}`,
                },
                body: fakePng,
              }),
              envWithRealUpload,
              {} as ExecutionContext,
            );
            uploadStatus = uploadRes.status;
            if (!uploadRes.ok) {
              return { ok: false, error: `upload HTTP ${uploadRes.status}` };
            }
            const upJson = (await uploadRes.json()) as { r2Key: string };
            return { ok: true, r2Key: upJson.r2Key };
          },
        }),
      },
    } as unknown as CloudEnv;

    const resOk = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/jobs/job-with-3d/contact-sheet/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({ sceneId: "s3d-hero", cellWidth: 512 }),
      }),
      envWithRealUpload,
      {} as ExecutionContext,
    );
    expect(uploadStatus).toBe(200);
    expect(resOk.status).toBe(200);
    const dataOk = (await resOk.json()) as { artifactR2Key: string; gate: { status: string; reviewerEmail: string | null } };
    expect(dataOk.artifactR2Key).toBe("jobs/job-with-3d/job-with-3d-contact-sheet.png");
    expect(dataOk.gate.status).toBe("in_review");
    expect(dataOk.gate.reviewerEmail).toBeNull();

    const runRow = db.sqlite
      .prepare(`SELECT status, kind, payload_json FROM render_runs WHERE run_id = ?`)
      .get(seenRunId) as { status: string; kind: string; payload_json: string } | undefined;
    expect(runRow?.status).toBe("done");
    expect(runRow?.kind).toBe("blender");
    expect(runRow?.payload_json).not.toContain("master-token");
    expect(runRow?.payload_json).not.toContain("rcrun.");
  });

  it("returns 503 when ELEVENLABS_API_KEY is missing and enforces 403/401 authorization", async () => {
    const { env, db, r2 } = createEnv({ ELEVENLABS_API_KEY: "" });
    seedJob(db, { jobId: "job-vo-nokey", clientSlug: "acme-studio", withBlenderScene: true });
    const res503 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-vo-nokey/vo/generate", {
        method: "POST",
        headers: await editorHeaders(),
        body: JSON.stringify({ text: "Tanpa API key" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res503.status).toBe(503);
    expect(r2.store.size).toBe(0);

    const crossHeaders = await editorHeaders("other-tenant");
    expect(
      (
        await handleApiRequest(
          new Request("https://studio.example.com/api/jobs/job-vo-nokey/vo/generate", { method: "POST", headers: crossHeaders }),
          env,
          {} as ExecutionContext,
        )
      ).status,
    ).toBe(403);

    const viewerAuth: AuthContext = {
      authenticated: true,
      kind: "session",
      userId: "u-viewer",
      identity: "viewer@acme.test",
      activeWorkspaceSlug: "acme-studio",
      isPlatformAdmin: false,
      memberships: [
        {
          workspace_slug: "acme-studio",
          user_id: "u-viewer",
          role: "viewer",
          can_use_studio: 0,
          can_manage_media_library: 0,
          can_override_cloud_gpu: 0,
          can_approve_media: 0,
          created_at: "2026-12-27T07:00:00Z",
        },
      ],
      capabilities: { useStudio: false, manageMediaLibrary: false, overrideCloudGpu: false, approveMedia: false },
    };
    const vRes = await handleStudioDomainRoutes(
      new Request("https://studio.example.com/api/jobs/job-vo-nokey/contact-sheet/generate", { method: "POST" }),
      env,
      "/api/jobs/job-vo-nokey/contact-sheet/generate",
      new URL("https://studio.example.com/api/jobs/job-vo-nokey/contact-sheet/generate"),
      viewerAuth,
      "https://studio.example.com",
    );
    expect(vRes?.status).toBe(403);
  });

  it("P0-2: default_scene.py renders 4 distinct timeline frames in a single invocation when renderFrames is supplied", () => {
    const out = execFileSync(
      "python3",
      [
        "-c",
        `
import json, sys, types, tempfile, os
rendered = []
class DummyObj:
    def __init__(self, name="obj"):
        self.name = name
        self.location = (0,0,0)
        self.rotation_euler = (0,0,0)
        self.scale = (1,1,1)
        self.parent = None
        self.type = "MESH"
        self.data = types.SimpleNamespace(materials=[])
        self.modifiers = types.SimpleNamespace(new=lambda **kw: types.SimpleNamespace(width=0, segments=0))
    def keyframe_insert(self, **kw): pass
class DummyCollection:
    objects = types.SimpleNamespace(link=lambda o: None)
class DummyScene:
    def __init__(self):
        self.frame_start = 1
        self.frame_end = 90
        self.current_frame = 1
        self.world = None
        self.collection = DummyCollection()
        self.render = types.SimpleNamespace(
            engine="", resolution_x=0, resolution_y=0, resolution_percentage=100,
            fps=30, film_transparent=False, filepath="",
            image_settings=types.SimpleNamespace(file_format="", color_mode="")
        )
        self.view_settings = types.SimpleNamespace(view_transform="")
        self.cycles = types.SimpleNamespace(device="CPU", samples=1, use_denoising=False)
        self.eevee = types.SimpleNamespace(taa_render_samples=1)
    def frame_set(self, f):
        self.current_frame = f
scene = DummyScene()
bpy = types.ModuleType("bpy")
bpy.app = types.SimpleNamespace(version=(5, 0, 0))
bpy.context = types.SimpleNamespace(scene=scene, active_object=DummyObj(), preferences=types.SimpleNamespace(addons={}))
class DummyObjects:
    def new(self, name="obj", object_data=None): return DummyObj(name)
    def remove(self, *a, **kw): pass
    def __iter__(self): return iter([])
bpy.data = types.SimpleNamespace(
    objects=DummyObjects(),
    worlds=types.SimpleNamespace(new=lambda n: types.SimpleNamespace(use_nodes=False, node_tree=types.SimpleNamespace(nodes={"Background": types.SimpleNamespace(inputs=[types.SimpleNamespace(default_value=None), types.SimpleNamespace(default_value=None)])}))),
    lights=types.SimpleNamespace(new=lambda **kw: types.SimpleNamespace(energy=0, size=0, color=None)),
    cameras=types.SimpleNamespace(new=lambda n: types.SimpleNamespace(lens=0)),
    materials=types.SimpleNamespace(new=lambda **kw: types.SimpleNamespace(use_nodes=False, node_tree=types.SimpleNamespace(nodes={"Principled BSDF": types.SimpleNamespace(inputs={"Base Color": types.SimpleNamespace(default_value=None), "Metallic": types.SimpleNamespace(default_value=None), "Roughness": types.SimpleNamespace(default_value=None), "Transmission Weight": types.SimpleNamespace(default_value=None), "Coat Weight": types.SimpleNamespace(default_value=None)})}))),
)
def _render(**kw):
    rendered.append((scene.current_frame, scene.frame_start, scene.frame_end, scene.render.filepath, kw.get("write_still")))
bpy.ops = types.SimpleNamespace(
    mesh=types.SimpleNamespace(primitive_cube_add=lambda **kw: None, primitive_cylinder_add=lambda **kw: None, primitive_ico_sphere_add=lambda **kw: None, primitive_plane_add=lambda **kw: None),
    object=types.SimpleNamespace(shade_smooth=lambda: None),
    render=types.SimpleNamespace(render=_render),
)
sys.modules["bpy"] = bpy
with tempfile.TemporaryDirectory() as td:
    cfg = os.path.join(td, "cfg.json")
    with open(cfg, "w") as f:
        json.dump({
            "preset": "turntable", "colorTransform": "AgX", "engine": "EEVEE", "samples": 8,
            "width": 512, "height": 910, "fps": 30, "outputKind": "png", "transparentBg": False,
            "frameStart": 1, "frameEnd": 90, "renderFrames": [1, 30, 60, 90], "outDir": td, "hasSceneBlend": False, "params": {}
        }, f)
    sys.argv = ["blender", "--", cfg]
    with open("containers/blender/default_scene.py") as sf:
        exec(compile(sf.read(), "default_scene.py", "exec"), {"__name__": "__main__"})
print(json.dumps(rendered))
`,
      ],
      { encoding: "utf8" },
    );
    const rendered = JSON.parse(out.trim()) as Array<[number, number, number, string, boolean]>;
    expect(rendered).toHaveLength(4);
    expect(rendered.map((r) => r[0])).toEqual([1, 30, 60, 90]);
    expect(rendered.every((r) => r[1] === 1 && r[2] === 90 && r[4] === true)).toBe(true);
    expect(new Set(rendered.map((r) => r[3])).size).toBe(4);
  });
});
