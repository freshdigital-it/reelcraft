import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findBlenderBinary, renderBlenderAsset } from "../src/blender.js";
import { prepareVoiceover, VoAsrVerificationError } from "../src/elevenlabs.js";
import {
  ClipHygieneError,
  finalizeMultiTrackVideo,
  probeClipHygiene,
  selectCleanClipWindow,
} from "../src/ffmpeg.js";
import { computeFileSha256, verifyFinalOutput } from "../src/qc.js";
import { chunkWords, type ElevenLabsAlignment } from "../src/subtitle-core.js";
import { BrandKitSchema, StaticDesignSpecSchema, VideoSpecSchema, type BrandKit } from "../src/types.js";
import {
  loadBrandKit,
  validateStaticDesignSpecObject,
  validateVideoSpecObject,
} from "../src/validator.js";
import {
  buildDualLayerVoScript,
  evaluateVoAsrTranscript,
  mapAlignmentToDisplayWords,
} from "../src/vo-normalizer.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs.splice(0)) {
    rmSync(d, { recursive: true, force: true });
  }
});

function makeSyntheticAlignment(ttsText: string): ElevenLabsAlignment {
  const chars = ttsText.split("");
  const starts = chars.map((_, i) => Number((i * 0.04).toFixed(3)));
  const ends = chars.map((_, i) => Number(((i + 1) * 0.04).toFixed(3)));
  return {
    characters: chars,
    character_start_times_seconds: starts,
    character_end_times_seconds: ends,
  };
}

function makeSyntheticBrandKit(overrides: Partial<BrandKit> = {}): BrandKit {
  return BrandKitSchema.parse({
    slug: "acme-detailing",
    name: "Acme Studio Detailing",
    locale: "id",
    primaryColor: "#BC1F2D",
    accentColor: "#E53945",
    backgroundColor: "#111113",
    textColor: "#FFFFFF",
    logoSrc: "assets/demo-logo.png",
    whatsappCtaLabel: "Konsultasi via WhatsApp",
    pronunciationLexicon: {
      "ModelGT 350h": "Model G T tiga ratus lima puluh ha",
      "Aero X5": "Aero Eks five",
      "2K": "dua ka",
    },
    productCatalog: [
      {
        id: "shield_film_specs",
        label: "ShieldFilm Standard (max 215 micron, garansi 8 tahun)",
        matchTerms: ["ShieldFilm"],
        excludeIfAlsoMatches: ["UltraPro"],
        forbiddenCooccurringPatterns: [
          {
            pattern: "\\b220\\s*(mikron|micron)\\b",
            flags: "i",
            reason: "ShieldFilm maksimal 215 micron, bukan 220 micron",
          },
          {
            pattern: "\\b12\\s*(tahun|thn)\\b",
            flags: "i",
            reason: "Garansi ShieldFilm maksimal 8 tahun, bukan 12 tahun",
          },
        ],
      },
      {
        id: "gloss_lite_specs",
        label: "GlossLite 10H (garansi resmi 2 tahun, daya tahan 3 tahun)",
        matchTerms: ["GlossLite"],
        excludeIfAlsoMatches: ["Diamond", "2K"],
        forbiddenCooccurringPatterns: [
          {
            pattern: "garansi[^\\n.;,]{0,28}\\b3\\s*(tahun|thn)\\b",
            flags: "i",
            reason: "GlossLite bergaransi resmi 2 tahun (3 tahun adalah daya tahan)",
          },
        ],
      },
    ],
    copyPolicies: {
      forbidEmDash: true,
      forbidEnDash: true,
      forbiddenPatterns: [
        {
          id: "no_upper_tier_price",
          pattern: "\\b16[.,]1\\s*(jt|juta)\\b",
          flags: "i",
          reason: "Jangan menampilkan harga batas atas 16,1 juta",
        },
        {
          id: "no_film_nominal_price",
          pattern: "\\b(rp\\.?\\s*)?(30|45)\\s*(jt|juta)\\b",
          flags: "i",
          reason: "Jangan menampilkan nominal rupiah paket film",
        },
      ],
    },
    visualPolicy: {
      forbidOverlaySubtitle: true,
      forbidDarkMotionCards: true,
      forbidHookCalloutOverlap: true,
      blender3dMode: "full_except_hook_outro",
      defaultSubjectScope: "single",
      requireAsrGate: true,
      requireVisionCritic: true,
      edgeDefectAutoCrop: {
        defectTags: ["has_ac_unit"],
        filePatterns: ["wide_studio_ac\\.jpg$"],
        cropAnchor: "bottom",
        safeZoom: 1.14,
      },
    },
    ...overrides,
  });
}

describe("v3 VO Dual-Layer Normalizer, Span Alignment & ASR Gate", () => {
  it("expands Indonesian homographs, thousands dots, currency, ratios, numbers, and multi-word lexicon without leaking phonetics to subtitles", () => {
    const dual = buildDualLayerVoScript(
      {
        sceneBeats: [
          {
            sceneId: "sc-1",
            voText: "Lihat cat hitam ModelGT 350h dengan 50/50 Spray Coat 2K.",
          },
          {
            sceneId: "sc-2",
            voText: "Mulai Rp 3 jutaan atau Rp3.000.000, DP 50.000, bunga 3,5%, promo 0% untuk Aero X5!",
          },
        ],
      },
      {
        locale: "id",
        lexicon: {
          "ModelGT 350h": "Model G T tiga ratus lima puluh ha",
          "Aero X5": "Aero Eks five",
          "2K": "dua ka",
        },
      },
    );

    expect(dual.ttsText).toContain("cet hitam");
    expect(dual.ttsText).toContain("Model G T tiga ratus lima puluh ha");
    expect(dual.ttsText).toContain("fifty fifty");
    expect(dual.ttsText).toContain("dua ka.");
    expect(dual.ttsText).toContain("tiga jutaan rupiah");
    expect(dual.ttsText).toContain("tiga juta rupiah,");
    expect(dual.ttsText).toContain("lima puluh ribu,");
    expect(dual.ttsText).toContain("tiga koma lima persen,");
    expect(dual.ttsText).toContain("nol persen");
    expect(dual.ttsText).toContain("Aero Eks five!");

    const alignment = makeSyntheticAlignment(dual.ttsText);
    const mapped = mapAlignmentToDisplayWords(dual, alignment);
    const renderedSentence = mapped.words.map((w) => w.word).join(" ");

    expect(renderedSentence).toBe(
      "Lihat cat hitam ModelGT 350h dengan 50/50 Spray Coat 2K. Mulai Rp 3 jutaan atau Rp3.000.000, DP 50.000, bunga 3,5%, promo 0% untuk Aero X5!",
    );
    expect(mapped.sceneTimings).toHaveLength(2);
    expect(mapped.sceneTimings[0].recommendedDurationSec).toBeGreaterThan(1.5);
    expect(mapped.sceneTimings[1].recommendedDurationSec).toBeGreaterThan(1.5);
  });

  it("enforces ASR Gate across TTS and pre-baked chunks, auto-retries 1x, and fails closed when transcriber is missing", async () => {
    const badEval = evaluateVoAsrTranscript(
      "Permukaan cat dipoles mulai Rp 3 jutaan dengan 50/50.",
      "Permukaan cet dipoles mulai tiga jutaan rupiah dengan fifty fifty.",
      "Permukaan ket dipoles mulai raf tiga jutaan dengan fanta fifty.",
    );
    expect(badEval.passed).toBe(false);
    expect(badEval.trapsTriggered).toContain("cat_pronounced_as_english_ket");
    expect(badEval.trapsTriggered).toContain("rp_pronounced_as_raf_or_mulair");
    expect(badEval.trapsTriggered).toContain("50_50_gibberish");

    const dir = resolve(tmpdir(), `rc-asr-${Date.now()}`);
    tmpDirs.push(dir);
    mkdirSync(dir, { recursive: true });

    const silentMp3 = resolve(dir, "fixture.mp3");
    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1.2", "-c:a", "libmp3lame", silentMp3],
      { stdio: "pipe" },
    );
    const mp3B64 = Buffer.from(execFileSync("cat", [silentMp3])).toString("base64");

    const spec = VideoSpecSchema.parse({
      jobId: "asr-retry-test",
      client: "demo-studio",
      scenes: [
        {
          id: "sc-1",
          type: "image-pan",
          mediaSrc: "https://example.com/a.jpg",
          voText: "Permukaan cat hitam mulai Rp 3 jutaan.",
        },
      ],
      hook: { text: "Tes VO", durationSec: 2 },
      outro: { bgImage: "https://example.com/o.jpg", headline: "Outro", durationSec: 3 },
    });

    let ttsCalls = 0;
    const mockFetch = (async (_url: unknown, init?: RequestInit) => {
      ttsCalls += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as { text: string };
      return new Response(
        JSON.stringify({
          audio_base64: mp3B64,
          alignment: makeSyntheticAlignment(body.text),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    let asrCalls = 0;
    const resRetryPass = await prepareVoiceover(
      spec,
      resolve(dir, "vo1.mp3"),
      resolve(dir, "aln1.json"),
      {
        ttsFetcher: mockFetch,
        asrTranscriber: async () => {
          asrCalls += 1;
          return asrCalls === 1
            ? "Permukaan ket hitam mulai raf tiga jutaan."
            : "Permukaan cet hitam mulai tiga jutaan rupiah.";
        },
      },
    );
    expect(ttsCalls).toBe(2);
    expect(resRetryPass.asrReport?.passed).toBe(true);
    expect(resRetryPass.asrReport?.attemptCount).toBe(2);

    // Pre-baked chunks alignment still enforces ASR Gate
    const prebakedAlignPath = resolve(dir, "prebaked-chunks.json");
    writeFileSync(
      prebakedAlignPath,
      JSON.stringify({
        chunks: [{ text: "Permukaan cat hitam", startSec: 0, endSec: 1, words: [] }],
      }),
    );
    const audioSrcSpec = VideoSpecSchema.parse({
      ...spec,
      vo: { audioSrc: silentMp3, alignmentJson: prebakedAlignPath },
    });
    await expect(
      prepareVoiceover(audioSrcSpec, resolve(dir, "vo-pre.mp3"), resolve(dir, "aln-pre.json"), {
        asrTranscriber: async () => "Permukaan ket hitam mulai raf tiga jutaan.",
      }),
    ).rejects.toBeInstanceOf(VoAsrVerificationError);

    // Fail-closed when requireAsr=true and no ELEVENLABS_API_KEY / asrTranscriber exists
    const prevKey = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      await expect(
        prepareVoiceover(audioSrcSpec, resolve(dir, "vo-nokey.mp3"), resolve(dir, "aln-nokey.json")),
      ).rejects.toThrow(/VO ASR Gate is required/);
    } finally {
      if (prevKey !== undefined) process.env.ELEVENLABS_API_KEY = prevKey;
    }
  });
});

describe("v3 Clause-Aware & Orphan-Balanced Subtitle Chunker", () => {
  it("never crosses sentence periods, balances 5-word clauses into [3, 2], and prevents overlap", () => {
    const rawWords = [
      { word: "di", startSec: 0.0, endSec: 0.2 },
      { word: "studio", startSec: 0.22, endSec: 0.5 },
      { word: "kami.", startSec: 0.52, endSec: 0.95 },
      { word: "Sebelum", startSec: 1.0, endSec: 1.3 },
      { word: "penyemprotan,", startSec: 1.32, endSec: 1.8 },
      { word: "permukaan", startSec: 1.82, endSec: 2.2 },
      { word: "cat", startSec: 2.21, endSec: 2.4 },
      { word: "hitam", startSec: 2.41, endSec: 2.7 },
      { word: "dipoles", startSec: 2.71, endSec: 3.0 },
      { word: "presisi.", startSec: 3.01, endSec: 3.4 },
    ];
    const chunks = chunkWords(rawWords, 4);
    expect(chunks.map((c) => c.text)).toEqual([
      "di studio kami.",
      "Sebelum penyemprotan,",
      "permukaan cat hitam",
      "dipoles presisi.",
    ]);
    for (let i = 0; i < chunks.length - 1; i++) {
      expect(chunks[i].endSec).toBeLessThan(chunks[i + 1].startSec);
    }
  });
});

describe("v3 BrandKit Policy, Product Facts, Subject Consistency & Blender Governance", () => {
  it("discovers external brand-kit.json via REELCRAFT_CLIENTS_ROOT and enforces all policy & fact gates", () => {
    const dir = resolve(tmpdir(), `rc-clients-${Date.now()}`);
    tmpDirs.push(dir);
    const clientFolder = resolve(dir, "Acme Studio");
    mkdirSync(clientFolder, { recursive: true });
    const syntheticBrand = makeSyntheticBrandKit();
    writeFileSync(resolve(clientFolder, "brand-kit.json"), JSON.stringify(syntheticBrand, null, 2));

    const prevRoot = process.env.REELCRAFT_CLIENTS_ROOT;
    process.env.REELCRAFT_CLIENTS_ROOT = dir;
    let brand: BrandKit;
    try {
      brand = loadBrandKit("acme-detailing", process.cwd());
    } finally {
      if (prevRoot === undefined) delete process.env.REELCRAFT_CLIENTS_ROOT;
      else process.env.REELCRAFT_CLIENTS_ROOT = prevRoot;
    }
    expect(brand.slug).toBe("acme-detailing");

    const badVideo = VideoSpecSchema.parse({
      jobId: "bad-single-subject",
      client: "acme-detailing",
      scenes: [
        {
          id: "sc-1",
          type: "footage",
          mediaSrc: "/workspace/media/Sedan-Alpha/clip_01.mov",
          headline: "Tabrakan dengan Hook!",
          voText: "ShieldFilm 220 micron bergaransi 12 tahun mulai 30 jt.",
        },
        {
          id: "sc-2",
          type: "footage",
          mediaSrc: "/workspace/media/SUV-Beta/clip_02.mov",
          voText: "Coating mulai 3 juta sampai 16,1 juta dan GlossLite garansi resmi 3 tahun.",
        },
      ],
      overlays: [
        {
          id: "ov-1",
          kind: "callout",
          startSec: 4,
          durationSec: 2,
          title: "Info",
          subtitle: "Subtitle terlarang",
        },
      ],
      hook: { text: "50/50 Paint Correction Sedan Alpha", durationSec: 3 },
      outro: {
        bgImage: "/workspace/media/Coupe-Gamma/hero.jpg",
        headline: "Booking",
        durationSec: 3.5,
      },
    });

    const { errors } = validateVideoSpecObject(badVideo, brand);
    const joined = errors.join("\n");
    expect(joined).toContain("scenes[0] headline/badge collides with HookCard");
    expect(joined).toContain("overlays[0].subtitle descriptive text is forbidden");
    expect(joined).toContain("Cross-subject asset mixing forbidden");
    expect(joined).toContain("Fact:shield_film_specs");
    expect(joined).toContain("Fact:gloss_lite_specs");
    expect(joined).toContain("Policy:no_upper_tier_price");
    expect(joined).toContain("Policy:no_film_nominal_price");

    // Path traversal IDs rejected by schema
    expect(() =>
      VideoSpecSchema.parse({
        ...badVideo,
        scenes: [{ ...badVideo.scenes![0], id: "../escape" }],
      }),
    ).toThrow();

    // Enforces Blender 3D policy: forbidden on opening Hook scene 0, allowed on scene 2
    const hook3dSpec = VideoSpecSchema.parse({
      jobId: "hook-3d-blocked",
      client: "acme-detailing",
      scenes: [
        { id: "sc-1", type: "blender-3d", blender: { preset: "exploded-layers" }, voText: "Pembuka 3D." },
      ],
      hook: { text: "Hook", durationSec: 2.5 },
      outro: {
        bgImage: "/workspace/media/Sedan-Alpha/hero.jpg",
        headline: "Outro",
        durationSec: 3.5,
      },
    });
    expect(validateVideoSpecObject(hook3dSpec, brand).errors.join("\n")).toContain(
      "scenes[0] (opening hook) must show real client footage/photo, not Blender 3D",
    );

    const mid3dSpec = VideoSpecSchema.parse({
      jobId: "mid-3d-allowed",
      client: "acme-detailing",
      scenes: [
        {
          id: "sc-1",
          type: "footage",
          mediaSrc: "/workspace/media/Sedan-Alpha/wide_studio_ac.jpg",
          voText: "Lihat permukaan mobil asli di studio kami.",
        },
        {
          id: "sc-2",
          type: "blender-3d",
          blender: { preset: "exploded-layers" },
          headline: "Struktur 4 Lapisan Proteksi",
          voText: "Lapisan Spray Coat Diamond 2K mengunci kilau hingga 5 tahun dengan garansi resmi 3 tahun.",
        },
      ],
      hook: { text: "Proteksi Spray Coat 2K", durationSec: 2.5 },
      outro: {
        bgImage: "/workspace/media/Sedan-Alpha/wide_studio_ac.jpg",
        headline: "Coating Mulai Rp 3 Jutaan",
        durationSec: 3.5,
      },
    });
    const midRes = validateVideoSpecObject(mid3dSpec, brand);
    expect(midRes.errors).toEqual([]);
    expect(midRes.spec.outro.cropAnchor).toBe("bottom");
    expect(midRes.spec.outro.safeZoom).toBe(1.14);

    // Shared Static Design Validator
    const badStatic = StaticDesignSpecSchema.parse({
      jobId: "carousel-02",
      client: "acme-detailing",
      format: "carousel",
      slides: [
        {
          id: "s1",
          eyebrow: "EDUKASI FILM",
          headline: "ShieldFilm 220 Micron",
          subtitle: "Perlindungan maksimal untuk bodi mobil Anda",
          ctaText: "Chat WhatsApp Sekarang",
          hasWhatsappLogo: false,
        },
      ],
    });
    const stRes = validateStaticDesignSpecObject(badStatic, brand);
    expect(stRes.errors.join("\n")).toContain("eyebrow is forbidden");
    expect(stRes.errors.join("\n")).toContain("subtitle descriptive lead text is forbidden");
    expect(stRes.errors.join("\n")).toContain("without official WhatsApp logo");
    expect(stRes.errors.join("\n")).toContain("Fact:shield_film_specs");
  });
});

describe("v3 FFmpeg Sub-Shot Hygiene, 2-Pass Loudnorm & Blender 5.3 Metal GPU", () => {
  it("auto-shifts away from black/flash frames, guarantees -16 LUFS post-AAC, and fails closed on HOLD Vision Critic", async () => {
    const dir = resolve(tmpdir(), `rc-ff-${Date.now()}`);
    tmpDirs.push(dir);
    mkdirSync(dir, { recursive: true });

    const hazardClip = resolve(dir, "hazard.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=360x640:r=30:d=0.4",
        "-f",
        "lavfi",
        "-i",
        "color=c=#58606e:s=360x640:r=30:d=2.3",
        "-f",
        "lavfi",
        "-i",
        "color=c=white:s=360x640:r=30:d=0.5",
        "-filter_complex",
        "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]",
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        hazardClip,
      ],
      { stdio: "pipe" },
    );

    const hygiene = probeClipHygiene(hazardClip);
    const picked = selectCleanClipWindow(hygiene, 0, 1.5, hazardClip);
    expect(picked.shifted).toBe(true);
    expect(picked.startSec).toBeGreaterThanOrEqual(0.35);
    expect(picked.startSec + 1.5).toBeLessThanOrEqual(2.75);

    expect(() => selectCleanClipWindow(hygiene, 0, 2.9, hazardClip)).toThrow(ClipHygieneError);

    const cleanVid = resolve(dir, "clean-vid.mp4");
    const toneVo = resolve(dir, "tone-vo.wav");
    const finalMp4 = resolve(dir, "final.mp4");
    const sheetPng = resolve(dir, "sheet.png");

    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "color=c=#3b4252:s=360x640:r=30:d=5.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", cleanVid],
      { stdio: "pipe" },
    );
    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "sine=frequency=240:duration=2.0", "-af", "volume=0.08", toneVo],
      { stdio: "pipe" },
    );
    execFileSync(
      "ffmpeg",
      ["-y", "-f", "lavfi", "-i", "color=c=#3b4252:s=360x640:d=1", "-frames:v", "1", sheetPng],
      { stdio: "pipe" },
    );

    finalizeMultiTrackVideo(cleanVid, toneVo, 5.5, finalMp4);

    const brandStrict = makeSyntheticBrandKit();
    const qcHold = await verifyFinalOutput(finalMp4, {
      contactSheetPath: sheetPng,
      brand: brandStrict,
    });
    expect(qcHold.integratedLufs).toBeGreaterThanOrEqual(-16.8);
    expect(qcHold.integratedLufs).toBeLessThanOrEqual(-15.5);
    expect(qcHold.truePeakDb).toBeLessThanOrEqual(-2.0);
    expect(qcHold.visionCritic?.status).toBe("HOLD");
    expect(qcHold.passed).toBe(false);

    // Even when requireVisionCritic=false, an explicit HOLD from a Vision provider still blocks passed=true
    const brandOptionalVision = makeSyntheticBrandKit({
      visualPolicy: {
        forbidOverlaySubtitle: true,
        forbidDarkMotionCards: false,
        forbidHookCalloutOverlap: true,
        blender3dMode: "full",
        defaultSubjectScope: "single",
        requireBeatSyncVo: false,
        requireAsrGate: false,
        requireVisionCritic: false,
      },
    });
    const qcProviderHold = await verifyFinalOutput(finalMp4, {
      contactSheetPath: sheetPng,
      brand: brandOptionalVision,
      visionCriticFn: async () => ({
        status: "HOLD",
        provider: "mock-provider",
        summary: "Upstream vision timeout",
        findings: [],
      }),
    });
    expect(qcProviderHold.passed).toBe(false);

    const attPath = resolve(dir, "vision-att.json");
    writeFileSync(
      attPath,
      JSON.stringify({
        contactSheetSha256: computeFileSha256(sheetPng),
        inspector: "unit-test-inspector",
        inspectedAt: new Date().toISOString(),
        status: "PASS",
        summary: "Seluruh frame bersih dan terbaca.",
      }),
    );
    const qcPass = await verifyFinalOutput(finalMp4, {
      contactSheetPath: sheetPng,
      brand: brandStrict,
      visionAttestationPath: attPath,
    });
    expect(qcPass.passed).toBe(true);
  }, 25_000);

  it("renders Blender 5.3.1 Metal GPU exploded-layers PNG and transparent-alpha VP9 WebM and rejects path traversal sceneId", () => {
    const dir = resolve(tmpdir(), `rc-blender-${Date.now()}`);
    tmpDirs.push(dir);
    mkdirSync(dir, { recursive: true });

    expect(() =>
      renderBlenderAsset({
        sceneId: "../traversal",
        blender: {
          preset: "turntable",
          colorTransform: "AgX",
          engine: "EEVEE",
          samples: 8,
          durationSec: 1,
          fps: 12,
          width: 240,
          height: 240,
          outputKind: "png",
          transparentBg: false,
        },
        workDir: dir,
        outPathBase: resolve(dir, "bad"),
      }),
    ).toThrow(/Invalid Blender sceneId/);

    if (!findBlenderBinary()) return;

    const stillRes = renderBlenderAsset({
      sceneId: "test-still",
      blender: {
        preset: "exploded-layers",
        colorTransform: "AgX",
        engine: "EEVEE",
        samples: 8,
        durationSec: 1,
        fps: 12,
        width: 360,
        height: 640,
        outputKind: "png",
        transparentBg: false,
      },
      workDir: dir,
      outPathBase: resolve(dir, "layers-still"),
      accentHex: "#BC1F2D",
    });
    expect(stillRes.format).toBe("png");
    expect(existsSync(stillRes.outputPath)).toBe(true);

    const alphaWebmRes = renderBlenderAsset({
      sceneId: "test-alpha",
      blender: {
        preset: "badge-3d",
        colorTransform: "AgX",
        engine: "EEVEE",
        samples: 8,
        durationSec: 0.5,
        fps: 10,
        width: 240,
        height: 240,
        outputKind: "mp4",
        transparentBg: true,
      },
      workDir: dir,
      outPathBase: resolve(dir, "badge-alpha"),
      accentHex: "#E53945",
    });
    expect(alphaWebmRes.format).toBe("webm");
    expect(existsSync(alphaWebmRes.outputPath)).toBe(true);
  }, 45_000);
});
