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

export function buildMockFixtures() {
  const now = "2026-12-27T07:00:00.000Z";
  const brand = {
    slug: "demo-studio",
    name: "Demo Studio",
    locale: "id",
    primaryColor: "#BC1F2D",
    accentColor: "#E53945",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    logoSrc: "/media/brands/demo-studio/logo.svg",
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
    hasMp4: false,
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
    mp4Url: null,
    renderState: jobSummary2.renderState,
  };
  return { now, brand, jobSummary1, jobSummary2, jobDetail1, jobDetail2 };
}

export function resolveMockApiResponse(pathname, fx) {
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
          description: "Vertical exploded layers",
          config: { preset: "exploded-layers", engine: "CYCLES", samples: 64, colorTransform: "AgX", durationSec: 4, transparentBg: true },
          isBuiltin: true,
          updatedAt: "",
        },
      ],
    };
  }
  if (pathname.includes("/catalog")) return { assets: [] };
  if (pathname.includes("/3d-assets")) return { ok: true, assets: [] };
  if (pathname.includes("/insights")) {
    return {
      clientSlug: "demo-studio",
      windowDays: 30,
      totalEvaluatedItems: 0,
      sampleGuardrailThreshold: 5,
      byHookPattern: [],
      byVisualHook: [],
      byAudioStyle: [],
      byFormat: [],
      recommendations: [],
      freshAdsAssets: [],
    };
  }
  if (pathname.includes("/coverage-gaps")) {
    return { clientSlug: "demo-studio", indexedActiveAssets: 0, freshUnusedAssets: 0, gaps: [], shotList: [] };
  }
  if (pathname.includes("/playbook")) {
    return { scope: "workspace", windowDays: 30, totalSamples: 0, contributingClients: 1, byHookPattern: [], byContentFormat: [] };
  }
  if (pathname.includes("/integration")) {
    return { ok: true, workspaceSlug: "demo-studio", webhookUrl: null, hasWebhookSecret: false, metricsPullUrl: null, hasMetricsPullToken: false };
  }
  return { ok: true };
}
