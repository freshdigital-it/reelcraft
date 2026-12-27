import React from "react";
import { Eye, Film, Image as ImageIcon, Plus, ShieldCheck } from "lucide-react";
import { mediaUrl } from "../api-base";
import type { CatalogAssetItem } from "../types";

interface MediaAssetCardProps {
  asset: CatalogAssetItem;
  canAddToTimeline: boolean;
  onPreview: (asset: CatalogAssetItem) => void;
  onAddToTimeline: (asset: CatalogAssetItem) => void;
}

export const MediaAssetCard: React.FC<MediaAssetCardProps> = ({
  asset,
  canAddToTimeline,
  onPreview,
  onAddToTimeline,
}) => {
  const thumb = mediaUrl(
    asset.contactSheetUrl || (asset.mediaKind === "photo" ? asset.proxyUrl : null),
  );

  return (
    <article className="asset-card">
      <div className="asset-thumb">
        {thumb ? (
          <img src={thumb} alt={asset.fileName} loading="lazy" />
        ) : (
          <div className="asset-thumb-placeholder">
            {asset.mediaKind === "photo" ? (
              <ImageIcon size={24} color="var(--muted)" />
            ) : (
              <Film size={24} color="var(--muted)" />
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
          onClick={() => onPreview(asset)}
        >
          <Eye size={12} aria-hidden="true" /> Preview
        </button>
        {canAddToTimeline ? (
          <button
            type="button"
            className="btn btn-primary"
            style={{ height: 28, flex: 1 }}
            onClick={() => onAddToTimeline(asset)}
          >
            <Plus size={12} aria-hidden="true" /> Timeline
          </button>
        ) : null}
      </div>
    </article>
  );
};
