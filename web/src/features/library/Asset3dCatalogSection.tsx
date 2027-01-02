import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Box, Loader2, Pencil, Search, Trash2, Upload } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  Select,
  Skeleton,
  Textarea,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  ASSET_3D_FORMATS,
  formatAssetBytes,
  useAssets3dQuery,
  useDeleteAsset3dMutation,
  useUpdateAsset3dMutation,
  type Asset3dRecord,
} from "../../queries/assets-3d-queries";
import { useEditorStore } from "../../stores/editor-store";
import { Asset3dUploadModal } from "./Asset3dUploadModal";

export interface Asset3dCatalogSectionProps {
  clientSlug: string;
  lang: StudioUiLang;
  canManage: boolean;
}

function parseTagsCsv(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key) && out.length < 20) {
      seen.add(key);
      out.push(clean.slice(0, 40));
    }
  }
  return out;
}

export const Asset3dCatalogSection: React.FC<Asset3dCatalogSectionProps> = ({
  clientSlug,
  lang,
  canManage,
}) => {
  const navigate = useNavigate();
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const activeJobId = useEditorStore((s) => s.activeJobId);
  const draftJob = useEditorStore((s) => s.draftJob);
  const applyScenesEdit = useEditorStore((s) => s.applyScenesEdit);

  const [formatFilter, setFormatFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);

  const [editingAsset, setEditingAsset] = useState<Asset3dRecord | null>(null);
  const [editName, setEditName] = useState("");
  const [editTags, setEditTags] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editError, setEditError] = useState<string | null>(null);

  const [deletingAsset, setDeletingAsset] = useState<Asset3dRecord | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setUploadOpen(false);
    setEditingAsset(null);
    setEditError(null);
    setDeletingAsset(null);
    setDeleteError(null);
  }, [clientSlug]);

  const assetsQuery = useAssets3dQuery(clientSlug, { format: formatFilter, q: searchQuery });
  const updateMutation = useUpdateAsset3dMutation(clientSlug);
  const deleteMutation = useDeleteAsset3dMutation(clientSlug);

  const assets = assetsQuery.data ?? [];

  const openEditModal = (asset: Asset3dRecord) => {
    setEditingAsset(asset);
    setEditName(asset.name);
    setEditTags(asset.tags.join(", "));
    setEditNotes(asset.notes ?? "");
    setEditError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAsset) return;
    const cleanName = editName.trim();
    if (!cleanName) {
      setEditError(t("Nama aset wajib diisi.", "Asset name is required."));
      return;
    }
    setEditError(null);
    try {
      await updateMutation.mutateAsync({
        assetId: editingAsset.assetId,
        name: cleanName,
        tags: parseTagsCsv(editTags),
        notes: editNotes.trim() || null,
      });
      pushNotice(t(`Aset "${cleanName}" diperbarui.`, `Asset "${cleanName}" updated.`), "success");
      setEditingAsset(null);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : t("Gagal memperbarui aset.", "Failed to update asset."));
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingAsset) return;
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(deletingAsset.assetId);
      pushNotice(
        t(`Aset "${deletingAsset.name}" dihapus.`, `Asset "${deletingAsset.name}" deleted.`),
        "info",
      );
      setDeletingAsset(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : t("Gagal menghapus aset.", "Failed to delete asset."));
    }
  };

  const handleUseIn3dStage = (asset: Asset3dRecord) => {
    if (!activeJobId || !draftJob || draftJob.spec.client !== clientSlug) {
      pushNotice(
        t(
          "Buka project workspace ini terlebih dahulu untuk memakai aset di Stage 3D.",
          "Open a project in this workspace first to use this asset in the 3D Stage.",
        ),
        "warn",
      );
      navigate(`/w/${encodeURIComponent(clientSlug)}/projects`);
      return;
    }
    const targetIdx = draftJob.scenes.findIndex((sc) => sc.type === "blender-3d");
    const r2Ref = `r2:${asset.r2Key}`;
    if (targetIdx < 0) {
      pushNotice(
        t(
          "Tambahkan scene Blender 3D dulu, lalu pilih aset ini dari Workspace 3D Catalog.",
          "Add a Blender 3D scene first, then pick this asset from the Workspace 3D Catalog.",
        ),
        "info",
      );
      navigate(`/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(activeJobId)}?stage=3d`);
      return;
    }
    const nextScenes = draftJob.scenes.map((sc, idx) => {
      if (idx !== targetIdx) return sc;
      const baseBlender = sc.blender ?? {
        preset: "turntable" as const,
        colorTransform: "AgX" as const,
        engine: "EEVEE" as const,
        samples: 32,
        durationSec: sc.durationSec,
        fps: draftJob.spec.fps || 30,
        width: draftJob.spec.width || 1080,
        height: draftJob.spec.height || 1920,
        outputKind: "mp4" as const,
        transparentBg: false,
      };
      return {
        ...sc,
        blender:
          asset.format === "blend"
            ? { ...baseBlender, sceneSrc: r2Ref, modelSrc: undefined }
            : { ...baseBlender, modelSrc: r2Ref, sceneSrc: undefined },
      };
    });
    applyScenesEdit(nextScenes);
    pushNotice(
      t(`"${asset.name}" dipasang ke scene Blender 3D.`, `"${asset.name}" attached to Blender 3D scene.`),
      "success",
    );
    navigate(`/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(activeJobId)}?stage=3d`);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-bold text-text">
            {t("Katalog Model Workspace", "Workspace Model Catalog")}
          </h2>
          <Badge tone="neutral" className="tabular-nums">
            {assets.length}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-52">
            <Search
              size={13}
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
            />
            <Input
              id="asset3d-search"
              aria-label={t("Cari aset 3D", "Search 3D assets")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("Cari nama atau tag...", "Search name or tag...")}
              className="pl-8"
            />
          </div>
          <div className="w-32">
            <Select
              id="asset3d-format-filter"
              aria-label={t("Filter format", "Filter format")}
              value={formatFilter}
              onChange={(e) => setFormatFilter(e.target.value)}
            >
              <option value="">{t("Semua Format", "All Formats")}</option>
              {ASSET_3D_FORMATS.map((fmt) => (
                <option key={fmt} value={fmt}>
                  .{fmt}
                </option>
              ))}
            </Select>
          </div>
          {canManage ? (
            <Button variant="primary" size="md" onClick={() => setUploadOpen(true)}>
              <Upload size={13} aria-hidden="true" />
              <span>{t("Unggah 3D", "Upload 3D")}</span>
            </Button>
          ) : null}
        </div>
      </div>

      {assetsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      ) : assetsQuery.isError ? (
        <ErrorState
          message={
            assetsQuery.error instanceof Error
              ? assetsQuery.error.message
              : t("Gagal memuat katalog aset 3D.", "Failed to load 3D asset catalog.")
          }
          onRetry={() => void assetsQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : assets.length === 0 ? (
        <EmptyState
          title={
            formatFilter || searchQuery
              ? t("Tidak ada aset 3D yang cocok dengan filter.", "No 3D assets match the current filter.")
              : t(
                  "Belum ada file .glb, .gltf, .fbx, .blend, atau .obj untuk workspace ini.",
                  "No .glb, .gltf, .fbx, .blend, or .obj files uploaded for this workspace yet.",
                )
          }
          action={
            canManage ? (
              <Button variant="primary" size="sm" onClick={() => setUploadOpen(true)}>
                <Upload size={13} aria-hidden="true" />
                <span>{t("Unggah Aset 3D Pertama", "Upload First 3D Asset")}</span>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {assets.map((asset) => (
            <Card key={asset.assetId} className="flex flex-col gap-3 p-4">
              <div className="relative aspect-video w-full overflow-hidden rounded-md border border-border bg-surface-2">
                {asset.thumbnailUrl ? (
                  <img
                    src={asset.thumbnailUrl}
                    alt={asset.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-muted">
                    <Box size={24} aria-hidden="true" />
                    <span className="text-[11px] font-semibold uppercase tracking-wider">.{asset.format}</span>
                  </div>
                )}
              </div>

              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-text">{asset.name}</div>
                  <div className="text-[11px] text-muted tabular-nums">
                    {formatAssetBytes(asset.sizeBytes)}
                  </div>
                </div>
                <Badge tone="primary" className="uppercase shrink-0">
                  {asset.format}
                </Badge>
              </div>

              {asset.tags.length > 0 ? (
                <div className="flex flex-wrap gap-1">
                  {asset.tags.slice(0, 3).map((tag) => (
                    <Badge key={tag} tone="neutral">
                      {tag}
                    </Badge>
                  ))}
                  {asset.tags.length > 3 ? (
                    <Badge tone="neutral" className="tabular-nums">
                      +{asset.tags.length - 3}
                    </Badge>
                  ) : null}
                </div>
              ) : null}

              {asset.notes ? (
                <p className="line-clamp-2 text-[11px] text-muted">{asset.notes}</p>
              ) : null}

              <div className="mt-auto flex items-center gap-1.5 pt-1">
                <Button
                  variant="default"
                  size="sm"
                  className="flex-1"
                  onClick={() => handleUseIn3dStage(asset)}
                >
                  <Box size={12} aria-hidden="true" />
                  <span>{t("Use in 3D Stage", "Use in 3D Stage")}</span>
                </Button>
                {canManage ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t(`Ubah ${asset.name}`, `Edit ${asset.name}`)}
                      onClick={() => openEditModal(asset)}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={t(`Hapus ${asset.name}`, `Delete ${asset.name}`)}
                      onClick={() => {
                        setDeleteError(null);
                        setDeletingAsset(asset);
                      }}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </Button>
                  </>
                ) : null}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Asset3dUploadModal
        open={uploadOpen}
        clientSlug={clientSlug}
        lang={lang}
        onClose={() => setUploadOpen(false)}
      />

      <Modal
        open={Boolean(editingAsset)}
        onClose={() => setEditingAsset(null)}
        disableClose={updateMutation.isPending}
        title={t("Ubah Metadata Aset 3D", "Edit 3D Asset Metadata")}
        footer={
          <>
            <Button variant="default" disabled={updateMutation.isPending} onClick={() => setEditingAsset(null)}>
              {t("Batal", "Cancel")}
            </Button>
            <Button
              type="submit"
              form="asset3d-edit-form"
              variant="primary"
              disabled={updateMutation.isPending}
            >
              {updateMutation.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
              <span>{t("Simpan", "Save")}</span>
            </Button>
          </>
        }
      >
        <form id="asset3d-edit-form" onSubmit={(e) => void handleSaveEdit(e)} className="flex flex-col gap-3">
          <Input
            id="asset3d-edit-name"
            label={t("Nama Aset", "Asset Name")}
            value={editName}
            maxLength={120}
            onChange={(e) => setEditName(e.target.value)}
            required
          />
          <Input
            id="asset3d-edit-tags"
            label={t("Tags (pisahkan dengan koma)", "Tags (comma-separated)")}
            value={editTags}
            onChange={(e) => setEditTags(e.target.value)}
          />
          <Textarea
            id="asset3d-edit-notes"
            label={t("Catatan", "Notes")}
            rows={3}
            maxLength={2000}
            value={editNotes}
            onChange={(e) => setEditNotes(e.target.value)}
          />
          {editError ? (
            <div role="alert" className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
              {editError}
            </div>
          ) : null}
        </form>
      </Modal>

      <Modal
        open={Boolean(deletingAsset)}
        onClose={() => setDeletingAsset(null)}
        disableClose={deleteMutation.isPending}
        title={t("Hapus Aset 3D", "Delete 3D Asset")}
        footer={
          <>
            <Button variant="default" onClick={() => setDeletingAsset(null)} disabled={deleteMutation.isPending}>
              {t("Batal", "Cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={deleteMutation.isPending}
              onClick={() => void handleConfirmDelete()}
            >
              {deleteMutation.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : null}
              <span>{t("Hapus Permanen", "Delete Permanently")}</span>
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-xs text-text">
          <p>
            {t(
              `File model "${deletingAsset?.name ?? ""}" beserta thumbnail-nya akan dihapus dari D1 dan R2.`,
              `Model file "${deletingAsset?.name ?? ""}" and its thumbnail will be deleted from D1 and R2.`,
            )}
          </p>
          {deleteError ? (
            <div role="alert" className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
              {deleteError}
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
};
