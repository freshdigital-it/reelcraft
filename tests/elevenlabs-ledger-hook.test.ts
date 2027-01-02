import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../src/cloud/api.js";
import {
  encodeTrustedProxyContext,
  signTrustedProxyContext,
  STUDIO_CONTRACT_VERSION,
  type TrustedProxyContext,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { prepareVoiceover, transcribeAudioWithElevenLabsScribe } from "../src/elevenlabs.js";
import {
  buildElevenLabsLedgerPayload,
  ElevenLabsLedgerPayloadSchema,
  extractAudioDurationFromAlignment,
  KNOWN_ELEVENLABS_MODELS,
  parseElevenLabsUsageHeaders,
  reportElevenLabsUsage,
  validateLedgerBaseUrl,
} from "../src/ledger-hook.js";
import { VideoSpecSchema } from "../src/types.js";

function createTestD1() {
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
    async put(key: string, value: ArrayBuffer | Uint8Array | string, opts?: { httpMetadata?: { contentType?: string } }) {
      const data =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? new Uint8Array(value)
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
    async head(key: string) {
      const item = store.get(key);
      return item ? { size: item.data.byteLength, httpMetadata: { contentType: item.contentType } } : null;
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
    "Content-Type": "application/json",
  };
}

describe("ElevenLabs Ledger Hook — Unit Tests", () => {
  it("parses character-cost > xi-character-cost > fallbackCharacterCount and ignores negative/NaN values", () => {
    const h1 = new Headers({
      "character-cost": "120",
      "xi-character-cost": "95",
      "request-id": "  req-el-001  ",
    });
    expect(parseElevenLabsUsageHeaders(h1, 50)).toEqual({ requestId: "req-el-001", characterCost: 120, hasHeaderCost: true });

    const h2 = new Headers({ "xi-character-cost": "88", "request-id": "req-el-002" });
    expect(parseElevenLabsUsageHeaders(h2, 50)).toEqual({ requestId: "req-el-002", characterCost: 88, hasHeaderCost: true });

    const h3 = new Headers({ "character-cost": "-15", "xi-character-cost": "NaN", "request-id": "   " });
    expect(parseElevenLabsUsageHeaders(h3, 42)).toEqual({ requestId: null, characterCost: 42, hasHeaderCost: false });

    const h4 = new Headers({ "character-cost": "Infinity", "xi-character-cost": "" });
    expect(parseElevenLabsUsageHeaders(h4, 33)).toEqual({ requestId: null, characterCost: 33, hasHeaderCost: false });

    const h5 = new Headers({ "character-cost": "0" });
    expect(parseElevenLabsUsageHeaders(h5, 99)).toEqual({ requestId: null, characterCost: 0, hasHeaderCost: true });
  });

  it("extracts audio duration from ElevenLabs alignment safely", () => {
    expect(extractAudioDurationFromAlignment({ character_end_times_seconds: [0.1, 1.25, 2.4567] })).toBe(2.457);
    expect(extractAudioDurationFromAlignment({ character_end_times_seconds: [] })).toBeNull();
    expect(extractAudioDurationFromAlignment(null)).toBeNull();
  });

  it("validates all 14 contract fields strictly and derives defaults cleanly", () => {
    const payload = buildElevenLabsLedgerPayload({
      requestId: "req-123",
      modelId: "eleven_turbo_v2_5",
      voiceId: "voice-abc",
      characterCount: 100,
      characterCost: 50,
      billableUnits: 50,
      audioDurationSec: 4.2,
      unitType: "credits",
      jobId: "job-1",
      artifactRef: "jobs/job-1/vo-cache/hash.mp3",
      client: "acme-client",
    });

    expect(Object.keys(payload).sort()).toEqual([
      "artifact_ref",
      "audio_duration_sec",
      "billable_units",
      "character_cost",
      "character_count",
      "client",
      "job_id",
      "model_id",
      "request_id",
      "source",
      "ts",
      "unit_type",
      "voice_id",
      "work_type",
    ]);
    expect(payload.work_type).toBe("client");
    expect(payload.source).toBe("reelcraft_hook");
    expect(ElevenLabsLedgerPayloadSchema.safeParse(payload).success).toBe(true);

    const productPayload = buildElevenLabsLedgerPayload({
      modelId: "scribe_v1",
      voiceId: "stt",
      characterCount: 0,
      characterCost: 12.5,
      billableUnits: 12.5,
      audioDurationSec: 12.5,
      unitType: "audio_seconds",
    });
    expect(productPayload.work_type).toBe("product");
    expect(productPayload.request_id.startsWith("rc_el_")).toBe(true);

    expect(KNOWN_ELEVENLABS_MODELS).toEqual([
      "eleven_multilingual_v2",
      "eleven_flash_v2_5",
      "eleven_turbo_v2_5",
      "scribe_v1",
    ]);

    const futureModelPayload = buildElevenLabsLedgerPayload({
      modelId: "eleven_v3",
      voiceId: "v1",
      characterCount: 10,
      characterCost: 10,
      billableUnits: 10,
      unitType: "credits",
    });
    expect(futureModelPayload.model_id).toBe("eleven_v3");

    expect(() =>
      buildElevenLabsLedgerPayload({
        modelId: "   ",
        voiceId: "v1",
        characterCount: 10,
        characterCost: 10,
        billableUnits: 10,
        unitType: "credits",
      }),
    ).toThrow();
  });

  it("skips gracefully with 0 fetch calls when AI_USAGE_LEDGER_URL or token is empty", async () => {
    const spyFetch = vi.fn<typeof fetch>();
    const payload = buildElevenLabsLedgerPayload({
      requestId: "req-skip",
      modelId: "eleven_flash_v2_5",
      voiceId: "v1",
      characterCount: 10,
      characterCost: 5,
      billableUnits: 5,
      unitType: "credits",
    });

    const r1 = await reportElevenLabsUsage(payload, { ledgerUrl: "", ingestToken: "tok", fetchImpl: spyFetch });
    const r2 = await reportElevenLabsUsage(payload, { ledgerUrl: "https://ledger.example.com", ingestToken: "", fetchImpl: spyFetch });
    expect(r1).toEqual({ sent: false, skipped: true, reason: "not_configured" });
    expect(r2).toEqual({ sent: false, skipped: true, reason: "not_configured" });
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it("enforces SSRF guard on AI_USAGE_LEDGER_URL (blocks non-HTTPS non-loopback, query, hash, creds, private IPs)", async () => {
    const badUrls = [
      "http://ledger.example.com",
      "http://127.0.0.1:8787",
      "http://localhost:8787",
      "https://169.254.169.254",
      "https://10.0.0.5",
      "https://ledger.example.com?foo=bar",
      "https://ledger.example.com#frag",
      "https://user:pass@ledger.example.com",
      "https://ledger.example.com/custom-path",
    ];
    for (const url of badUrls) {
      expect(validateLedgerBaseUrl(url), `Expected reject for ${url}`).toBeNull();
    }
    expect(validateLedgerBaseUrl("https://ledger.example.com")).toBe("https://ledger.example.com");
    expect(validateLedgerBaseUrl("http://127.0.0.1:8787", { allowLoopback: true })).toBe("http://127.0.0.1:8787");

    const spyFetch = vi.fn<typeof fetch>();
    const payload = buildElevenLabsLedgerPayload({
      requestId: "req-ssrf",
      modelId: "eleven_turbo_v2_5",
      voiceId: "v1",
      characterCount: 10,
      characterCost: 10,
      billableUnits: 10,
      unitType: "credits",
    });
    const res = await reportElevenLabsUsage(payload, { ledgerUrl: "http://ledger.example.com?evil=1", ingestToken: "tok", fetchImpl: spyFetch });
    expect(res).toEqual({ sent: false, skipped: true, reason: "invalid_url" });
    expect(spyFetch).not.toHaveBeenCalled();
  });

  it("fails open on HTTP 500, network error, and timeout without throwing", async () => {
    const payload = buildElevenLabsLedgerPayload({
      requestId: "req-failopen",
      modelId: "eleven_multilingual_v2",
      voiceId: "v1",
      characterCount: 20,
      characterCost: 20,
      billableUnits: 20,
      unitType: "credits",
    });

    const http500 = await reportElevenLabsUsage(payload, {
      ledgerUrl: "https://ledger.example.com",
      ingestToken: "tok",
      fetchImpl: async () => new Response("Internal error", { status: 500 }),
    });
    expect(http500.sent).toBe(false);
    expect(http500.skipped).toBe(false);
    expect(http500.status).toBe(500);

    const netErr = await reportElevenLabsUsage(payload, {
      ledgerUrl: "https://ledger.example.com",
      ingestToken: "tok",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(netErr.sent).toBe(false);
    expect(netErr.error).toContain("ECONNREFUSED");

    const timedOut = await reportElevenLabsUsage(payload, {
      ledgerUrl: "https://ledger.example.com",
      ingestToken: "tok",
      timeoutMs: 30,
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("Timeout")));
        }),
    });
    expect(timedOut.sent).toBe(false);
    expect(timedOut.skipped).toBe(false);
    expect(timedOut.error).toBeTruthy();
  });

  it("guards timeoutMs=NaN back to default 3000ms and rejects HTTP 302 redirect fail-open", async () => {
    const payload = buildElevenLabsLedgerPayload({
      requestId: "req-nan-302",
      modelId: "eleven_v3",
      voiceId: "v1",
      characterCount: 15,
      characterCost: 15,
      billableUnits: 15,
      unitType: "credits",
    });

    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      const okRes = await reportElevenLabsUsage(payload, {
        ledgerUrl: "https://ledger.example.com",
        ingestToken: "tok",
        timeoutMs: Number.NaN,
        fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
      });
      expect(okRes.sent).toBe(true);
      expect(timeoutSpy).toHaveBeenCalledWith(3_000);
    } finally {
      timeoutSpy.mockRestore();
    }

    let seenRedirect: RequestRedirect | undefined;
    const redirectRes = await reportElevenLabsUsage(payload, {
      ledgerUrl: "https://ledger.example.com",
      ingestToken: "tok",
      fetchImpl: async (_url, init) => {
        seenRedirect = init?.redirect;
        return new Response(null, { status: 302, headers: { Location: "https://evil.example.com/steal" } });
      },
    });
    expect(seenRedirect).toBe("manual");
    expect(redirectRes.sent).toBe(false);
    expect(redirectRes.skipped).toBe(false);
    expect(redirectRes.status).toBe(302);
  });

  it("transcribeAudioWithElevenLabsScribe uses credits when character-cost header present and skips when duration is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rc-scribe-ledger-"));
    const dummyAudio = join(dir, "not-real-audio.mp3");
    writeFileSync(dummyAudio, Buffer.from("not-valid-mp3-data"));

    const originalFetch = globalThis.fetch;
    try {
      const ledgerBodies: Array<Record<string, unknown>> = [];
      const ledgerFetch: typeof fetch = async (_url, init) => {
        ledgerBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      // Case 1: character-cost header present -> unit_type="credits", billable_units=characterCost
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ text: "Halo dunia" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "request-id": "scribe-req-1",
            "character-cost": "42",
          },
        })) as typeof fetch;

      const text1 = await transcribeAudioWithElevenLabsScribe(dummyAudio, "test-key", {
        jobId: "job-s1",
        client: "acme",
        ledgerConfig: {
          ledgerUrl: "https://ledger.example.com",
          ingestToken: "tok",
          fetchImpl: ledgerFetch,
        },
      });
      expect(text1).toBe("Halo dunia");
      expect(ledgerBodies).toHaveLength(1);
      expect(ledgerBodies[0]).toMatchObject({
        request_id: "scribe-req-1",
        model_id: "scribe_v1",
        unit_type: "credits",
        character_cost: 42,
        billable_units: 42,
      });

      // Case 2: no character-cost header & durationSec === null (unprobeable file) -> 0 ledger calls
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ text: "Tanpa header" }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "request-id": "scribe-req-2",
          },
        })) as typeof fetch;

      const text2 = await transcribeAudioWithElevenLabsScribe(dummyAudio, "test-key", {
        jobId: "job-s2",
        ledgerConfig: {
          ledgerUrl: "https://ledger.example.com",
          ingestToken: "tok",
          fetchImpl: ledgerFetch,
        },
      });
      expect(text2).toBe("Tanpa header");
      expect(ledgerBodies).toHaveLength(1);
    } finally {
      globalThis.fetch = originalFetch;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prepareVoiceover rejects empty audio_base64 before sending a ledger receipt", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rc-vo-empty-"));
    const ledgerFetch = vi.fn<typeof fetch>();
    try {
      const spec = VideoSpecSchema.parse({
        jobId: "job-empty-audio",
        client: "acme",
        hook: { text: "Hook", durationSec: 2 },
        outro: { headline: "Outro", durationSec: 2 },
        vo: { text: "Halo dunia", skipAsrGate: true },
        scenes: [{ id: "s1", type: "motion-card", durationSec: 3, headline: "Card 1" }],
      });
      await expect(
        prepareVoiceover(spec, join(dir, "vo.mp3"), join(dir, "align.json"), {
          ttsFetcher: async () =>
            new Response(
              JSON.stringify({
                audio_base64: "",
                alignment: { characters: [], character_start_times_seconds: [], character_end_times_seconds: [] },
              }),
              {
                status: 200,
                headers: { "Content-Type": "application/json", "request-id": "req-empty", "character-cost": "10" },
              },
            ),
          usageContext: {
            ledgerConfig: {
              ledgerUrl: "https://ledger.example.com",
              ingestToken: "tok",
              fetchImpl: ledgerFetch,
            },
          },
        }),
      ).rejects.toThrow(/empty audio_base64/i);
      expect(ledgerFetch).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ElevenLabs Ledger Hook — vo-generate.ts Loopback Digital Twin Integration", () => {
  const proxySecret = "ledger-test-proxy-hmac-secret-32c!";
  const ledgerToken = "test-ledger-ingest-token-secret";
  let ttsBaseUrl = "";
  let ledgerBaseUrl = "";
  let ttsServer: ReturnType<typeof createServer>;
  let ledgerServer: ReturnType<typeof createServer>;
  let ledgerMode: "ok" | "http-500" = "ok";
  let ledgerCalls: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> = [];

  beforeAll(async () => {
    ttsServer = createServer(async (_req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "request-id": "el-req-twin-999",
        "character-cost": "137",
      });
      res.end(
        JSON.stringify({
          audio_base64: Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00mock-mp3").toString("base64"),
          alignment: {
            characters: ["H", "a", "i"],
            character_start_times_seconds: [0, 0.2, 0.5],
            character_end_times_seconds: [0.2, 0.5, 1.75],
          },
        }),
      );
    });
    await new Promise<void>((r) => ttsServer.listen(0, "127.0.0.1", r));
    const ttsAddr = ttsServer.address();
    if (!ttsAddr || typeof ttsAddr === "string") throw new Error("Failed to bind TTS twin");
    ttsBaseUrl = `http://127.0.0.1:${ttsAddr.port}`;

    ledgerServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      ledgerCalls.push({
        path: req.url ?? "",
        auth: req.headers.authorization,
        body,
      });
      if (ledgerMode === "http-500") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "ledger down" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => ledgerServer.listen(0, "127.0.0.1", r));
    const ledgerAddr = ledgerServer.address();
    if (!ledgerAddr || typeof ledgerAddr === "string") throw new Error("Failed to bind ledger twin");
    ledgerBaseUrl = `http://127.0.0.1:${ledgerAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => ttsServer.close(() => r()));
    await new Promise<void>((r) => ledgerServer.close(() => r()));
  });

  function setupEnvAndJob(jobId: string, clientSlug = "acme-studio") {
    const db = createTestD1();
    const r2 = createMemoryR2();
    const now = "2026-12-27T07:00:00.000Z";
    db.sqlite
      .prepare(`INSERT INTO brand_kits (slug, name, brand_json, updated_at) VALUES (?, ?, ?, ?)`)
      .run(clientSlug, clientSlug, JSON.stringify({ slug: clientSlug, name: clientSlug, locale: "id", logoSrc: "https://example.com/logo.png" }), now);
    const spec = VideoSpecSchema.parse({
      jobId,
      client: clientSlug,
      hook: { text: "Hook", durationSec: 2 },
      outro: { headline: "Outro", durationSec: 2 },
      vo: { text: "Halo dunia" },
      scenes: [{ id: "s1", type: "motion-card", durationSec: 3, headline: "Card 1" }],
    });
    db.sqlite
      .prepare(`INSERT INTO jobs (job_id, client_slug, spec_json, render_status, updated_at) VALUES (?, ?, ?, 'idle', ?)`)
      .run(jobId, clientSlug, JSON.stringify(spec), now);

    const env = {
      REELCRAFT_DB: db as unknown as D1Database,
      REELCRAFT_BUCKET: r2 as unknown as R2Bucket,
      PUBLIC_ORIGIN: "https://studio.example.com",
      AUTH_MODES: "trusted_proxy",
      STUDIO_PROXY_SECRET: proxySecret,
      ALLOW_DEV_NO_AUTH: "true",
      ELEVENLABS_API_KEY: "test-el-key",
      ELEVENLABS_API_BASE: ttsBaseUrl,
      AI_USAGE_LEDGER_URL: ledgerBaseUrl,
      AI_USAGE_LEDGER_INGEST_TOKEN: ledgerToken,
    } as unknown as CloudEnv;
    return { env };
  }

  it("sends 1 ledger receipt on cache miss, 0 on cache hit, and stays 200 when ledger returns 500", async () => {
    ledgerMode = "ok";
    ledgerCalls = [];
    const { env } = setupEnvAndJob("job-ledger-1", "acme-studio");
    const headers = await signProxyHeaders(proxySecret, {
      userId: "u-1",
      email: "editor@acme.test",
      workspaceSlug: "acme-studio",
      isPlatformAdmin: false,
      capabilities: { useStudio: true, manageMediaLibrary: false, overrideCloudGpu: false, approveMedia: false },
    });

    // 1. Cache miss -> 1 ledger call with exact fields
    const res1 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-ledger-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Halo dunia promo akhir tahun.", voiceId: "voice-1", modelId: "eleven_turbo_v2_5" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as { cached: boolean; artifactR2Key: string };
    expect(data1.cached).toBe(false);
    expect(ledgerCalls).toHaveLength(1);
    expect(ledgerCalls[0].path).toBe("/v1/ingest/elevenlabs");
    expect(ledgerCalls[0].auth).toBe(`Bearer ${ledgerToken}`);
    expect(ledgerCalls[0].body).toMatchObject({
      request_id: "el-req-twin-999",
      model_id: "eleven_turbo_v2_5",
      voice_id: "voice-1",
      character_cost: 137,
      billable_units: 137,
      audio_duration_sec: 1.75,
      unit_type: "credits",
      job_id: "job-ledger-1",
      artifact_ref: data1.artifactR2Key,
      client: "acme-studio",
      work_type: "client",
      source: "reelcraft_hook",
    });

    // 2. Cache hit -> 0 additional ledger calls
    const res2 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-ledger-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Halo dunia promo akhir tahun.", voiceId: "voice-1", modelId: "eleven_turbo_v2_5" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as { cached: boolean };
    expect(data2.cached).toBe(true);
    expect(ledgerCalls).toHaveLength(1);

    // 3. Ledger returns 500 -> VO generate still returns 200 (fail-open)
    ledgerMode = "http-500";
    const res3 = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/job-ledger-1/vo/generate", {
        method: "POST",
        headers,
        body: JSON.stringify({ text: "Skrip baru ketika ledger 500.", voiceId: "voice-1", modelId: "eleven_turbo_v2_5" }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res3.status).toBe(200);
    expect(ledgerCalls).toHaveLength(2);
  });
});
