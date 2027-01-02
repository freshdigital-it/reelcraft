import React, { useEffect, useRef, useState } from "react";
import { ImageIcon, Upload } from "lucide-react";
import { isSafeBrandLogoSrc } from "../../../../src/types";
import { mediaUrl } from "../../api-base";
import { Button, Input } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import { useUploadBrandLogoMutation } from "../../queries/brand-queries";

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface BrandLogoFieldProps {
  clientSlug: string;
  logoSrc: string;
  canEdit: boolean;
  lang: StudioUiLang;
  onLogoSrcChange: (next: string) => void;
  onUploaded: (r2Ref: string) => void;
}

function resolveLogoPreviewUrl(logoSrc: string): string | undefined {
  const trimmed = logoSrc.trim();
  if (!trimmed || !isSafeBrandLogoSrc(trimmed)) return undefined;
  if (trimmed.startsWith("r2:")) {
    const encodedKey = trimmed
      .slice(3)
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return mediaUrl(`/media/${encodedKey}`);
  }
  return mediaUrl(trimmed);
}

export const BrandLogoField: React.FC<BrandLogoFieldProps> = ({
  clientSlug,
  logoSrc,
  canEdit,
  lang,
  onLogoSrcChange,
  onUploaded,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadMutation = useUploadBrandLogoMutation(clientSlug);
  const [localError, setLocalError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [previewBroken, setPreviewBroken] = useState(false);

  useEffect(() => {
    setLocalError(null);
    setUploadSuccess(null);
    setPreviewBroken(false);
  }, [clientSlug]);

  useEffect(() => {
    setPreviewBroken(false);
  }, [logoSrc]);

  const previewUrl = resolveLogoPreviewUrl(logoSrc);

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !canEdit) return;
    setLocalError(null);
    setUploadSuccess(null);

    if (!ALLOWED_TYPES.has(file.type)) {
      setLocalError(
        t(
          "Format logo tidak didukung. Gunakan PNG, JPEG, atau WebP.",
          "Unsupported logo format. Use PNG, JPEG, or WebP.",
        ),
      );
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLocalError(
        t(
          "Ukuran logo melebihi batas maksimal 2 MiB.",
          "Logo size exceeds the 2 MiB maximum limit.",
        ),
      );
      return;
    }

    try {
      const result = await uploadMutation.mutateAsync(file);
      onUploaded(result.r2Ref);
      setUploadSuccess(
        t(
          "Logo terunggah. Klik Simpan Brand Kit untuk menyimpan referensi.",
          "Logo uploaded. Click Save Brand Kit to persist the reference.",
        ),
      );
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : t("Gagal mengunggah logo.", "Failed to upload logo."),
      );
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-2 p-3.5 sm:flex-row sm:items-center">
      <div className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface p-2">
        {previewUrl && !previewBroken ? (
          <img
            src={previewUrl}
            alt={t("Pratinjau logo brand", "Brand logo preview")}
            className="max-h-full max-w-full object-contain"
            onError={() => setPreviewBroken(true)}
          />
        ) : (
          <ImageIcon size={20} className="text-muted" aria-hidden="true" />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:gap-2">
          <div className="min-w-0 flex-1">
            <Input
              id="brand-logo-src"
              label={t("URL atau Referensi R2 Logo", "Logo URL or R2 Reference")}
              value={logoSrc}
              onChange={(e) => onLogoSrcChange(e.target.value)}
              disabled={!canEdit}
              placeholder="r2:brands/slug/logo.png"
              error={localError ?? undefined}
            />
          </div>
          {canEdit ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                aria-label={t("Pilih file logo brand", "Select brand logo file")}
                onChange={(e) => void handleFileChange(e)}
              />
              <Button
                variant="default"
                size="md"
                disabled={uploadMutation.isPending}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} aria-hidden="true" />
                <span>
                  {uploadMutation.isPending
                    ? t("Mengunggah...", "Uploading...")
                    : t("Unggah Logo", "Upload Logo")}
                </span>
              </Button>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
          <span>
            {t("PNG, JPEG, atau WebP, maks 2 MiB.", "PNG, JPEG, or WebP, max 2 MiB.")}
          </span>
          {uploadSuccess ? <span className="font-medium text-success">{uploadSuccess}</span> : null}
        </div>
      </div>
    </div>
  );
};
