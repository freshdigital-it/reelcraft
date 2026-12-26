import { describe, expect, it } from "vitest";
import {
  BUILTIN_BLENDER_PRESETS,
  getBuiltinBlenderPreset,
  resolveBlenderSpecWithPreset,
} from "../src/blender-presets.js";
import type { AuthContext } from "../src/cloud/auth.js";
import type { CloudEnv } from "../src/cloud/env.js";
import { handleStudioDomainRoutes } from "../src/cloud/routes/index.js";

function createFakeDb() {
  const jobs = new Map<string, { job_id: string; client_slug: string }>([
    ["job-alpha", { job_id: "job-alpha", client_slug: "acme" }],
    ["job-beta", { job_id: "job-beta", client_slug: "other" }],
  ]);
  const gates = new Map<string, Record<string, unknown>>();
  const lexicon = new Map<string, Record<string, unknown>>();
  const presets = new Map<string, Record<string, unknown>>();

  const makeStmt = (sql: string) => {
    let args: unknown[] = [];
    const normalized = sql.replace(/\s+/g, " ").trim();
    const stmt = {
      bind(...nextArgs: unknown[]) {
        args = nextArgs;
        return stmt;
      },
      async first<T>() {
        if (normalized.includes("FROM jobs WHERE job_id = ?")) {
          return (jobs.get(String(args[0])) as T) ?? null;
        }
        if (normalized.includes("FROM job_gates WHERE job_id = ? AND gate_key = ?")) {
          return (gates.get(`${args[0]}:${args[1]}`) as T) ?? null;
        }
        return null;
      },
      async all<T>() {
        if (normalized.includes("FROM job_gates WHERE job_id = ?")) {
          const jobId = String(args[0]);
          const rows = [...gates.entries()]
            .filter(([k]) => k.startsWith(`${jobId}:`))
            .map(([, v]) => v);
          return { results: rows as T[] };
        }
        if (normalized.includes("FROM workspace_lexicon_entries WHERE workspace_slug = ?")) {
          const slug = String(args[0]);
          const rows = [...lexicon.values()].filter((r) => r.workspace_slug === slug);
          return { results: rows as T[] };
        }
        if (normalized.includes("FROM blender_presets WHERE workspace_slug = ?")) {
          const slug = String(args[0]);
          const rows = [...presets.values()].filter((r) => r.workspace_slug === slug);
          return { results: rows as T[] };
        }
        return { results: [] as T[] };
      },
      async run() {
        if (normalized.startsWith("INSERT INTO job_gates")) {
          const [
            job_id,
            gate_key,
            status,
            artifact_r2_key,
            artifact_hash,
            reviewer_user_id,
            reviewer_email,
            note,
            decided_at,
            updated_at,
          ] = args;
          const key = `${job_id}:${gate_key}`;
          const prev = gates.get(key);
          gates.set(key, {
            job_id,
            gate_key,
            status,
            artifact_r2_key: artifact_r2_key ?? prev?.artifact_r2_key ?? null,
            artifact_hash: artifact_hash ?? prev?.artifact_hash ?? null,
            reviewer_user_id,
            reviewer_email,
            note,
            decided_at,
            updated_at,
          });
        } else if (normalized.startsWith("INSERT INTO workspace_lexicon_entries")) {
          const [id, workspace_slug, term, spoken, language_code, note, created_at, updated_at] = args;
          lexicon.set(String(id), {
            id,
            workspace_slug,
            term,
            spoken,
            language_code,
            note,
            created_at,
            updated_at,
          });
        } else if (normalized.startsWith("DELETE FROM workspace_lexicon_entries")) {
          const [id, slug] = args;
          const row = lexicon.get(String(id));
          if (row && row.workspace_slug === slug) lexicon.delete(String(id));
        } else if (normalized.startsWith("INSERT INTO blender_presets")) {
          const [id, workspace_slug, slug, name, description, config_json, , updated_at] = args;
          presets.set(String(id), {
            id,
            workspace_slug,
            slug,
            name,
            description,
            config_json,
            is_builtin: 0,
            updated_at,
          });
        } else if (normalized.startsWith("DELETE FROM blender_presets")) {
          const [slug, presetSlug] = args;
          for (const [k, v] of presets.entries()) {
            if (v.workspace_slug === slug && v.slug === presetSlug && v.is_builtin === 0) {
              presets.delete(k);
            }
          }
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
    return stmt;
  };

  return {
    prepare(sql: string) {
      return makeStmt(sql);
    },
  } as unknown as D1Database;
}

function makeAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    authenticated: true,
    kind: "session",
    identity: "editor@example.com",
    userId: "user-1",
    isPlatformAdmin: false,
    isSuperAdmin: false,
    activeWorkspaceSlug: "acme",
    memberships: [
      {
        workspace_slug: "acme",
        user_id: "user-1",
        role: "editor",
        can_use_studio: 1,
        can_manage_media_library: 1,
        can_override_cloud_gpu: 0,
        can_approve_media: 1,
        created_at: "2026-12-26T00:00:00.000Z",
      },
    ],
    capabilities: {
      useStudio: true,
      manageMediaLibrary: true,
      overrideCloudGpu: false,
      approveMedia: true,
    },
    ...overrides,
  } as AuthContext;
}

describe("v4 Blender presets", () => {
  it("exposes all 3 built-in presets with AgX color transform", () => {
    expect(BUILTIN_BLENDER_PRESETS.map((p) => p.slug)).toEqual([
      "explainer-9x16",
      "packshot-studio",
      "cad-turntable",
    ]);
    for (const preset of BUILTIN_BLENDER_PRESETS) {
      expect(preset.config.colorTransform).toBe("AgX");
    }
    expect(getBuiltinBlenderPreset("packshot-studio")?.config.transparentBg).toBe(true);
  });

  it("merges scene overrides on top of a named preset without mutating base", () => {
    const resolved = resolveBlenderSpecWithPreset("explainer-9x16", {
      samples: 64,
      params: { accentHex: "#FF0055" },
    });
    expect(resolved.engine).toBe("EEVEE");
    expect(resolved.samples).toBe(64);
    expect(resolved.params?.accentHex).toBe("#FF0055");
    expect(resolved.params?.cameraDistance).toBe(3.4);
    expect(getBuiltinBlenderPreset("explainer-9x16")?.config.samples).toBe(24);
  });
});

describe("v4 domain routes (gates, lexicon, blender-presets)", () => {
  it("handles gate default listing, approval RBAC, and tenant isolation", async () => {
    const env = { REELCRAFT_DB: createFakeDb() } as unknown as CloudEnv;
    const auth = makeAuth();

    const getUrl = new URL("https://studio.test/api/jobs/job-alpha/gates");
    const getResp = await handleStudioDomainRoutes(new Request(getUrl), env, getUrl.pathname, getUrl, auth);
    expect(getResp?.status).toBe(200);
    const initial = (await getResp!.json()) as { gates: Record<string, { status: string }> };
    expect(initial.gates.vo.status).toBe("pending");
    expect(initial.gates.contact_sheet.status).toBe("pending");

    // Cross-tenant denied
    const otherUrl = new URL("https://studio.test/api/jobs/job-beta/gates");
    const otherResp = await handleStudioDomainRoutes(new Request(otherUrl), env, otherUrl.pathname, otherUrl, auth);
    expect(otherResp?.status).toBe(403);

    // Missing approveMedia capability denied on approve
    const noApproveAuth = makeAuth({
      memberships: [
        {
          workspace_slug: "acme",
          user_id: "user-1",
          role: "editor",
          can_use_studio: 1,
          can_manage_media_library: 1,
          can_override_cloud_gpu: 0,
          can_approve_media: 0,
          created_at: "2026-12-26T00:00:00.000Z",
        },
      ],
      capabilities: {
        useStudio: true,
        manageMediaLibrary: true,
        overrideCloudGpu: false,
        approveMedia: false,
      },
    });
    const putUrl = new URL("https://studio.test/api/jobs/job-alpha/gates/vo");
    const deniedResp = await handleStudioDomainRoutes(
      new Request(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "approved", note: "Sounds great" }),
      }),
      env,
      putUrl.pathname,
      putUrl,
      noApproveAuth,
    );
    expect(deniedResp?.status).toBe(403);

    // Authorized approval succeeds
    const okResp = await handleStudioDomainRoutes(
      new Request(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "approved", note: "VO locked" }),
      }),
      env,
      putUrl.pathname,
      putUrl,
      auth,
    );
    expect(okResp?.status).toBe(200);
    const updated = (await okResp!.json()) as { gate: { status: string; note: string; reviewerEmail: string } };
    expect(updated.gate.status).toBe("approved");
    expect(updated.gate.note).toBe("VO locked");
    expect(updated.gate.reviewerEmail).toBe("editor@example.com");
  });

  it("handles workspace pronunciation lexicon CRUD", async () => {
    const env = { REELCRAFT_DB: createFakeDb() } as unknown as CloudEnv;
    const auth = makeAuth();

    const baseUrl = new URL("https://studio.test/api/clients/acme/lexicon");
    const putResp = await handleStudioDomainRoutes(
      new Request(baseUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            { term: "BMW", spoken: "Bi Em Dabelyu", languageCode: "id-ID" },
            { term: "Hyrox", spoken: "Hai-roks", languageCode: "id-ID" },
          ],
        }),
      }),
      env,
      baseUrl.pathname,
      baseUrl,
      auth,
    );
    expect(putResp?.status).toBe(200);

    const listResp = await handleStudioDomainRoutes(new Request(baseUrl), env, baseUrl.pathname, baseUrl, auth);
    const listData = (await listResp!.json()) as { entries: Array<{ id: string; term: string }> };
    expect(listData.entries).toHaveLength(2);

    const delUrl = new URL(`https://studio.test/api/clients/acme/lexicon/${listData.entries[0].id}`);
    const delResp = await handleStudioDomainRoutes(
      new Request(delUrl, { method: "DELETE" }),
      env,
      delUrl.pathname,
      delUrl,
      auth,
    );
    expect(delResp?.status).toBe(200);

    const afterResp = await handleStudioDomainRoutes(new Request(baseUrl), env, baseUrl.pathname, baseUrl, auth);
    const afterData = (await afterResp!.json()) as { entries: Array<{ id: string }> };
    expect(afterData.entries).toHaveLength(1);
  });

  it("returns built-in and workspace custom blender presets", async () => {
    const env = { REELCRAFT_DB: createFakeDb() } as unknown as CloudEnv;
    const auth = makeAuth();

    const putUrl = new URL("https://studio.test/api/clients/acme/blender-presets");
    const putResp = await handleStudioDomainRoutes(
      new Request(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "acme-hero",
          name: "ACME Hero Shot",
          config: {
            engine: "CYCLES",
            device: "METAL",
            samples: 48,
            colorTransform: "AgX",
            width: 1080,
            height: 1920,
            fps: 30,
            transparentBg: true,
          },
        }),
      }),
      env,
      putUrl.pathname,
      putUrl,
      auth,
    );
    expect(putResp?.status).toBe(200);

    const listUrl = new URL("https://studio.test/api/blender-presets?client=acme");
    const listResp = await handleStudioDomainRoutes(new Request(listUrl), env, listUrl.pathname, listUrl, auth);
    expect(listResp?.status).toBe(200);
    const data = (await listResp!.json()) as { presets: Array<{ slug: string; isBuiltin: boolean }> };
    expect(data.presets.some((p) => p.slug === "explainer-9x16" && p.isBuiltin)).toBe(true);
    expect(data.presets.some((p) => p.slug === "acme-hero" && !p.isBuiltin)).toBe(true);
  });
});
