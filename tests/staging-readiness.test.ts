import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class DurableObject {},
}));

import type { CloudEnv } from "../src/cloud/env.js";
import worker from "../src/cloud/worker.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function readJsonc(relPath: string): Record<string, unknown> {
  const raw = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
}

const dummyCtx = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

function makeBaseEnv(overrides: Partial<CloudEnv> = {}): CloudEnv {
  return {
    PUBLIC_ORIGIN: "https://staging-studio.example.com",
    AUTH_MODES: "standalone,trusted_proxy",
    RUNNER_HEARTBEAT_TTL_SEC: "90",
    ...overrides,
  } as unknown as CloudEnv;
}

describe("Staging readiness config (wrangler.staging.jsonc)", () => {
  it("has zero overlap with production wrangler.jsonc bindings and sets STAGING_NOINDEX", () => {
    const prod = readJsonc("wrangler.jsonc");
    const staging = readJsonc("wrangler.staging.jsonc");

    expect(staging.name).toBe("reelcraft-staging");
    expect(staging.name).not.toBe(prod.name);

    const prodVars = prod.vars as Record<string, string>;
    const stagingVars = staging.vars as Record<string, string>;
    expect(stagingVars.PUBLIC_ORIGIN).toBe("https://staging-studio.example.com");
    expect(stagingVars.PUBLIC_ORIGIN).not.toBe(prodVars.PUBLIC_ORIGIN);
    expect(stagingVars.STAGING_NOINDEX).toBe("true");

    const stagingAssets = staging.assets as { run_worker_first?: string[] };
    expect(stagingAssets.run_worker_first).toContain("/*");

    const prodD1 = (prod.d1_databases as Array<Record<string, string>>)[0];
    const stagingD1 = (staging.d1_databases as Array<Record<string, string>>)[0];
    expect(stagingD1.database_name).toBe("reelcraft-db-staging");
    expect(stagingD1.database_name).not.toBe(prodD1.database_name);
    expect(stagingD1.database_id.length).toBeGreaterThan(0);
    expect(stagingD1.database_id).not.toBe(prodD1.database_id);

    const prodR2 = (prod.r2_buckets as Array<Record<string, string>>)[0];
    const stagingR2 = (staging.r2_buckets as Array<Record<string, string>>)[0];
    expect(stagingR2.bucket_name).toBe("reelcraft-media-staging");
    expect(stagingR2.bucket_name).not.toBe(prodR2.bucket_name);

    const prodVec = (prod.vectorize as Array<Record<string, string>>)[0];
    const stagingVec = (staging.vectorize as Array<Record<string, string>>)[0];
    expect(stagingVec.index_name).toBe("reelcraft-assets-staging");
    expect(stagingVec.index_name).not.toBe(prodVec.index_name);
  });
});

describe("Staging X-Robots-Tag: noindex, nofollow header", () => {
  it("emits X-Robots-Tag on /api/health, HTML, redirect 302, and error 500 when STAGING_NOINDEX='true'", async () => {
    const envWithAssets = makeBaseEnv({
      STAGING_NOINDEX: "true",
      ASSETS: {
        fetch: async () =>
          new Response("<!doctype html><html><body>Studio</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      } as unknown as Fetcher,
    });

    // 1. /api/health
    const healthResp = await worker.fetch(
      new Request("https://staging-studio.example.com/api/health"),
      envWithAssets,
      dummyCtx,
    );
    expect(healthResp.status).toBe(200);
    expect(healthResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 2. HTML asset response
    const htmlResp = await worker.fetch(
      new Request("https://staging-studio.example.com/"),
      envWithAssets,
      dummyCtx,
    );
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 3. Redirect 302
    const redirectEnv = makeBaseEnv({
      STAGING_NOINDEX: "true",
      TRUSTED_PROXY_REDIRECT_URL: "https://portal.example.com/login",
    });
    const redirectResp = await worker.fetch(
      new Request("https://staging-studio.example.com/"),
      redirectEnv,
      dummyCtx,
    );
    expect(redirectResp.status).toBe(302);
    expect(redirectResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 4. Error 500 (unhandled error inside handleApiRequest caught by worker.fetch)
    const throwingEnv = makeBaseEnv({ STAGING_NOINDEX: "true" });
    Object.defineProperty(throwingEnv, "AUTH_MODES", {
      get() {
        throw new Error("Simulated internal failure");
      },
    });
    const errResp = await worker.fetch(
      new Request("https://staging-studio.example.com/api/health"),
      throwingEnv,
      dummyCtx,
    );
    expect(errResp.status).toBe(500);
    expect(errResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 5. Unauthorized 401 (/api/me)
    const unauthResp = await worker.fetch(
      new Request("https://staging-studio.example.com/api/me"),
      envWithAssets,
      dummyCtx,
    );
    expect(unauthResp.status).toBe(401);
    expect(unauthResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 6. Not Found 404 (/api/nonexistent with valid service token)
    const tokenEnv = makeBaseEnv({
      STAGING_NOINDEX: "true",
      REELCRAFT_API_TOKEN: "test-staging-service-token-32-chars",
    });
    const notFoundResp = await worker.fetch(
      new Request("https://staging-studio.example.com/api/nonexistent", {
        headers: { Authorization: "Bearer test-staging-service-token-32-chars" },
      }),
      tokenEnv,
      dummyCtx,
    );
    expect(notFoundResp.status).toBe(404);
    expect(notFoundResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");

    // 7. Malformed URL encoding 400 (/api/%E0%A4%A)
    const malformedResp = await worker.fetch(
      new Request("https://staging-studio.example.com/api/%E0%A4%A"),
      envWithAssets,
      dummyCtx,
    );
    expect(malformedResp.status).toBe(400);
    expect(malformedResp.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("omits X-Robots-Tag when STAGING_NOINDEX is unset or 'false'", async () => {
    const envWithAssets = makeBaseEnv({
      ASSETS: {
        fetch: async () =>
          new Response("<!doctype html><html><body>Studio</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      } as unknown as Fetcher,
    });

    const healthResp = await worker.fetch(
      new Request("https://studio.example.com/api/health"),
      envWithAssets,
      dummyCtx,
    );
    expect(healthResp.status).toBe(200);
    expect(healthResp.headers.get("X-Robots-Tag")).toBeNull();

    const falseEnv = makeBaseEnv({ STAGING_NOINDEX: "false" });
    const falseHealthResp = await worker.fetch(
      new Request("https://studio.example.com/api/health"),
      falseEnv,
      dummyCtx,
    );
    expect(falseHealthResp.status).toBe(200);
    expect(falseHealthResp.headers.get("X-Robots-Tag")).toBeNull();

    const htmlResp = await worker.fetch(
      new Request("https://studio.example.com/"),
      envWithAssets,
      dummyCtx,
    );
    expect(htmlResp.status).toBe(200);
    expect(htmlResp.headers.get("X-Robots-Tag")).toBeNull();

    const throwingEnv = makeBaseEnv();
    Object.defineProperty(throwingEnv, "AUTH_MODES", {
      get() {
        throw new Error("Simulated internal failure");
      },
    });
    const errResp = await worker.fetch(
      new Request("https://studio.example.com/api/health"),
      throwingEnv,
      dummyCtx,
    );
    expect(errResp.status).toBe(500);
    expect(errResp.headers.get("X-Robots-Tag")).toBeNull();
  });
});
