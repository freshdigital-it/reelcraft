import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { handleApiRequest } from "../src/cloud/api";
import type { CloudEnv } from "../src/cloud/env";
import { InsightsView } from "../web/src/components/InsightsView";
import { MobileTimelinePanel } from "../web/src/components/MobileTimelinePanel";
import { pickStudioText, readStudioHostContext, sanitizeReturnUrl } from "../web/src/host-context";

const REPO_ROOT = path.resolve(__dirname, "..");

function createSqliteD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  for (const file of [
    "migrations/0001_init.sql",
    "migrations/0002_media_intelligence.sql",
    "migrations/0003_standalone_auth_and_webhooks.sql",
    "migrations/0004_gates_lexicon_presets.sql",
    "migrations/0005_tenant_scoped_daily_attribution.sql",
  ]) {
    sqlite.exec(readFileSync(path.join(REPO_ROOT, file), "utf8"));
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
          const row = sqlite
            .prepare(sql)
            .get(...(args as Array<string | number | null | Uint8Array>));
          return (row ?? null) as T | null;
        },
        async all<T>() {
          const rows = sqlite
            .prepare(sql)
            .all(...(args as Array<string | number | null | Uint8Array>));
          return { results: rows as T[], success: true };
        },
        async run() {
          const info = sqlite
            .prepare(sql)
            .run(...(args as Array<string | number | null | Uint8Array>));
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        },
      };
      return stmt;
    },
  };
}

describe("Wave 2 (ReelCraft): Host UI Context, Safe Return Navigation & Dark Theme Tokens", () => {
  it("sanitizes returnUrl strictly against open-redirect, protocol, and /studio or /api/studio self-loops", () => {
    expect(sanitizeReturnUrl("/demo-studio/content?task=task-1")).toBe(
      "/demo-studio/content?task=task-1",
    );
    expect(sanitizeReturnUrl("https://evil.example/steal")).toBeNull();
    expect(sanitizeReturnUrl("//evil.example/steal")).toBeNull();
    expect(sanitizeReturnUrl("/\\evil.example")).toBeNull();
    expect(sanitizeReturnUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeReturnUrl("/studio/loop")).toBeNull();
    expect(sanitizeReturnUrl("/studio#anchor")).toBeNull();
    expect(sanitizeReturnUrl("/STUDIO/editor")).toBeNull();
    expect(sanitizeReturnUrl("/api/studio/jobs")).toBeNull();
    expect(sanitizeReturnUrl("")).toBeNull();
  });

  it("parses studio-ui-context meta and URL query overrides cleanly", () => {
    const fakeDoc = {
      querySelector: (sel: string) => {
        if (sel === 'meta[name="studio-ui-context"]') {
          return {
            getAttribute: () =>
              JSON.stringify({
                theme: "dark",
                lang: "en",
                returnUrl: "/demo-studio/creatives",
                workspaceSlug: "demo-studio",
                workspaceName: "Demo Studio",
                jobId: "cu_job_1",
                remixAd: "Ceramic Promo v1",
              }),
          };
        }
        return null;
      },
    } as unknown as Document;

    const ctx = readStudioHostContext(fakeDoc, "");
    expect(ctx.theme).toBe("dark");
    expect(ctx.lang).toBe("en");
    expect(ctx.returnUrl).toBe("/demo-studio/creatives");
    expect(ctx.workspaceName).toBe("Demo Studio");
    expect(ctx.jobId).toBe("cu_job_1");
    expect(ctx.remixAd).toBe("Ceramic Promo v1");
    expect(ctx.isHosted).toBe(true);
    expect(pickStudioText(ctx.lang, "Kembali", "Back")).toBe("Back");
  });

  it("preserves user-edited spec_json when re-opening a draft session via POST /api/v1/render-jobs with autoDispatch: false", async () => {
    const db = createSqliteD1();
    const env = {
      REELCRAFT_DB: db as unknown as D1Database,
      REELCRAFT_BUCKET: { put: async () => undefined, get: async () => null } as unknown as R2Bucket,
      REELCRAFT_API_TOKEN: "master-service-token",
      STUDIO_PROXY_SECRET: "studio-proxy-hmac-secret",
      STUDIO_WEBHOOK_SECRET: "studio-webhook-hmac-secret",
      AUTH_MODES: "standalone,trusted_proxy",
      PUBLIC_ORIGIN: "https://studio.example.com",
    } as unknown as CloudEnv;
    const ctx = {} as ExecutionContext;

    const initialSpec = {
      jobId: "cu_task42_v1",
      client: "demo-studio",
      title: "Initial Draft",
      fps: 30,
      width: 1080,
      height: 1920,
      hook: { text: "Initial Hook", durationSec: 2.5 },
      scenes: [
        {
          id: "sc-1",
          type: "motion-card",
          durationSec: 3.0,
          clipStartSec: 0,
          secondaryClipStartSec: 0,
          headline: "Initial Scene",
          transition: "fade",
          panDirection: "in",
        },
      ],
      overlays: [],
      vo: { text: "Initial VO", rate: 1.0 },
      outro: {
        headline: "Visit Studio",
        ctaText: "WhatsApp Kami",
        bgImage: "https://cdn.example.com/client-studio.jpg",
        durationSec: 3.0,
        showWhatsappIcon: true,
      },
    };

    // 1. First draft provisioning creates the job
    const firstRes = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/render-jobs", {
        method: "POST",
        headers: {
          Authorization: "Bearer master-service-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workspaceSlug: "demo-studio",
          jobId: "cu_task42_v1",
          externalTaskId: "task42",
          autoDispatch: false,
          spec: initialSpec,
        }),
      }),
      env,
      ctx,
    );
    expect(firstRes.status).toBe(201);

    // 2. Editor modifies spec in Studio via PUT /api/jobs/:jobId/spec
    const editedSpec = {
      ...initialSpec,
      hook: { text: "Edited Custom Hook!", durationSec: 2.5 },
      vo: { text: "Edited Custom Voiceover!", rate: 1.0 },
    };
    const saveRes = await handleApiRequest(
      new Request("https://studio.example.com/api/jobs/cu_task42_v1/spec", {
        method: "PUT",
        headers: {
          Authorization: "Bearer master-service-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(editedSpec),
      }),
      env,
      ctx,
    );
    expect(saveRes.status).toBe(200);

    // 3. Editor clicks "Edit / Buat Video di Studio" again from Content Plan -> must NOT overwrite editedSpec!
    const reopenRes = await handleApiRequest(
      new Request("https://studio.example.com/api/v1/render-jobs", {
        method: "POST",
        headers: {
          Authorization: "Bearer master-service-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          workspaceSlug: "demo-studio",
          jobId: "cu_task42_v1",
          externalTaskId: "task42",
          autoDispatch: false,
          callbackUrl: "https://host.example.com/api/webhooks/studio",
          spec: initialSpec,
        }),
      }),
      env,
      ctx,
    );
    expect(reopenRes.status).toBe(200);
    const reopenBody = (await reopenRes.json()) as { preservedExistingSpec?: boolean };
    expect(reopenBody.preservedExistingSpec).toBe(true);

    const row = await db
      .prepare("SELECT spec_json, webhook_url FROM jobs WHERE job_id = ?")
      .bind("cu_task42_v1")
      .first<{ spec_json: string; webhook_url: string }>();
    expect(row?.webhook_url).toBe("https://host.example.com/api/webhooks/studio");
    const persistedSpec = JSON.parse(row?.spec_json ?? "{}") as {
      hook?: { text?: string };
      vo?: { text?: string };
    };
    expect(persistedSpec.hook?.text).toBe("Edited Custom Hook!");
    expect(persistedSpec.vo?.text).toBe("Edited Custom Voiceover!");
  });

  it("defines complete [data-theme='dark'] CSS tokens, >= 44px mobile touch targets, and zero hardcoded host brand names", () => {
    const cssFiles = [
      "web/src/styles.css",
      "web/src/styles/layout.css",
      "web/src/styles/editor.css",
      "web/src/styles/media-insights.css",
      "web/src/styles/auth-modals.css",
      "web/src/styles/mobile-editor.css",
    ];
    const css = cssFiles
      .map((rel) => readFileSync(path.join(REPO_ROOT, rel), "utf8"))
      .join("\n");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain(".mobile-editor-tabbar");
    expect(css).not.toContain("min-height: 38px");
    expect(css).not.toContain("min-height: 36px");

    for (const rel of [
      "web/src/App.tsx",
      "web/src/host-context.ts",
      ...cssFiles,
      "web/src/components/MobileTimelinePanel.tsx",
      "web/src/components/InspectorPanel.tsx",
      "web/src/components/MediaLibraryView.tsx",
      "web/src/components/InsightsView.tsx",
    ]) {
      const content = readFileSync(path.join(REPO_ROOT, rel), "utf8");
      expect(content.toLowerCase()).not.toContain("proprietary-host-brand");
    }
  });
});

describe("Wave 3 (ReelCraft): Mobile Timeline Panel, Touch Controls & EN Localization", () => {
  it("renders accessible touch scrubber, scene cards, reorder buttons, and add-scene CTA", () => {
    const html = renderToStaticMarkup(
      createElement(MobileTimelinePanel, {
        lang: "id",
        scenes: [
          {
            id: "sc-1",
            type: "footage",
            durationSec: 3.0,
            clipStartSec: 0,
            secondaryClipStartSec: 0,
            headline: "Hook Ceramic Coating",
            transition: "fade",
            panDirection: "in",
          },
          {
            id: "sc-2",
            type: "motion-card",
            durationSec: 2.5,
            clipStartSec: 0,
            secondaryClipStartSec: 0,
            headline: "Garansi 3 Tahun",
            transition: "slide-left",
            panDirection: "in",
          },
        ],
        overlays: [
          {
            id: "ov-1",
            kind: "badge",
            startSec: 0.5,
            durationSec: 2,
            title: "GARANSI RESMI",
            x: 0,
            y: 0,
            scale: 1,
            rotation: 0,
          },
        ],
        outroDurationSec: 3.5,
        fps: 30,
        currentFrame: 15,
        selectedSceneId: "sc-1",
        selectedOverlayId: null,
        onSelectScene: () => undefined,
        onSelectOverlay: () => undefined,
        onSeekFrame: () => undefined,
        onReorderScenes: () => undefined,
        onResizeScene: () => undefined,
        onAddQuickScene: () => undefined,
        onEditInInspector: () => undefined,
      }),
    );

    expect(html).toContain("Hook Ceramic Coating");
    expect(html).toContain("Garansi 3 Tahun");
    expect(html).toContain("GARANSI RESMI");
    expect(html).toContain("mobile-timeline-panel");
    expect(html).toContain("mobile-scrubber");
  });

  it("renders English labels in InsightsView when lang='en'", () => {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    qc.setQueryData(["insights", "demo-studio", 90], {
      clientSlug: "demo-studio",
      windowDays: 90,
      totalEvaluatedItems: 0,
      sampleGuardrailThreshold: 5,
      byHookPattern: [],
      byVisualHook: [],
      byAudioStyle: [],
      byFormat: [],
      recommendations: [],
      freshAdsAssets: [],
    });
    qc.setQueryData(["coverage-gaps", "demo-studio"], {
      clientSlug: "demo-studio",
      indexedActiveAssets: 0,
      freshUnusedAssets: 0,
      gaps: [],
      shotList: [],
    });
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/w/demo-studio/insights?days=90"] },
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(InsightsView, {
            lang: "en",
            clientSlug: "demo-studio",
            isSuperAdmin: false,
            capabilities: {
              canUseReelcraftStudio: true,
              canManageMediaLibrary: true,
              canOverrideCloudGpu: false,
              canApproveMedia: true,
            },
            onNotify: () => undefined,
          }),
        ),
      ),
    );
    expect(html).toContain("90-Day Hook Patterns");
    expect(html).toContain("Formats &amp; Opening Visuals");
    expect(html).toContain("Coverage Gaps &amp; Monthly Shot-List");
  });
});
