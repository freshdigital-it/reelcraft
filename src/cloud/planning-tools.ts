import {
  AutoDraftRequestSchema,
  BrandKitSchema,
  VideoSpecSchema,
  type AutoDraftRequest,
  type VideoSpec,
} from "../types.js";
import { getClientCreativeInsights } from "./attribution.js";
import type { CloudEnv } from "./env.js";
import { embedTextBgeM3 } from "./media-indexer.js";

export interface CatalogAssetRow {
  asset_id: string;
  client_slug: string;
  drive_file_id: string;
  folder_path: string;
  project_cluster: string;
  file_name: string;
  media_kind: string;
  mime_type: string;
  duration_sec: number | null;
  width: number | null;
  height: number | null;
  orientation: string | null;
  fps: number | null;
  has_audio: number;
  audio_type: string | null;
  audio_rms_db: number | null;
  transcript: string | null;
  summary: string | null;
  tags_json: string;
  defects_json: string;
  usable_for_outro: number;
  usable_for_formats_json: string;
  proxy_r2_key: string | null;
  contact_sheet_r2_key: string | null;
  approved_for_ads: number;
  sensitive_flag: string | null;
  embargo_until: string | null;
  curation_status: string;
  index_status: string;
  used_count: number;
  last_used_at: string | null;
  updated_at: string;
}

export interface CoverageGapBucket {
  category: string;
  label: string;
  targetMonthly: number;
  freshAvailable: number;
  totalAvailable: number;
  deficit: number;
  severity: "ok" | "warning" | "critical";
  shotListAction: string;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export async function getClientCoverageGaps(env: CloudEnv, clientSlug: string) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const res = await env.REELCRAFT_DB.prepare(
    `SELECT * FROM asset_catalog
     WHERE client_slug = ?
       AND index_status = 'indexed'
       AND curation_status IN ('active', 'favorite')
       AND (embargo_until IS NULL OR embargo_until <= ?)`,
  )
    .bind(clientSlug, todayIso)
    .all<CatalogAssetRow>();

  const assets = res.results ?? [];

  const countBucket = (pred: (a: CatalogAssetRow, tags: string[], defects: string[]) => boolean) => {
    let total = 0;
    let fresh = 0;
    for (const a of assets) {
      const tags = parseJsonArray(a.tags_json).map((t) => t.toLowerCase());
      const defects = parseJsonArray(a.defects_json).map((d) => d.toLowerCase());
      if (pred(a, tags, defects)) {
        total += 1;
        if ((a.used_count ?? 0) === 0) fresh += 1;
      }
    }
    return { total, fresh };
  };

  const specs: Array<{
    category: string;
    label: string;
    targetMonthly: number;
    shotListAction: string;
    pred: (a: CatalogAssetRow, tags: string[], defects: string[]) => boolean;
  }> = [
    {
      category: "reels_broll",
      label: "B-Roll Vertikal Reels (9:16)",
      targetMonthly: 12,
      shotListAction: "Rekam klip vertikal 9:16 berdurasi 4-8 detik dengan pencahayaan bersih tanpa blur.",
      pred: (a, _t, d) =>
        a.media_kind === "video" &&
        a.orientation === "portrait" &&
        !d.includes("blur") &&
        !d.includes("shaky"),
    },
    {
      category: "asmr_audio",
      label: "Klip ASMR / Audio Natural",
      targetMonthly: 6,
      shotListAction: "Rekam close-up aksi dengan audio natural jernih (tanpa musik latar) untuk variasi ASMR.",
      pred: (a) =>
        a.media_kind === "video" &&
        (a.audio_type === "asmr" || (a.has_audio === 1 && (a.audio_rms_db ?? -99) > -42)),
    },
    {
      category: "before_after",
      label: "Shot Before / After",
      targetMonthly: 4,
      shotListAction: "Ambil pasangan angle identik sebelum dan sesudah pengerjaan untuk hook komparasi.",
      pred: (a, tags) => {
        const hay = `${a.folder_path} ${a.summary ?? ""} ${tags.join(" ")}`.toLowerCase();
        return /(before|after|sebelum|sesudah|transformasi|reveal)/.test(hay);
      },
    },
    {
      category: "outro_clean",
      label: "Visual Outro Bersih",
      targetMonthly: 4,
      shotListAction: "Ambil foto/klip hero produk atau lokasi klien berbingkai bersih untuk latar outro CTA.",
      pred: (a) => a.usable_for_outro === 1,
    },
    {
      category: "carousel_photo",
      label: "Foto Carousel & Feed",
      targetMonthly: 10,
      shotListAction: "Tambahkan foto detail resolusi tinggi untuk slide edukasi Carousel dan Feed.",
      pred: (a) => a.media_kind === "photo",
    },
    {
      category: "approved_for_ads",
      label: "Aset Approved Ads",
      targetMonthly: 5,
      shotListAction: "Kurasi dan tandai aset terbaik bebas risiko hak cipta/plat nomor sebagai Approved Ads.",
      pred: (a) => a.approved_for_ads === 1 && !a.sensitive_flag,
    },
  ];

  const gaps: CoverageGapBucket[] = specs.map((s) => {
    const counts = countBucket(s.pred);
    const deficit = Math.max(0, s.targetMonthly - counts.fresh);
    const severity: CoverageGapBucket["severity"] =
      counts.fresh === 0 ? "critical" : deficit > 0 ? "warning" : "ok";
    return {
      category: s.category,
      label: s.label,
      targetMonthly: s.targetMonthly,
      freshAvailable: counts.fresh,
      totalAvailable: counts.total,
      deficit,
      severity,
      shotListAction: s.shotListAction,
    };
  });

  const shotList = gaps
    .filter((g) => g.deficit > 0)
    .sort((a, b) => (a.severity === "critical" ? -1 : 1) - (b.severity === "critical" ? -1 : 1) || b.deficit - a.deficit)
    .map((g) => ({
      category: g.category,
      label: g.label,
      needCount: g.deficit,
      severity: g.severity,
      action: g.shotListAction,
    }));

  return {
    clientSlug,
    indexedActiveAssets: assets.length,
    freshUnusedAssets: assets.filter((a) => (a.used_count ?? 0) === 0).length,
    gaps,
    shotList,
  };
}

export async function generateAutoDraftStoryboard(
  env: CloudEnv,
  rawReq: AutoDraftRequest,
): Promise<{
  ok: boolean;
  spec: VideoSpec;
  selectedAssets: Array<{
    assetId: string;
    fileName: string;
    usedCount: number;
    projectCluster: string;
    summary: string | null;
    score?: number;
  }>;
  reasoning: string[];
}> {
  const req = AutoDraftRequestSchema.parse(rawReq);
  const brandRow = await env.REELCRAFT_DB.prepare(`SELECT * FROM brand_kits WHERE slug = ?`)
    .bind(req.client)
    .first<{ slug: string; brand_json: string }>();
  if (!brandRow) {
    throw new Error(`Brand Kit not found: ${req.client}`);
  }
  const brand = BrandKitSchema.parse(JSON.parse(brandRow.brand_json));

  const todayIso = new Date().toISOString().slice(0, 10);

  // Semantic search scores from Vectorize if available
  const scoreByAssetId = new Map<string, number>();
  if (env.ASSET_VECTOR_INDEX && env.AI) {
    try {
      const vec = await embedTextBgeM3(env, `${req.brief} ${req.format} ${brand.name}`);
      if (vec) {
        const matches = await env.ASSET_VECTOR_INDEX.query(vec, {
          topK: 30,
          filter: { client_slug: req.client },
          returnMetadata: "all",
        });
        for (const m of matches.matches ?? []) {
          scoreByAssetId.set(m.id, m.score);
        }
      }
    } catch {
      // Fall back gracefully to D1 lexical/recency ranking
    }
  }

  const catalogRes = await env.REELCRAFT_DB.prepare(
    `SELECT * FROM asset_catalog
     WHERE client_slug = ?
       AND index_status = 'indexed'
       AND curation_status IN ('active', 'favorite')
       AND (embargo_until IS NULL OR embargo_until <= ?)
     ORDER BY used_count ASC, updated_at DESC
     LIMIT 120`,
  )
    .bind(req.client, todayIso)
    .all<CatalogAssetRow>();

  const candidates = (catalogRes.results ?? []).filter((a) => {
    if (req.forAds && (a.approved_for_ads !== 1 || Boolean(a.sensitive_flag))) return false;
    if (req.excludeDefects.length > 0) {
      const defects = parseJsonArray(a.defects_json);
      if (defects.some((d) => req.excludeDefects.includes(d))) return false;
    }
    return true;
  });

  const outroDuration = 3.5;
  const perSceneDur = req.format === "story_video" ? 3 : 4;
  const sceneCount = Math.max(2, Math.min(8, Math.round((req.targetDurationSec - outroDuration) / perSceneDur)));

  const videoCandidates = candidates.filter((a) => a.media_kind === "video");
  const pool = videoCandidates.length >= sceneCount ? videoCandidates : candidates;

  const briefTerms = req.brief
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

  const ranked = pool
    .map((asset) => {
      const vecScore = scoreByAssetId.get(asset.asset_id) ?? 0;
      const hay = `${asset.project_cluster} ${asset.file_name} ${asset.summary ?? ""} ${asset.tags_json}`.toLowerCase();
      const lexicalHits = briefTerms.filter((t) => hay.includes(t)).length;
      const lexicalScore = briefTerms.length > 0 ? lexicalHits / briefTerms.length : 0;
      const unusedBonus = req.preferUnused && asset.used_count === 0 ? 0.35 : 0;
      const favBonus = asset.curation_status === "favorite" ? 0.15 : 0;
      const totalScore = vecScore * 1.2 + lexicalScore * 0.6 + unusedBonus + favBonus;
      return { asset, totalScore };
    })
    .sort((a, b) => b.totalScore - a.totalScore || a.asset.used_count - b.asset.used_count);

  const chosen = ranked.slice(0, sceneCount);
  const outroAsset =
    candidates.find((a) => a.usable_for_outro === 1) ??
    candidates.find((a) => a.media_kind === "photo") ??
    chosen[chosen.length - 1]?.asset;

  const insights = await getClientCreativeInsights(env, req.client, 90);
  const topHook = insights.byHookPattern[0];

  const reasoning: string[] = [];
  if (topHook) {
    reasoning.push(
      `Hook mengikuti pola performa terbaik "${topHook.key}" (${topHook.avgRelativeScore}x median, n=${topHook.sampleSize}).`,
    );
  } else {
    reasoning.push("Belum ada baseline performa 90 hari; menggunakan struktur hook problem-solution standar.");
  }
  if (req.preferUnused) {
    const unusedSelected = chosen.filter((c) => c.asset.used_count === 0).length;
    reasoning.push(`${unusedSelected}/${chosen.length} klip yang dipilih belum pernah digunakan sebelumnya.`);
  }
  if (req.forAds) {
    reasoning.push("Seluruh klip difilter ketat pada aset berstatus Approved Ads dan bebas flag sensitif.");
  }

  const jobId =
    req.jobId?.trim() ||
    `${req.client}-draft-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 6)}`;

  const scenes = chosen.map(({ asset }, idx) => {
    const defects = parseJsonArray(asset.defects_json);
    const safeStart = defects.includes("dark_intro") ? 1.5 : 0;
    return {
      id: `scene-${idx + 1}`,
      type: asset.media_kind === "photo" ? ("image-pan" as const) : ("footage" as const),
      mediaSrc: asset.asset_id,
      durationSec: perSceneDur,
      clipStartSec: asset.media_kind === "video" ? safeStart : 0,
      transition: idx === 0 ? ("none" as const) : ("fade" as const),
      panDirection: "in" as const,
      headline: idx === 0 ? req.brief.slice(0, 56) : undefined,
    };
  });

  const spec = VideoSpecSchema.parse({
    jobId,
    client: req.client,
    contentTaskId: req.contentTaskId,
    template: "SceneComposer",
    fps: 30,
    width: 1080,
    height: 1920,
    scenes,
    hook: {
      text: req.brief.slice(0, 72),
      durationSec: 2.5,
    },
    vo: {
      text: `${req.brief}. Konsultasi detail pengerjaan bersama tim ${brand.name} sekarang.`,
    },
    outro: {
      durationSec: outroDuration,
      bgImage: outroAsset?.asset_id || brand.logoSrc,
      headline: brand.name,
      ctaText: brand.whatsappCtaLabel || "Konsultasi via WhatsApp",
    },
    renderTarget: "auto",
  });

  return {
    ok: true,
    spec,
    selectedAssets: chosen.map(({ asset, totalScore }) => ({
      assetId: asset.asset_id,
      fileName: asset.file_name,
      usedCount: asset.used_count,
      projectCluster: asset.project_cluster,
      summary: asset.summary,
      score: Number(totalScore.toFixed(3)),
    })),
    reasoning,
  };
}
