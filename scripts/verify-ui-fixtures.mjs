import zlib from "node:zlib";

// Precompute CRC32 table once for valid RGB PNG generation (zero external deps).
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * Generates a valid 128x128 2x2 quadrant colored PNG representing 0%, 33%, 66%, 100% frames
 * strictly for headless Playwright UI loopback verification (never shipped to production).
 */
export function buildMockContactSheetPng() {
  const width = 128;
  const height = 128;
  const raw = Buffer.alloc(height * (1 + width * 3));
  const palette = [
    [30, 64, 175], // top-left: cobalt blue (0%)
    [15, 118, 110], // top-right: teal (33%)
    [180, 83, 9], // bottom-left: amber (66%)
    [190, 18, 60], // bottom-right: crimson (100%)
  ];
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0; // filter: none
    const qy = y < height / 2 ? 0 : 1;
    for (let x = 0; x < width; x += 1) {
      const qx = x < width / 2 ? 0 : 1;
      const isDivider = Math.abs(x - width / 2) <= 1 || Math.abs(y - height / 2) <= 1;
      const [r, g, b] = isDivider ? [15, 23, 42] : palette[qy * 2 + qx];
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export const MOCK_SVG_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#1e293b"/><text x="60" y="25" font-family="Arial,sans-serif" font-size="14" font-weight="700" fill="#f8fafc" text-anchor="middle">DEMO</text></svg>`;

export function buildMockFixtures(opts = {}) {
  const now = "2026-12-27T07:00:00.000Z";
  const hasDemoMp4 = Boolean(opts.hasDemoMp4);
  const brand = {
    slug: "demo-studio",
    name: "Demo Studio",
    locale: "id",
    googleDriveFolderId: "1abcDEFdemoFolderId99",
    primaryColor: "#BC1F2D",
    accentColor: "#E53945",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    fontFamily: "Inter, system-ui, sans-serif",
    logoSrc: "/media/brands/demo-studio/logo.svg",
    whatsappCtaLabel: "Konsultasi via WhatsApp (Link di Bio)",
    locationFooter: "Jakarta Selatan",
    visualPolicy: {
      forbidOverlaySubtitle: true,
      forbidDarkMotionCards: false,
      forbidHookCalloutOverlap: true,
      blender3dMode: "full_except_hook_outro",
      defaultSubjectScope: "single",
      requireBeatSyncVo: false,
      requireAsrGate: true,
      requireVisionCritic: false,
    },
  };
  const scenes = [
    {
      id: "s1-intro",
      type: "motion-card",
      durationSec: 3.5,
      clipStartSec: 0,
      secondaryClipStartSec: 0,
      headline: "Hook Pembuka",
      body: "Solusi cepat untuk konten vertikal 9:16.",
      voText: "Simak panduan singkat perlindungan cat mobil mulai Rp 3 jutaan.",
      transition: "fade",
      panDirection: "in",
    },
    {
      id: "s2-3d",
      type: "blender-3d",
      durationSec: 4,
      clipStartSec: 0,
      secondaryClipStartSec: 0,
      headline: "Exploded Layers 3D",
      voText: "Tiga lapisan PPF menahan goresan ringan dan sinar UV.",
      transition: "fade",
      panDirection: "in",
      blender: {
        preset: "exploded-layers",
        colorTransform: "AgX",
        engine: "EEVEE",
        samples: 32,
        durationSec: 4,
        fps: 30,
        width: 1080,
        height: 1920,
        outputKind: "mp4",
        transparentBg: false,
      },
    },
  ];
  const spec = {
    jobId: "job-demo-01",
    client: "demo-studio",
    template: "SceneComposer",
    fps: 30,
    width: 1080,
    height: 1920,
    scenes,
    overlays: [],
    hook: { text: "Lindungi Cat Mobil Sejak Hari Pertama", durationSec: 2.5 },
    outro: { bgImage: "", cropAnchor: "center", safeZoom: 1, headline: "Konsultasi Sekarang", durationSec: 3 },
    vo: {
      text: "Simak panduan singkat perlindungan cat mobil mulai Rp 3 jutaan.",
      voiceId: "voice-demo-id",
      languageCode: "id",
    },
    subtitle: { maxWordsPerChunk: 4, yOffset: 0 },
  };
  const qcPass = {
    file: "job-demo-02.mp4",
    durationSec: 10.5,
    sizeMiB: 4.8,
    integratedLufs: -16.0,
    truePeakDb: -2.3,
    passed: true,
    reasons: [],
  };
  // Consistent fixtures: unrendered job-demo-01 has no mp4/qcReport; rendered job-demo-02 has both.
  const jobSummary1 = {
    jobId: "job-demo-01",
    spec,
    qcReport: null,
    approved: false,
    hasMp4: false,
    hasContactSheet: true,
    renderState: { status: "idle", provider: null, tier: "heavy", holdReason: null, logs: [], updatedAt: now },
  };
  const jobSummary2 = {
    jobId: "job-demo-02",
    spec: { ...spec, jobId: "job-demo-02", hook: { text: "Turntable Produk 3D 15 Detik", durationSec: 2.2 } },
    qcReport: qcPass,
    approved: true,
    hasMp4: hasDemoMp4,
    hasContactSheet: true,
    renderState: { status: "done", provider: "local-mac", tier: "heavy", holdReason: null, logs: ["Done"], updatedAt: now },
  };
  const jobDetailBase = {
    brand,
    scenes,
    chunks: [],
    sceneMediaMap: {},
    overlayMediaMap: {},
    logoSrc: brand.logoSrc,
    outroBgSrc: "",
    voAudioSrc: undefined,
    reportingMediaId: null,
    contactSheetUrl: "/media/jobs/job-demo-01/contact-sheet.png",
    workload: { tier: "heavy", requiresBlender: true, reasons: ["blender-3d scene"] },
    runnerAvailability: { localMacOnline: true, localMacRunnerId: "mac-local", runpodConfigured: false },
  };
  const jobDetail1 = {
    ...jobDetailBase,
    jobId: "job-demo-01",
    spec,
    qcReport: null,
    approved: false,
    mp4Url: null,
    renderState: jobSummary1.renderState,
  };
  const jobDetail2 = {
    ...jobDetailBase,
    jobId: "job-demo-02",
    spec: jobSummary2.spec,
    qcReport: qcPass,
    approved: true,
    mp4Url: hasDemoMp4 ? "/media/jobs/job-demo-02/job-demo-02.mp4" : null,
    renderState: jobSummary2.renderState,
  };
  const assets3d = [
    {
      assetId: "a3d_demo_bottle_01",
      workspaceSlug: "demo-studio",
      name: "Serum Bottle Hero",
      format: "glb",
      r2Key: "assets3d/demo-studio/a3d_demo_bottle_01.glb",
      downloadUrl: "/media/assets3d%2Fdemo-studio%2Fa3d_demo_bottle_01.glb",
      thumbnailUrl: "/media/assets3d%2Fdemo-studio%2Fa3d_demo_bottle_01-thumb.png",
      sizeBytes: 1_843_200,
      tags: ["packshot", "hero", "skincare"],
      notes: "PBR metallic cap with AgX glass shader.",
      createdAt: now,
      updatedAt: now,
    },
    {
      assetId: "a3d_demo_ppf_02",
      workspaceSlug: "demo-studio",
      name: "PPF Layers Assembly",
      format: "blend",
      r2Key: "assets3d/demo-studio/a3d_demo_ppf_02.blend",
      downloadUrl: "/media/assets3d%2Fdemo-studio%2Fa3d_demo_ppf_02.blend",
      thumbnailUrl: null,
      sizeBytes: 6_420_000,
      tags: ["explainer", "ppf"],
      notes: "Blender 4.2 exploded layer rig with camera keyframes.",
      createdAt: now,
      updatedAt: now,
    },
  ];
  return { now, brand, jobSummary1, jobSummary2, jobDetail1, jobDetail2, assets3d };
}

export function resolveMockApiResponse(pathname, fx, searchParams) {
  if (pathname === "/api/me") {
    return {
      authenticated: true,
      kind: "trusted-proxy",
      identity: "qa@demo.test",
      userId: "u-qa",
      displayName: "QA Reviewer",
      tenantSlug: "demo-studio",
      workspaceSlug: "demo-studio",
      isSuperAdmin: true,
      isPlatformAdmin: true,
      requires2fa: false,
      totpEnabled: false,
      workspaces: [{ slug: "demo-studio", role: "owner" }],
      capabilities: {
        canUseReelcraftStudio: true,
        canManageMediaLibrary: true,
        canOverrideCloudGpu: true,
        canApproveMedia: true,
      },
    };
  }
  if (pathname === "/api/auth/config") {
    return {
      standaloneEnabled: true,
      trustedProxyEnabled: true,
      googleOAuthEnabled: false,
      totpSupported: true,
      publicSignupEnabled: false,
    };
  }
  if (pathname === "/api/clients") return { brands: [fx.brand] };
  if (pathname === "/api/jobs") return { jobs: [fx.jobSummary1, fx.jobSummary2] };
  if (pathname === "/api/jobs/job-demo-01") return fx.jobDetail1;
  if (pathname === "/api/jobs/job-demo-02") return fx.jobDetail2;
  if (pathname.endsWith("/gates")) {
    const jobId = pathname.split("/")[3] || "job-demo-01";
    const approved = jobId === "job-demo-02";
    return {
      ok: true,
      jobId,
      gates: {
        vo: {
          jobId,
          gateKey: "vo",
          status: approved ? "approved" : "in_review",
          artifactR2Key: null,
          artifactHash: null,
          reviewerUserId: approved ? "u-qa" : null,
          reviewerEmail: approved ? "qa@demo.test" : null,
          note: null,
          decidedAt: approved ? fx.now : null,
          updatedAt: fx.now,
        },
        contact_sheet: {
          jobId,
          gateKey: "contact_sheet",
          status: approved ? "approved" : "in_review",
          artifactR2Key: "jobs/job-demo-01/contact-sheet.png",
          artifactHash: "demo12345678",
          reviewerUserId: approved ? "u-qa" : null,
          reviewerEmail: approved ? "qa@demo.test" : null,
          note: null,
          decidedAt: approved ? fx.now : null,
          updatedAt: fx.now,
        },
        final_qc: {
          jobId,
          gateKey: "final_qc",
          status: approved ? "approved" : "pending",
          artifactR2Key: null,
          artifactHash: null,
          reviewerUserId: approved ? "u-qa" : null,
          reviewerEmail: approved ? "qa@demo.test" : null,
          note: null,
          decidedAt: approved ? fx.now : null,
          updatedAt: approved ? fx.now : "",
        },
      },
      order: ["vo", "contact_sheet", "final_qc"],
    };
  }
  if (pathname.includes("/lexicon")) {
    return {
      ok: true,
      clientSlug: "demo-studio",
      entries: [
        { id: "lex-ppf", workspaceSlug: "demo-studio", term: "PPF", spoken: "pe pe ef", languageCode: "id-ID", note: "Film acronym", updatedAt: fx.now },
        { id: "lex-agx", workspaceSlug: "demo-studio", term: "AgX", spoken: "ei ji eks", languageCode: "id-ID", note: "Color transform", updatedAt: fx.now },
      ],
    };
  }
  if (pathname === "/api/blender-presets") {
    return {
      ok: true,
      presets: [
        {
          id: "builtin_cad-turntable",
          workspaceSlug: null,
          slug: "cad-turntable",
          name: "CAD Turntable",
          description: "360 studio turntable preset",
          config: { preset: "turntable", engine: "EEVEE", samples: 32, colorTransform: "AgX", durationSec: 3, transparentBg: false },
          isBuiltin: true,
          updatedAt: "",
        },
        {
          id: "builtin_explainer-9x16",
          workspaceSlug: null,
          slug: "explainer-9x16",
          name: "Explainer 9:16",
          description: "Vertical 9:16 3D explainer scene with AgX color transform and fast EEVEE preview.",
          config: { preset: "turntable", engine: "EEVEE", samples: 24, colorTransform: "AgX", durationSec: 3, transparentBg: false },
          isBuiltin: true,
          updatedAt: "",
        },
      ],
    };
  }
  if (pathname.includes("/catalog")) return { assets: [] };
  if (pathname.includes("/3d-assets")) {
    const fmt = (searchParams?.get("format") ?? "").trim().toLowerCase();
    const q = (searchParams?.get("q") ?? "").trim().toLowerCase();
    const filtered = (fx.assets3d ?? []).filter((asset) => {
      if (fmt && asset.format !== fmt) return false;
      if (q) {
        const hay = `${asset.name} ${asset.format} ${asset.tags.join(" ")} ${asset.notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return { ok: true, clientSlug: "demo-studio", assets: filtered };
  }
  if (pathname.includes("/insights")) {
    const rawDays = Number.parseInt(searchParams?.get("days") ?? "90", 10);
    const windowDays = rawDays === 7 || rawDays === 30 || rawDays === 90 ? rawDays : 90;
    const scale = windowDays === 7 ? 0.85 : windowDays === 30 ? 0.95 : 1;
    return {
      clientSlug: "demo-studio",
      windowDays,
      totalEvaluatedItems: windowDays === 7 ? 6 : windowDays === 30 ? 14 : 28,
      sampleGuardrailThreshold: 5,
      byHookPattern: [
        { key: "numeric_proof", sampleSize: 9, winCount: 5, winRatePct: 56, avgRelativeScore: Number((1.42 * scale).toFixed(2)), confidence: "winning_pattern" },
        { key: "before_after", sampleSize: 6, winCount: 3, winRatePct: 50, avgRelativeScore: Number((1.28 * scale).toFixed(2)), confidence: "winning_pattern" },
        { key: "problem_question", sampleSize: 5, winCount: 1, winRatePct: 20, avgRelativeScore: Number((0.96 * scale).toFixed(2)), confidence: "baseline" },
        { key: "myth_bust", sampleSize: 3, winCount: 1, winRatePct: 33, avgRelativeScore: Number((1.08 * scale).toFixed(2)), confidence: "early_observation" },
        { key: "general", sampleSize: 5, winCount: 0, winRatePct: 0, avgRelativeScore: Number((0.71 * scale).toFixed(2)), confidence: "underperforming" },
      ],
      byVisualHook: [
        { key: "close_up_action", sampleSize: 10, winCount: 5, winRatePct: 50, avgRelativeScore: 1.34, confidence: "winning_pattern" },
        { key: "split_comparison", sampleSize: 7, winCount: 3, winRatePct: 43, avgRelativeScore: 1.19, confidence: "baseline" },
        { key: "text_card", sampleSize: 4, winCount: 0, winRatePct: 0, avgRelativeScore: 0.78, confidence: "early_observation" },
      ],
      byAudioStyle: [
        { key: "vo_bgm", sampleSize: 20, winCount: 8, winRatePct: 40, avgRelativeScore: 1.15, confidence: "baseline" },
      ],
      byFormat: [
        { key: "reels", sampleSize: 18, winCount: 8, winRatePct: 44, avgRelativeScore: 1.24, confidence: "winning_pattern" },
        { key: "meta_ad", sampleSize: 6, winCount: 2, winRatePct: 33, avgRelativeScore: 0.94, confidence: "baseline" },
      ],
      recommendations: [],
      freshAdsAssets: [],
    };
  }
  if (pathname.includes("/coverage-gaps")) {
    return {
      clientSlug: "demo-studio",
      indexedActiveAssets: 24,
      freshUnusedAssets: 9,
      gaps: [
        {
          category: "before_after",
          label: "Before / After Footage",
          targetMonthly: 6,
          freshAvailable: 2,
          totalAvailable: 5,
          deficit: 4,
          severity: "critical",
          shotListAction: "Rekam 4 pasangan sudut sama sebelum dan sesudah detailing.",
        },
        {
          category: "close_up_action",
          label: "Close-Up Action",
          targetMonthly: 8,
          freshAvailable: 5,
          totalAvailable: 11,
          deficit: 3,
          severity: "warning",
          shotListAction: "Ambil 3 klip aplikasi coating jarak dekat 60fps.",
        },
        {
          category: "outro_hero",
          label: "Outro Hero Shots",
          targetMonthly: 4,
          freshAvailable: 5,
          totalAvailable: 8,
          deficit: 0,
          severity: "ok",
          shotListAction: "",
        },
      ],
      shotList: [],
    };
  }
  if (pathname.includes("/playbook")) {
    return {
      scope: "internal_anonymous",
      windowDays: 90,
      totalSamples: 42,
      contributingClients: 3,
      byHookPattern: [
        { pattern: "numeric_proof", sampleSize: 14, clientCount: 3, winRatePct: 57, avgRelativeScore: 1.38, confidence: "winning_pattern" },
        { pattern: "before_after", sampleSize: 11, clientCount: 2, winRatePct: 45, avgRelativeScore: 1.24, confidence: "winning_pattern" },
      ],
      byContentFormat: [],
    };
  }
  if (pathname.includes("/integration")) {
    return {
      integration: {
        workspace_slug: "demo-studio",
        webhook_url: "https://hooks.example.com/reelcraft",
        metrics_pull_url: "https://metrics.example.com/v1/creative-metrics",
        has_webhook_secret: 1,
        has_metrics_token: 0,
        updated_at: fx.now,
      },
    };
  }
  return { ok: true };
}
