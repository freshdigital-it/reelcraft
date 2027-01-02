import React from "react";
import { Select } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  formatAssetBytes,
  useAssets3dQuery,
  type Asset3dRecord,
} from "../../queries/assets-3d-queries";

export interface Asset3dPickerFieldProps {
  clientSlug: string;
  lang: StudioUiLang;
  modelSrc?: string;
  sceneSrc?: string;
  onSelectAsset: (asset: Asset3dRecord) => void;
}

export const Asset3dPickerField: React.FC<Asset3dPickerFieldProps> = ({
  clientSlug,
  lang,
  modelSrc,
  sceneSrc,
  onSelectAsset,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const assetsQuery = useAssets3dQuery(clientSlug);
  const assets = assetsQuery.data ?? [];

  const selectedAssetId =
    assets.find(
      (a) =>
        `r2:${a.r2Key}` === modelSrc ||
        `r2:${a.r2Key}` === sceneSrc ||
        a.downloadUrl === modelSrc ||
        a.downloadUrl === sceneSrc,
    )?.assetId ?? "";

  return (
    <div className="flex flex-col gap-1.5">
      <Select
        id="blender-catalog-asset"
        label={t("Workspace 3D Catalog", "Workspace 3D Catalog")}
        value={selectedAssetId}
        disabled={assetsQuery.isLoading || assets.length === 0}
        onChange={(e) => {
          const picked = assets.find((a) => a.assetId === e.target.value);
          if (picked) onSelectAsset(picked);
        }}
      >
        <option value="">
          {assetsQuery.isLoading
            ? t("Memuat katalog 3D...", "Loading 3D catalog...")
            : assets.length === 0
              ? t("Belum ada aset 3D di katalog", "No 3D assets in catalog")
              : t("Pilih aset workspace (atau isi manual)", "Pick workspace asset (or enter manually)")}
        </option>
        {assets.map((asset) => (
          <option key={asset.assetId} value={asset.assetId}>
            {`${asset.name} (.${asset.format}, ${formatAssetBytes(asset.sizeBytes)})`}
          </option>
        ))}
      </Select>
      {assetsQuery.isError ? (
        <span className="text-[11px] text-danger">
          {t("Gagal memuat katalog 3D workspace.", "Failed to load workspace 3D catalog.")}
        </span>
      ) : null}
    </div>
  );
};
