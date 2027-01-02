import React, { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Upload } from "lucide-react";
import { Button, Input, Modal, Textarea, cn } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  ASSET_3D_FORMATS,
  formatAssetBytes,
  useUploadAsset3dMutation,
} from "../../queries/assets-3d-queries";
import { useEditorStore } from "../../stores/editor-store";

const MAX_MODEL_BYTES = 25 * 1024 * 1024;
const MAX_THUMB_BYTES = 2 * 1024 * 1024;
const ALLOWED_MODEL_SET = new Set<string>(ASSET_3D_FORMATS);
const ALLOWED_THUMB_TYPES = new Set<string>(["image/png", "image/jpeg", "image/webp"]);

export interface Asset3dUploadModalProps {
  open: boolean;
  clientSlug: string;
  lang: StudioUiLang;
  onClose: () => void;
}

function getFileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function parseTagList(raw: string): string[] {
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

export const Asset3dUploadModal: React.FC<Asset3dUploadModalProps> = ({
  open,
  clientSlug,
  lang,
  onClose,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const uploadMutation = useUploadAsset3dMutation(clientSlug);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const thumbInputRef = useRef<HTMLInputElement | null>(null);

  const [modelFile, setModelFile] = useState<File | null>(null);
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [notes, setNotes] = useState("");
  const [dragging, setDragging] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setModelFile(null);
      setThumbFile(null);
      setName("");
      setTagsRaw("");
      setNotes("");
      setDragging(false);
      setFormError(null);
    }
  }, [open]);

  const selectModelFile = (file: File | null) => {
    if (!file) return;
    const ext = getFileExt(file.name);
    if (!ALLOWED_MODEL_SET.has(ext)) {
      setFormError(
        t(
          "Format tidak didukung. Pilih file .glb, .gltf, .fbx, .blend, atau .obj.",
          "Unsupported format. Choose a .glb, .gltf, .fbx, .blend, or .obj file.",
        ),
      );
      return;
    }
    if (file.size === 0) {
      setFormError(t("File model kosong.", "Model file is empty."));
      return;
    }
    if (file.size > MAX_MODEL_BYTES) {
      setFormError(t("Ukuran model melebihi batas 25 MiB.", "Model exceeds 25 MiB limit."));
      return;
    }
    setFormError(null);
    setModelFile(file);
    if (!name.trim()) {
      const dot = file.name.lastIndexOf(".");
      setName((dot > 0 ? file.name.slice(0, dot) : file.name).slice(0, 120));
    }
  };

  const selectThumbFile = (file: File | null) => {
    if (!file) return;
    if (file.type && !ALLOWED_THUMB_TYPES.has(file.type)) {
      setFormError(
        t(
          "Thumbnail harus PNG, JPEG, atau WebP.",
          "Thumbnail must be PNG, JPEG, or WebP.",
        ),
      );
      return;
    }
    if (file.size === 0 || file.size > MAX_THUMB_BYTES) {
      setFormError(t("Ukuran thumbnail maksimal 2 MiB.", "Thumbnail must be 2 MiB or smaller."));
      return;
    }
    setFormError(null);
    setThumbFile(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelFile) {
      setFormError(t("Pilih file model 3D terlebih dahulu.", "Select a 3D model file first."));
      return;
    }
    setFormError(null);
    try {
      const created = await uploadMutation.mutateAsync({
        file: modelFile,
        name: name.trim() || undefined,
        tags: parseTagList(tagsRaw),
        notes: notes.trim() || undefined,
        thumbnail: thumbFile,
      });
      pushNotice(
        t(`Aset "${created.name}" berhasil diunggah.`, `Asset "${created.name}" uploaded.`),
        "success",
      );
      onClose();
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : t("Gagal mengunggah aset 3D.", "Failed to upload 3D asset."),
      );
    }
  };

  const formId = "asset-3d-upload-form";

  return (
    <Modal
      open={open}
      onClose={onClose}
      disableClose={uploadMutation.isPending}
      title={t("Unggah Aset 3D", "Upload 3D Asset")}
      footer={
        <>
          <Button variant="default" onClick={onClose} disabled={uploadMutation.isPending}>
            {t("Batal", "Cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={!modelFile || uploadMutation.isPending}
          >
            {uploadMutation.isPending ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Upload size={14} aria-hidden="true" />
            )}
            <span>
              {uploadMutation.isPending
                ? t("Mengunggah...", "Uploading...")
                : t("Unggah Aset", "Upload Asset")}
            </span>
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            selectModelFile(e.dataTransfer.files?.[0] ?? null);
          }}
          className={cn(
            "flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors",
            dragging ? "border-primary bg-primary-tint" : "border-border-strong bg-surface-2",
          )}
        >
          <Upload size={18} className="text-muted" aria-hidden="true" />
          <div className="text-xs font-semibold text-text">
            {modelFile
              ? modelFile.name
              : t(
                  "Tarik & lepas file .glb, .gltf, .fbx, .blend, atau .obj",
                  "Drag & drop .glb, .gltf, .fbx, .blend, or .obj file",
                )}
          </div>
          <div className="text-[11px] text-muted tabular-nums">
            {modelFile
              ? formatAssetBytes(modelFile.size)
              : t("Maksimal 25 MiB", "Max 25 MiB")}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb,.gltf,.fbx,.blend,.obj"
            className="hidden"
            onChange={(e) => selectModelFile(e.target.files?.[0] ?? null)}
          />
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => fileInputRef.current?.click()}
          >
            {modelFile ? t("Ganti File", "Change File") : t("Pilih File Model", "Choose Model File")}
          </Button>
        </div>

        <Input
          id="asset3d-name"
          label={t("Nama Aset", "Asset Name")}
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("Mis. Botol Serum Hero", "e.g. Hero Serum Bottle")}
          required
        />

        <Input
          id="asset3d-tags"
          label={t("Tags (pisahkan dengan koma)", "Tags (comma-separated)")}
          value={tagsRaw}
          onChange={(e) => setTagsRaw(e.target.value)}
          placeholder="packshot, hero, v2"
        />

        <Textarea
          id="asset3d-notes"
          label={t("Catatan (Opsional)", "Notes (Optional)")}
          rows={2}
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={t("Skala, shader, atau catatan rigging...", "Scale, shader, or rigging notes...")}
        />

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-surface-2 px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <ImagePlus size={14} className="shrink-0 text-muted" aria-hidden="true" />
            <span className="truncate text-xs text-text">
              {thumbFile
                ? `${thumbFile.name} (${formatAssetBytes(thumbFile.size)})`
                : t("Thumbnail opsional (PNG/JPEG/WebP, maks 2 MiB)", "Optional thumbnail (PNG/JPEG/WebP, max 2 MiB)")}
            </span>
          </div>
          <input
            ref={thumbInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => selectThumbFile(e.target.files?.[0] ?? null)}
          />
          <div className="flex items-center gap-1.5">
            {thumbFile ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setThumbFile(null)}>
                {t("Hapus", "Clear")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="default"
              size="sm"
              onClick={() => thumbInputRef.current?.click()}
            >
              {t("Pilih Gambar", "Pick Image")}
            </Button>
          </div>
        </div>

        {formError ? (
          <div
            role="alert"
            className="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
          >
            {formError}
          </div>
        ) : null}
      </form>
    </Modal>
  );
};
