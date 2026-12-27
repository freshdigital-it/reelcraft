import React from "react";
import { CheckCircle2, Plus, X, XCircle } from "lucide-react";
import { mediaUrl } from "../api-base";
import type {
  AssetSegmentItem,
  AssetUsageItem,
  CatalogAssetItem,
  StudioCapabilities,
} from "../types";

interface MediaAssetPreviewModalProps {
  asset: CatalogAssetItem;
  segments: AssetSegmentItem[];
  usageHistory: AssetUsageItem[];
  capabilities: StudioCapabilities;
  hasActiveJob: boolean;
  onClose: () => void;
  onPatchCuration: (
    asset: CatalogAssetItem,
    patch: Partial<{
      approvedForAds: boolean;
      usableForOutro: boolean;
      curationStatus: "active" | "favorite" | "rejected" | "archived";
    }>,
  ) => void;
  onUseSegment: (asset: CatalogAssetItem, startSec: number, durationSec: number) => void;
}

export const MediaAssetPreviewModal: React.FC<MediaAssetPreviewModalProps> = ({
  asset,
  segments,
  usageHistory,
  capabilities,
  hasActiveJob,
  onClose,
  onPatchCuration,
  onUseSegment,
}) => (
  <div
    className="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label={`Preview ${asset.fileName}`}
    onClick={(e) => {
      if (e.target === e.currentTarget) onClose();
    }}
  >
    <div className="modal-card">
      <div className="modal-header">
        <div>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{asset.fileName}</div>
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            {asset.folderPath} · {asset.usedCount}x digunakan
          </div>
        </div>
        <button
          type="button"
          className="btn"
          style={{ height: 28, padding: "0 8px" }}
          aria-label="Tutup preview aset"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-grid">
        <div className="modal-media">
          {asset.mediaKind === "video" && asset.proxyUrl ? (
            <video
              src={mediaUrl(asset.proxyUrl)}
              controls
              playsInline
              style={{
                width: "100%",
                maxHeight: 380,
                borderRadius: 10,
                background: "var(--surface-media)",
              }}
            />
          ) : asset.proxyUrl ? (
            <img
              src={mediaUrl(asset.proxyUrl)}
              alt={asset.fileName}
              style={{
                width: "100%",
                maxHeight: 380,
                objectFit: "contain",
                borderRadius: 10,
                background: "var(--surface-media)",
              }}
            />
          ) : (
            <div className="empty-state">Proxy 480p belum tersedia.</div>
          )}

          {capabilities.canManageMediaLibrary ? (
            <div className="curation-bar">
              <button
                type="button"
                className={`btn ${asset.approvedForAds ? "btn-approve" : ""}`}
                onClick={() => onPatchCuration(asset, { approvedForAds: !asset.approvedForAds })}
              >
                <CheckCircle2 size={13} aria-hidden="true" />{" "}
                {asset.approvedForAds ? "Approved Ads" : "Tandai Approved Ads"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onPatchCuration(asset, { usableForOutro: !asset.usableForOutro })}
              >
                {asset.usableForOutro ? "Hapus Flag Outro" : "Tandai Outro"}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() =>
                  onPatchCuration(asset, {
                    curationStatus: asset.curationStatus === "rejected" ? "active" : "rejected",
                  })
                }
              >
                <XCircle size={13} aria-hidden="true" />{" "}
                {asset.curationStatus === "rejected" ? "Pulihkan" : "Reject"}
              </button>
            </div>
          ) : null}
        </div>

        <div className="modal-meta">
          {asset.summary ? (
            <div className="meta-block">
              <div className="field-label">Ringkasan Visual</div>
              <div>{asset.summary}</div>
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
                          onUseSegment(
                            asset,
                            seg.startSec,
                            Math.max(1.5, Number((seg.endSec - seg.startSec).toFixed(1))),
                          );
                          onClose();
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
);
