import { describe, expect, it, vi } from "vitest";
import {
  authenticateRequest,
  mintRunCallbackToken,
  timingSafeEqualStrings,
  verifyCloudflareAccessJwt,
  verifyRunCallbackToken,
} from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { handleApiRequest, validateStockDownloadUrl } from "../src/cloud/api.js";
import { handleJsonRpc, MCP_TOOLS } from "../src/mcp/server.js";
import { ReelCraftCloudClient } from "../src/client/cloud-client.js";
import { isSameOriginUrl } from "../src/pipeline.js";
import { parseAlignmentToChunks } from "../src/subtitle-core.js";

function b64url(bytes: Uint8Array | string): string {
  const b = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function createFakeD1() {
  const brandKits = new Map<string, Record<string, unknown>>();
  const jobs = new Map<string, Record<string, unknown>>();
  const runners = new Map<string, Record<string, unknown>>();
  const renderRuns = new Map<string, Record<string, unknown>>();

  return {
    brandKits,
    jobs,
    runners,
    renderRuns,
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind(...b: unknown[]) {
          args = b;
          return stmt;
        },
        async first<T>() {
          if (sql.includes("FROM brand_kits WHERE slug = ?")) {
            return (brandKits.get(String(args[0])) ?? null) as T | null;
          }
          if (sql.includes("FROM jobs WHERE job_id = ?")) {
            return (jobs.get(String(args[0])) ?? null) as T | null;
          }
          if (sql.includes("FROM runners")) {
            const cutoff = String(args[0]);
            for (const r of runners.values()) {
              if (r.runner_type === "local-mac" && String(r.last_heartbeat_at) >= cutoff) {
                return r as T;
              }
            }
            return null;
          }
          if (sql.includes("FROM render_runs WHERE target_provider = ? AND status = 'queued'")) {
            for (const r of renderRuns.values()) {
              if (r.target_provider === args[0] && r.status === "queued") return r as T;
            }
            return null;
          }
          if (sql.includes("FROM render_runs WHERE run_id = ?")) {
            return (renderRuns.get(String(args[0])) ?? null) as T | null;
          }
          return null;
        },
        async all<T>() {
          if (sql.includes("FROM brand_kits")) return { results: [...brandKits.values()] as T[] };
          if (sql.includes("FROM jobs")) return { results: [...jobs.values()] as T[] };
          if (sql.includes("FROM asset_cache")) return { results: [] as T[] };
          if (sql.includes("FROM runners")) return { results: [...runners.values()] as T[] };
          return { results: [] as T[] };
        },
        async run() {
          if (sql.includes("INTO brand_kits")) {
            brandKits.set(String(args[0]), {
              slug: args[0],
              name: args[1],
              google_drive_folder_id: args[2],
              brand_json: args[3],
              updated_at: args[4],
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("INSERT INTO jobs")) {
            const existing = jobs.get(String(args[0])) ?? {};
            jobs.set(String(args[0]), {
              render_status: "idle",
              resolved_provider: null,
              hold_reason: null,
              render_logs_json: "[]",
              render_error: null,
              qc_report_json: null,
              approved: 0,
              approved_at: null,
              approved_note: null,
              reporting_media_id: null,
              mp4_r2_key: null,
              contact_sheet_r2_key: null,
              vo_r2_key: null,
              vo_alignment_r2_key: null,
              vo_text_hash: null,
              ...existing,
              job_id: args[0],
              client_slug: args[1],
              content_task_id: args[2],
              spec_json: args[3],
              render_target: args[4],
              resolved_tier: args[5],
              updated_at: args[6],
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE jobs SET") && sql.includes("waiting_for_runner")) {
            const row = jobs.get(String(args[5]));
            if (row) {
              row.render_status = "waiting_for_runner";
              row.render_target = args[0];
              row.resolved_tier = args[1];
              row.hold_reason = args[2];
              row.render_logs_json = args[3];
              row.updated_at = args[4];
            }
            return { meta: { changes: 1 } };
          }
          if (sql.includes("INTO runners")) {
            runners.set(String(args[0]), {
              runner_id: args[0],
              runner_type: args[1],
              hostname: args[2],
              capabilities_json: args[3],
              last_heartbeat_at: args[4],
              active_job_id: args[5],
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("INTO render_runs")) {
            renderRuns.set(String(args[0]), {
              run_id: args[0],
              job_id: args[1],
              kind: args[2],
              target_provider: args[3],
              status: args[4],
              payload_json: args[5],
              created_at: args[6],
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE render_runs SET status = 'claimed'")) {
            const run = renderRuns.get(String(args[2]));
            if (run && run.status === "queued") {
              run.status = "claimed";
              run.claimed_by = args[0];
              run.claimed_at = args[1];
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (sql.includes("UPDATE jobs SET") && sql.includes("render_status = 'rendering'")) {
            const row = jobs.get(String(args[1]));
            if (row) row.render_status = "rendering";
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE jobs SET") && sql.includes("resolved_provider = ?")) {
            const row = jobs.get(String(args[7]));
            if (row) {
              row.render_status = args[0];
              row.render_target = args[1];
              row.resolved_provider = args[2];
              row.resolved_tier = args[3];
              row.render_logs_json = args[4];
              row.active_run_id = args[5];
              row.updated_at = args[6];
            }
            return { meta: { changes: 1 } };
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };
}

function createFakeR2() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    async put(key: string, body: unknown) {
      if (body instanceof Uint8Array) {
        store.set(key, body);
      } else if (body instanceof ArrayBuffer) {
        store.set(key, new Uint8Array(body));
      } else {
        store.set(key, new TextEncoder().encode(String(body ?? "")));
      }
      return { key };
    },
    async head(key: string) {
      const v = store.get(key);
      return v ? { key, size: v.byteLength } : null;
    },
    async get(key: string) {
      const v = store.get(key);
      if (!v) return null;
      return {
        key,
        size: v.byteLength,
        body: new Response(new TextDecoder().decode(v)).body,
        text: async () => new TextDecoder().decode(v),
      };
    },
  };
}

describe("Cloudflare Auth Middleware & Scoped Run Tokens", () => {
  const env = {
    REELCRAFT_API_TOKEN: "super-secret-token-123",
    ALLOWED_ACCESS_DOMAIN: "example.com",
    CF_ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
    CF_ACCESS_AUD: "aud-reelcraft-prod",
  } as unknown as CloudEnv;

  it("verifies timing-safe bearer tokens and rejects bare spoofed email headers", async () => {
    expect(await timingSafeEqualStrings("abc", "abc")).toBe(true);
    expect(await timingSafeEqualStrings("abc", "abcd")).toBe(false);

    const okReq = new Request("https://studio.example.com/api/jobs", {
      headers: { Authorization: "Bearer super-secret-token-123" },
    });
    expect((await authenticateRequest(okReq, env)).authenticated).toBe(true);

    // Spoofed Cf-Access-Authenticated-User-Email WITHOUT verified JWT MUST be rejected!
    const spoofReq = new Request("https://studio.example.com/api/jobs", {
      headers: { "Cf-Access-Authenticated-User-Email": "attacker@example.com" },
    });
    expect((await authenticateRequest(spoofReq, env)).authenticated).toBe(false);
  });

  it("cryptographically verifies RS256 Cloudflare Access JWTs", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const pubJwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1" };

    const makeJwt = async (claims: Record<string, unknown>) => {
      const h = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
      const p = b64url(JSON.stringify(claims));
      const sig = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(`${h}.${p}`),
      );
      return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
    };

    const now = Math.floor(Date.now() / 1000);
    const validJwt = await makeJwt({
      iss: "https://team.cloudflareaccess.com",
      aud: ["aud-reelcraft-prod"],
      exp: now + 300,
      email: "admin@example.com",
    });
    const ok = await verifyCloudflareAccessJwt(
      validJwt,
      "team.cloudflareaccess.com",
      "aud-reelcraft-prod",
      "example.com",
      [pubJwk as { kid?: string; kty: string }],
    );
    expect(ok.valid).toBe(true);
    expect(ok.email).toBe("admin@example.com");

    const adminAllowlistedJwt = await makeJwt({
      iss: "https://team.cloudflareaccess.com",
      aud: ["aud-reelcraft-prod"],
      exp: now + 300,
      email: "admin-allowlisted@example.com",
    });
    const allowlistedOk = await verifyCloudflareAccessJwt(
      adminAllowlistedJwt,
      "team.cloudflareaccess.com",
      "aud-reelcraft-prod",
      "example.com",
      [pubJwk as { kid?: string; kty: string }],
      "admin-allowlisted@example.com",
    );
    expect(allowlistedOk.valid).toBe(true);
    expect(allowlistedOk.email).toBe("admin-allowlisted@example.com");

    const badDomainJwt = await makeJwt({
      iss: "https://team.cloudflareaccess.com",
      aud: ["aud-reelcraft-prod"],
      exp: now + 300,
      email: "outsider@gmail.com",
    });
    const bad = await verifyCloudflareAccessJwt(
      badDomainJwt,
      "team.cloudflareaccess.com",
      "aud-reelcraft-prod",
      "example.com",
      [pubJwk as { kid?: string; kty: string }],
      "admin-allowlisted@example.com",
    );
    expect(bad.valid).toBe(false);
  });

  it("scopes HMAC run callback tokens strictly to own runId and media reads", async () => {
    const token = await mintRunCallbackToken("master-secret", "run_123", 300);
    expect(
      (await verifyRunCallbackToken("master-secret", token, "/api/runners/run_123/upload", "PUT"))
        .valid,
    ).toBe(true);
    expect(
      (await verifyRunCallbackToken("master-secret", token, "/api/runners/run_123/complete", "POST"))
        .valid,
    ).toBe(true);
    expect(
      (await verifyRunCallbackToken("master-secret", token, "/media/cache/a.mp4", "GET")).valid,
    ).toBe(true);
    // Forbidden routes
    expect(
      (await verifyRunCallbackToken("master-secret", token, "/api/runners/run_999/upload", "PUT"))
        .valid,
    ).toBe(false);
    expect(
      (await verifyRunCallbackToken("master-secret", token, "/api/jobs", "GET")).valid,
    ).toBe(false);
  });
});

describe("Security Guards, Subtitles, & Stock SSRF", () => {
  it("enforces same-origin auth token guard and stock host allowlist", () => {
    expect(isSameOriginUrl("https://studio.example.com/media/a.mp4", "https://studio.example.com")).toBe(true);
    expect(isSameOriginUrl("https://evil.example.com/a.mp4", "https://studio.example.com")).toBe(false);

    expect(validateStockDownloadUrl("https://videos.pexels.com/video-files/123/hd.mp4").ok).toBe(true);
    expect(validateStockDownloadUrl("http://169.254.169.254/latest/meta-data/").ok).toBe(false);
    expect(validateStockDownloadUrl("https://attacker.com/payload.mp4").ok).toBe(false);
  });

  it("parses raw ElevenLabs character alignment into subtitle chunks for Cloud Studio", () => {
    const raw = {
      characters: ["H", "a", "l", "o", " ", "d", "u", "n", "i", "a"],
      character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9],
      character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0],
    };
    const chunks = parseAlignmentToChunks(raw, 5);
    expect(chunks.length).toBe(1);
    expect(chunks[0].text).toBe("Halo dunia");
  });
});

describe("Cloudflare Worker API: Brand Kit -> Spec -> Heavy HOLD -> Local-Mac Claim & Safe D1 Storage", () => {
  it("enforces HOLD, never persists tokens to D1, blocks approve without QC pass, and keeps /api/health minimal", async () => {
    const db = createFakeD1();
    const bucket = createFakeR2();
    const env = {
      REELCRAFT_DB: db,
      REELCRAFT_BUCKET: bucket,
      REELCRAFT_API_TOKEN: "tok-1",
      RUNNER_HEARTBEAT_TTL_SEC: "90",
    } as unknown as CloudEnv;
    const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
    const authHeaders = {
      Authorization: "Bearer tok-1",
      "Content-Type": "application/json",
    };

    // Public /api/health must not expose runner IDs or RunPod config
    const healthRes = await handleApiRequest(
      new Request("https://studio.example.com/api/health"),
      env,
      ctx,
    );
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect(healthBody.service).toBe("reelcraft");
    expect(healthBody.contractVersion).toBe(1);
    expect(healthBody).not.toHaveProperty("runners");

    // Upsert brand kit & heavy job
    await handleApiRequest(
      new Request("https://studio.example.com/api/clients/demo-studio", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          slug: "demo-studio",
          name: "Demo Studio Detailing",
          googleDriveFolderId: "drive-folder-123",
          logoSrc: "https://cdn.example.com/logo.png",
        }),
      }),
      env,
      ctx,
    );

    await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/heavy-3d-01/spec", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          jobId: "heavy-3d-01",
          client: "demo-studio",
          contentTaskId: "task-demo-1",
          renderTarget: "auto",
          scenes: [
            {
              id: "sc-3d",
              type: "blender-3d",
              durationSec: 8,
              blender: { engine: "CYCLES", samples: 128, durationSec: 8, outputKind: "mp4" },
            },
          ],
          hook: { text: "Animasi 3D PPF", durationSec: 2 },
          outro: { bgImage: "https://cdn.example.com/outro.jpg", headline: "Hubungi kami", durationSec: 3 },
          vo: { text: "Proteksi 3D mobil mewah." },
        }),
      }),
      env,
      ctx,
    );

    // Approve before QC pass MUST fail (400)
    const earlyApprove = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/heavy-3d-01/approve", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      ctx,
    );
    expect(earlyApprove.status).toBe(400);

    // Offline local-mac -> HOLD
    const holdRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/heavy-3d-01/render", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      ctx,
    );
    expect((await holdRes.json() as { status: string }).status).toBe("waiting_for_runner");

    // Heartbeat -> queue -> verify NO secret token persisted in D1 render_runs.payload_json!
    await handleApiRequest(
      new Request("https://studio.example.com/api/runners/heartbeat", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ runnerId: "mac-runner-1", runnerType: "local-mac", hostname: "mac-runner" }),
      }),
      env,
      ctx,
    );

    const queuedRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/heavy-3d-01/render", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      }),
      env,
      ctx,
    );
    const queuedBody = (await queuedRes.json()) as { runId: string; provider: string };
    expect(queuedBody.provider).toBe("local-mac");

    const storedRun = db.renderRuns.get(queuedBody.runId);
    expect(String(storedRun?.payload_json ?? "")).not.toContain("tok-1");
    expect(String(storedRun?.payload_json ?? "")).not.toContain("callbackToken");

    // Claim job
    const claimRes = await handleApiRequest(
      new Request("https://studio.example.com/api/runners/claim", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ runnerId: "mac-runner-1" }),
      }),
      env,
      ctx,
    );
    expect((await claimRes.json() as { claimed: boolean }).claimed).toBe(true);
  });
});

describe("MCP Server JSON-RPC Protocol", () => {
  it("lists all 8 agent parity tools via tools/list", async () => {
    const client = new ReelCraftCloudClient({ baseUrl: "https://example.com", apiToken: "t" });
    const res = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, client);
    expect(res).not.toBeNull();
    const tools = (res?.result as { tools: typeof MCP_TOOLS }).tools;
    expect(tools.length).toBe(MCP_TOOLS.length);
    expect(tools.length).toBeGreaterThanOrEqual(17);
  });
});
