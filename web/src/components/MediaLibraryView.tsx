import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Eye,
  Film,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import type { SceneSpec } from "../../../src/types";
import { mediaUrl, studioFetch } from "../api-base";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type {
  AssetSegmentItem,
  AssetUsageItem,
  CatalogAssetItem,
  StudioCapabilities,
} from "../types";

interface MediaLibraryViewProps {
  lang?: StudioUiLang;
  clientSlug: string;
  capabilities: StudioCapabilities;
  hasActiveJob: boolean;
  initialAutoDraftBrief?: string | null;
  onAddSceneToJob: (scene: SceneSpec) => void;
  onAutoDraftCreated: (jobId: string) => void;
  onNotify: (msg: string) => void;
}

interface CatalogStats {
  totalCataloged: number;
  totalIndexed: number;
  unusedCount: number;
  approvedAdsCount: number;
  videoCount: number;
  photoCount: number;
}

export const MediaLibraryView: React.FC<MediaLibraryViewProps> = ({
  lang = "id",
  clientSlug,
  capabilities,
  hasActiveJob,
  initialAutoDraftBrief,
  onAddSceneToJob,
  onAutoDraftCreated,
  onNotify,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const formatAutoDraftSeed = (brief: string) =>
    `${t("Variasi kreatif segar dari", "Fresh creative variation from")}: ${brief}`;
  const [query, setQuery] = useState("");
  const [mediaKind, setMediaKind] = useState<"" | "video" | "photo">("");
  const [unusedOnly, setUnusedOnly] = useState(false);
  const [approvedForAds, setApprovedForAds] = useState(false);
  const [usableForOutro, setUsableForOutro] = useState(false);
  const [excludeDefects, setExcludeDefects] = useState(false);

  const [items, setItems] = useState<CatalogAssetItem[]>([]);
  const [stats, setStats] = useState<CatalogStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [selectedAsset, setSelectedAsset] = useState<CatalogAssetItem | null>(null);
  const [segments, setSegments] = useState<AssetSegmentItem[]>([]);
  const [usageHistory, setUsageHistory] = useState<AssetUsageItem[]>([]);

  const [showAutoDraft, setShowAutoDraft] = useState(() => Boolean(initialAutoDraftBrief));
  const [draftBrief, setDraftBrief] = useState(() =>
    initialAutoDraftBrief ? formatAutoDraftSeed(initialAutoDraftBrief) : "",
  );
  const [draftForAds, setDraftForAds] = useState(() => Boolean(initialAutoDraftBrief));
  const [drafting, setDrafting] = useState(false);

  useEffect(() => {
    if (initialAutoDraftBrief) {
      setShowAutoDraft(true);
      setDraftBrief(formatAutoDraftSeed(initialAutoDraftBrief));
      setDraftForAds(true);
    }
  }, [initialAutoDraftBrief, lang]);

  const fetchCatalog = useCallback(async () => {
    if (!clientSlug) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (query.trim()) qs.set("q", query.trim());
      if (mediaKind) qs.set("mediaKind", mediaKind);
      if (unusedOnly) qs.set("unusedOnly", "1");
      if (approvedForAds) qs.set("approvedForAds", "1");
      if (usableForOutro) qs.set("usableForOutro", "1");
      if (excludeDefects) qs.set("excludeDefects", "1");

      const r = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/catalog?${qs.toString()}`,
      );
      if (!r.ok) {
        setItems([]);
        return;
      }
      const d = (await r.json()) as { items?: CatalogAssetItem[]; stats?: CatalogStats };
      setItems(d.items ?? []);
      setStats(d.stats ?? null);
    } finally {
      setLoading(false);
    }
  }, [clientSlug, query, mediaKind, unusedOnly, approvedForAds, usableForOutro, excludeDefects]);

  useEffect(() => {
    void fetchCatalog();
  }, [fetchCatalog]);

  useEffect(() => {
    if (!selectedAsset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedAsset(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedAsset]);

  const openPreview = async (asset: CatalogAssetItem) => {
    setSelectedAsset(asset);
    setSegments([]);
    setUsageHistory([]);
    const r = await studioFetch(
      `/api/clients/${encodeURIComponent(clientSlug)}/catalog/${encodeURIComponent(asset.fileId)}`,
    );
    if (!r.ok) return;
    const d = (await r.json()) as {
      asset?: CatalogAssetItem;
      segments?: AssetSegmentItem[];
      usageHistory?: AssetUsageItem[];
    };
    if (d.asset) setSelectedAsset(d.asset);
    setSegments(d.segments ?? []);
    setUsageHistory(d.usageHistory ?? []);
  };

  const triggerSyncDrive = async () => {
    if (!clientSlug || !capabilities.canManageMediaLibrary) return;
    setSyncing(true);
    try {
      const r = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/sync-drive`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ maxFiles: 25 }),
        },
      );
      if (!r.ok) {
        onNotify(`Gagal sync Drive (HTTP ${r.status})`);
      } else {
        onNotify("Sync Google Drive masuk antrean cloud");
        void fetchCatalog();
      }
    } finally {
      setSyncing(false);
    }
  };

  const patchCuration = async (
    asset: CatalogAssetItem,
    patch: Partial<{
      approvedForAds: boolean;
      usableForOutro: boolean;
      curationStatus: "active" | "favorite" | "rejected" | "archived";
    }>,
  ) => {
    if (!capabilities.canManageMediaLibrary) return;
    const r = await studioFetch(
      `/api/clients/${encodeURIComponent(clientSlug)}/catalog/${encodeURIComponent(asset.fileId)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      },
    );
    if (r.ok) {
      const d = (await r.json()) as { asset?: CatalogAssetItem };
      if (d.asset && selectedAsset?.assetId === asset.assetId) {
        setSelectedAsset(d.asset);
      }
      onNotify(`Kurasi ${asset.fileName} diperbarui`);
      void fetchCatalog();
    }
  };

  const submitAutoDraft = async () => {
    if (!clientSlug || draftBrief.trim().length < 3) return;
    setDrafting(true);
    try {
      const r = await studioFetch("/api/jobs/auto-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client: clientSlug,
          brief: draftBrief.trim(),
          forAds: draftForAds,
          preferUnused: true,
          save: true,
        }),
      });
      const d = (await r.json()) as { ok?: boolean; spec?: { jobId: string }; error?: string };
      if (r.ok && d.spec?.jobId) {
        setShowAutoDraft(false);
        setDraftBrief("");
        onNotify(`Draft storyboard ${d.spec.jobId} dibuat`);
        onAutoDraftCreated(d.spec.jobId);
      } else {
        onNotify(d.error || "Gagal membuat auto-draft");
      }
    } finally {
      setDrafting(false);
    }
  };

  const addAssetToTimeline = (asset: CatalogAssetItem, startSec = 0, durationSec = 4) => {
    onAddSceneToJob({
      id: `sc-${Date.now()}`,
      type: asset.mediaKind === "photo" ? "image-pan" : "footage",
      durationSec,
      mediaSrc: asset.assetId,
      clipStartSec: startSec,
      secondaryClipStartSec: 0,
      transition: "fade",
      panDirection: "in",
    });
  };

  return (
    <section className="page-view">
      <div className="page-toolbar">
        <div className="toolbar-group">
          <h1 className="page-title">Media Library</h1>
          {stats ? (
            <div className="stat-strip tabular">
              <span className="pill">{stats.totalIndexed} Terindeks</span>
              <span className="pill pill-pass">{stats.unusedCount} Unused</span>
              <span className="pill">{stats.approvedAdsCount} Approved Ads</span>
            </div>
          ) : null}
        </div>
        <div className="toolbar-group">
          {capabilities.canUseReelcraftStudio ? (
            <button
              type="button"
              className="btn"
              onClick={() => setShowAutoDraft((v) => !v)}
            >
              <Sparkles size={13} aria-hidden="true" /> Auto-Draft Storyboard
            </button>
          ) : null}
          {capabilities.canManageMediaLibrary ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={triggerSyncDrive}
              disabled={syncing || !clientSlug}
            >
              <RefreshCw size={13} aria-hidden="true" /> {syncing ? "Menyinkronkan..." : "Sync Drive"}
            </button>
          ) : null}
        </div>
      </div>

      {showAutoDraft ? (
        <div className="inline-card">
          <div className="toolbar-group" style={{ justifyContent: "space-between", width: "100%" }}>
            <span style={{ fontWeight: 700 }}>Auto-Draft Storyboard</span>
            <button
              type="button"
              className="btn"
              style={{ height: 26, padding: "0 8px" }}
              aria-label="Tutup panel Auto-Draft"
              onClick={() => setShowAutoDraft(false)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="auto-draft-row">
            <input
              className="input"
              value={draftBrief}
              onChange={(e) => setDraftBrief(e.target.value)}
              placeholder="Contoh: PPF BMW 320i tahan baret untuk harian"
            />
            <label className="check-chip">
              <input
                type="checkbox"
                checked={draftForAds}
                onChange={(e) => setDraftForAds(e.target.checked)}
              />
              <span>Hanya Approved Ads</span>
            </label>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submitAutoDraft}
              disabled={drafting || draftBrief.trim().length < 3}
            >
              {drafting ? "Menyusun..." : "Buat Draft"}
            </button>
          </div>
        </div>
      ) : null}

      <div className="filter-bar">
        <div className="search-box">
          <Search size={14} style={{ color: "var(--muted)" }} aria-hidden="true" />
          <input
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari semantik: close-up poles mobil, ASMR, foto studio..."
            onKeyDown={(e) => {
              if (e.key === "Enter") void fetchCatalog();
            }}
          />
        </div>
        <div className="chip-row">
          <button
            type="button"
            className={`chip ${mediaKind === "" ? "active" : ""}`}
            onClick={() => setMediaKind("")}
          >
            Semua
          </button>
          <button
            type="button"
            className={`chip ${mediaKind === "video" ? "active" : ""}`}
            onClick={() => setMediaKind(mediaKind === "video" ? "" : "video")}
          >
            Video
          </button>
          <button
            type="button"
            className={`chip ${mediaKind === "photo" ? "active" : ""}`}
            onClick={() => setMediaKind(mediaKind === "photo" ? "" : "photo")}
          >
            Foto
          </button>
          <button
            type="button"
            className={`chip ${unusedOnly ? "active" : ""}`}
            onClick={() => setUnusedOnly((v) => !v)}
          >
            Unused (0x)
          </button>
          <button
            type="button"
            className={`chip ${approvedForAds ? "active" : ""}`}
            onClick={() => setApprovedForAds((v) => !v)}
          >
            Approved Ads
          </button>
          <button
            type="button"
            className={`chip ${usableForOutro ? "active" : ""}`}
            onClick={() => setUsableForOutro((v) => !v)}
          >
            Outro
          </button>
          <button
            type="button"
            className={`chip ${excludeDefects ? "active" : ""}`}
            onClick={() => setExcludeDefects((v) => !v)}
          >
            Bebas Defect
          </button>
        </div>
      </div>

      {loading ? (
        <div className="empty-state">Memuat katalog media...</div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          Belum ada aset terindeks yang cocok dengan filter ini.
        </div>
      ) : (
        <div className="catalog-grid">
          {items.map((asset) => {
            const thumb = mediaUrl(
              asset.contactSheetUrl || (asset.mediaKind === "photo" ? asset.proxyUrl : null),
            );
            return (
              <article key={asset.assetId} className="asset-card">
                <div className="asset-thumb">
                  {thumb ? (
                    <img src={thumb} alt={asset.fileName} loading="lazy" />
                  ) : (
                    <div className="asset-thumb-placeholder">
                      {asset.mediaKind === "photo" ? (
                        <ImageIcon size={24} color="#64748b" />
                      ) : (
                        <Film size={24} color="#64748b" />
                      )}
                    </div>
                  )}
                  <div className="asset-thumb-badges">
                    <span className="pill">
                      {asset.mediaKind === "photo"
                        ? "Foto"
                        : `${asset.durationSec ? `${asset.durationSec}s` : "Video"}`}
                    </span>
                    <span className={`pill ${asset.usedCount === 0 ? "pill-pass" : ""}`}>
                      {asset.usedCount}x
                    </span>
                  </div>
                </div>

                <div className="asset-body">
                  <div className="asset-title" title={asset.fileName}>
                    {asset.fileName}
                  </div>
                  <div className="asset-cluster">{asset.projectCluster}</div>
                  {asset.summary ? <p className="asset-summary">{asset.summary}</p> : null}
                  <div className="asset-tags">
                    {asset.approvedForAds ? (
                      <span className="pill pill-pass">
                        <ShieldCheck size={11} aria-hidden="true" /> Ads
                      </span>
                    ) : null}
                    {asset.usableForOutro ? <span className="pill">Outro</span> : null}
                    {asset.defects.slice(0, 2).map((d) => (
                      <span key={d} className="pill pill-fail">
                        {d}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="asset-actions">
                  <button
                    type="button"
                    className="btn"
                    style={{ height: 28, flex: 1 }}
                    onClick={() => void openPreview(asset)}
                  >
                    <Eye size={12} aria-hidden="true" /> Preview
                  </button>
                  {hasActiveJob && capabilities.canUseReelcraftStudio ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ height: 28, flex: 1 }}
                      onClick={() => addAssetToTimeline(asset)}
                    >
                      <Plus size={12} aria-hidden="true" /> Timeline
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {selectedAsset ? (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${selectedAsset.fileName}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedAsset(null);
          }}
        >
          <div className="modal-card">
            <div className="modal-header">
              <div>
                <div style={{ fontWeight: 700, fontSize: 15 }}>{selectedAsset.fileName}</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {selectedAsset.folderPath} · {selectedAsset.usedCount}x digunakan
                </div>
              </div>
              <button
                type="button"
                className="btn"
                style={{ height: 28, padding: "0 8px" }}
                aria-label="Tutup preview aset"
                onClick={() => setSelectedAsset(null)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-grid">
              <div className="modal-media">
                {selectedAsset.mediaKind === "video" && selectedAsset.proxyUrl ? (
                  <video
                    src={mediaUrl(selectedAsset.proxyUrl)}
                    controls
                    playsInline
                    style={{ width: "100%", maxHeight: 380, borderRadius: 10, background: "#0f172a" }}
                  />
                ) : selectedAsset.proxyUrl ? (
                  <img
                    src={mediaUrl(selectedAsset.proxyUrl)}
                    alt={selectedAsset.fileName}
                    style={{ width: "100%", maxHeight: 380, objectFit: "contain", borderRadius: 10, background: "#0f172a" }}
                  />
                ) : (
                  <div className="empty-state">Proxy 480p belum tersedia.</div>
                )}

                {capabilities.canManageMediaLibrary ? (
                  <div className="curation-bar">
                    <button
                      type="button"
                      className={`btn ${selectedAsset.approvedForAds ? "btn-approve" : ""}`}
                      onClick={() =>
                        void patchCuration(selectedAsset, {
                          approvedForAds: !selectedAsset.approvedForAds,
                        })
                      }
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />{" "}
                      {selectedAsset.approvedForAds ? "Approved Ads" : "Tandai Approved Ads"}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        void patchCuration(selectedAsset, {
                          usableForOutro: !selectedAsset.usableForOutro,
                        })
                      }
                    >
                      {selectedAsset.usableForOutro ? "Hapus Flag Outro" : "Tandai Outro"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() =>
                        void patchCuration(selectedAsset, {
                          curationStatus:
                            selectedAsset.curationStatus === "rejected" ? "active" : "rejected",
                        })
                      }
                    >
                      <XCircle size={13} aria-hidden="true" />{" "}
                      {selectedAsset.curationStatus === "rejected" ? "Pulihkan" : "Reject"}
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="modal-meta">
                {selectedAsset.summary ? (
                  <div className="meta-block">
                    <div className="field-label">Ringkasan Visual</div>
                    <div>{selectedAsset.summary}</div>
                  </div>
                ) : null}

                {segments.length > 0 ? (
                  <div className="meta-block">
                    <div className="field-label">Peta Segmen ({segments.length})</div>
                    <div className="segment-list">
                      {segments.map((seg) => (
                        <div key={seg.segmentId} className="segment-row">
                          <div>
                            <div className="tabular" style={{ fontWeight: 700, fontSize: 12 }}>
                              {seg.startSec}s - {seg.endSec}s · {seg.shotType || "shot"}
                            </div>
                            <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{seg.description}</div>
                          </div>
                          {hasActiveJob && capabilities.canUseReelcraftStudio ? (
                            <button
                              type="button"
                              className="btn"
                              style={{ height: 26, padding: "0 8px" }}
                              onClick={() => {
                                addAssetToTimeline(
                                  selectedAsset,
                                  seg.startSec,
                                  Math.max(1.5, Number((seg.endSec - seg.startSec).toFixed(1))),
                                );
                                setSelectedAsset(null);
                              }}
                            >
                              <Plus size={12} aria-hidden="true" /> Pakai
                            </button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="meta-block">
                  <div className="field-label">Riwayat Pemakaian ({usageHistory.length})</div>
                  {usageHistory.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>
                      Belum pernah dipakai di konten mana pun.
                    </div>
                  ) : (
                    <div className="segment-list">
                      {usageHistory.map((u) => (
                        <div key={u.usageId} className="segment-row">
                          <span style={{ fontWeight: 600 }}>{u.contentFormat}</span>
                          <span className="tabular" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                            {u.jobId || u.contentTaskId || "-"} · {u.usedAt.slice(0, 10)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
};
