import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Lock, Save } from "lucide-react";
import { BrandKitSchema, type BrandKit, type VisualPolicy } from "../../../../src/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useClientsQuery,
  useUpdateBrandKitMutation,
} from "../../queries/brand-queries";
import type { StudioCapabilities } from "../../types";
import { BrandLogoField } from "./BrandLogoField";
import { WorkspaceIntegrationCard } from "./WorkspaceIntegrationCard";

export interface BrandSettingsTabProps {
  clientSlug: string;
  lang: StudioUiLang;
  capabilities: StudioCapabilities;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_BRAND_KIT = BrandKitSchema.parse({
  slug: "default",
  name: "Default",
  logoSrc: "default",
});

interface BrandFormDraft {
  name: string;
  locale: "id" | "en";
  googleDriveFolderId: string;
  primaryColor: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  blender3dMode: VisualPolicy["blender3dMode"];
  fontFamily: string;
  whatsappCtaLabel: string;
  locationFooter: string;
  logoSrc: string;
}

function toDraft(brand: BrandKit): BrandFormDraft {
  return {
    name: brand.name,
    locale: brand.locale ?? "id",
    googleDriveFolderId: brand.googleDriveFolderId ?? "",
    primaryColor: brand.primaryColor ?? DEFAULT_BRAND_KIT.primaryColor,
    accentColor: brand.accentColor ?? DEFAULT_BRAND_KIT.accentColor,
    backgroundColor: brand.backgroundColor ?? DEFAULT_BRAND_KIT.backgroundColor,
    textColor: brand.textColor ?? DEFAULT_BRAND_KIT.textColor,
    blender3dMode: brand.visualPolicy?.blender3dMode ?? "full",
    fontFamily: brand.fontFamily ?? "",
    whatsappCtaLabel: brand.whatsappCtaLabel ?? "",
    locationFooter: brand.locationFooter ?? "",
    logoSrc: brand.logoSrc ?? "",
  };
}

interface ColorFieldProps {
  id: string;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}

const ColorField: React.FC<ColorFieldProps> = ({ id, label, value, disabled, onChange }) => {
  const safePickerValue = HEX_COLOR_RE.test(value) ? value : DEFAULT_BRAND_KIT.backgroundColor;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[11px] font-semibold text-muted">
        {label}
      </label>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={safePickerValue}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-border-strong bg-surface p-0.5 disabled:opacity-50"
        />
        <input
          id={id}
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 text-xs text-text tabular-nums disabled:opacity-50"
        />
      </div>
    </div>
  );
};

export const BrandSettingsTab: React.FC<BrandSettingsTabProps> = ({
  clientSlug,
  lang,
  capabilities,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const canEdit = capabilities.canManageMediaLibrary;
  const clientsQuery = useClientsQuery(true);
  const updateMutation = useUpdateBrandKitMutation(clientSlug);

  const brandKit = useMemo(
    () => (clientsQuery.data ?? []).find((c) => c.slug === clientSlug) ?? null,
    [clientsQuery.data, clientSlug],
  );

  const [draft, setDraft] = useState<BrandFormDraft | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<string | null>(null);

  useEffect(() => {
    setFormError(null);
    setSaveSuccess(null);
    setIsDirty(false);
    setDraft(null);
  }, [clientSlug]);

  useEffect(() => {
    if (!brandKit) {
      if (!isDirty) setDraft(null);
      return;
    }
    setDraft((prev) => (prev === null || !isDirty ? toDraft(brandKit) : prev));
  }, [clientSlug, brandKit, isDirty]);

  const setField = <K extends keyof BrandFormDraft>(key: K, value: BrandFormDraft[K]) => {
    setSaveSuccess(null);
    setIsDirty(true);
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft || !brandKit || !canEdit) return;
    setFormError(null);
    setSaveSuccess(null);

    if (!draft.name.trim()) {
      setFormError(t("Nama brand wajib diisi.", "Brand name is required."));
      return;
    }
    if (!draft.logoSrc.trim()) {
      setFormError(t("Referensi logo wajib diisi.", "Logo reference is required."));
      return;
    }
    for (const [label, hex] of [
      ["Primary", draft.primaryColor],
      ["Accent", draft.accentColor],
      ["Background", draft.backgroundColor],
      ["Text", draft.textColor],
    ] as const) {
      if (!HEX_COLOR_RE.test(hex.trim())) {
        setFormError(
          t(
            `Warna ${label} harus berformat hex #RRGGBB.`,
            `${label} color must use #RRGGBB hex format.`,
          ),
        );
        return;
      }
    }

    const payload: BrandKit = {
      ...brandKit,
      slug: clientSlug,
      name: draft.name.trim(),
      locale: draft.locale,
      googleDriveFolderId: draft.googleDriveFolderId.trim() || undefined,
      primaryColor: draft.primaryColor.trim().toUpperCase(),
      accentColor: draft.accentColor.trim().toUpperCase(),
      backgroundColor: draft.backgroundColor.trim().toUpperCase(),
      textColor: draft.textColor.trim().toUpperCase(),
      fontFamily: draft.fontFamily.trim() || brandKit.fontFamily,
      logoSrc: draft.logoSrc.trim(),
      whatsappCtaLabel: draft.whatsappCtaLabel.trim() || brandKit.whatsappCtaLabel,
      locationFooter: draft.locationFooter.trim() || undefined,
      visualPolicy: {
        forbidOverlaySubtitle: brandKit.visualPolicy?.forbidOverlaySubtitle ?? true,
        forbidDarkMotionCards: brandKit.visualPolicy?.forbidDarkMotionCards ?? false,
        forbidHookCalloutOverlap: brandKit.visualPolicy?.forbidHookCalloutOverlap ?? true,
        blender3dMode: draft.blender3dMode,
        defaultSubjectScope: brandKit.visualPolicy?.defaultSubjectScope ?? "single",
        requireBeatSyncVo: brandKit.visualPolicy?.requireBeatSyncVo ?? false,
        requireAsrGate: brandKit.visualPolicy?.requireAsrGate ?? true,
        requireVisionCritic: brandKit.visualPolicy?.requireVisionCritic ?? false,
        edgeDefectAutoCrop: brandKit.visualPolicy?.edgeDefectAutoCrop,
      },
    };

    try {
      await updateMutation.mutateAsync(payload);
      setIsDirty(false);
      setSaveSuccess(t("Brand Kit berhasil disimpan.", "Brand Kit saved."));
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : t("Gagal menyimpan Brand Kit.", "Failed to save Brand Kit."),
      );
    }
  };

  if (clientsQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" role="tabpanel">
        <Skeleton className="h-72 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (clientsQuery.isError) {
    return (
      <div role="tabpanel">
        <ErrorState
          message={t("Gagal memuat Brand Kit workspace.", "Failed to load workspace Brand Kit.")}
          onRetry={() => void clientsQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      </div>
    );
  }

  if (!brandKit || !draft) {
    return (
      <div className="flex flex-col gap-4" role="tabpanel">
        <EmptyState
          title={t(
            `Brand Kit untuk "${clientSlug || "-"}" belum ditemukan.`,
            `Brand Kit for "${clientSlug || "-"}" was not found.`,
          )}
        />
        {canEdit && clientSlug ? (
          <WorkspaceIntegrationCard clientSlug={clientSlug} lang={lang} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" role="tabpanel">
      {!canEdit ? (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-border bg-surface-2 px-3.5 py-2.5 text-xs text-muted"
        >
          <Lock size={13} aria-hidden="true" />
          <span>
            {t(
              "Mode baca-saja. Anda tidak memiliki izin mengelola Brand Kit atau integrasi.",
              "Read-only mode. You do not have permission to edit Brand Kit or integrations.",
            )}
          </span>
        </div>
      ) : null}

      <Card className="p-5">
        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <h2 className="text-sm font-bold text-text">
              {t("Editor Brand Kit", "Brand Kit Editor")}
            </h2>
            <Badge tone={canEdit ? "success" : "neutral"}>
              <CheckCircle2 size={11} aria-hidden="true" />
              <span>{clientSlug}</span>
            </Badge>
          </div>

          <BrandLogoField
            clientSlug={clientSlug}
            logoSrc={draft.logoSrc}
            canEdit={canEdit}
            lang={lang}
            onLogoSrcChange={(next) => setField("logoSrc", next)}
            onUploaded={(r2Ref) => setField("logoSrc", r2Ref)}
          />

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Input
              id="brand-name"
              label={t("Nama Brand", "Brand Name")}
              value={draft.name}
              disabled={!canEdit}
              onChange={(e) => setField("name", e.target.value)}
            />
            <Select
              id="brand-locale"
              label={t("Bahasa Default", "Default Locale")}
              value={draft.locale}
              disabled={!canEdit}
              onChange={(e) => setField("locale", e.target.value === "en" ? "en" : "id")}
            >
              <option value="id">Bahasa Indonesia (id)</option>
              <option value="en">English (en)</option>
            </Select>
            <Select
              id="brand-blender-mode"
              label={t("Mode 3D Blender", "Blender 3D Mode")}
              value={draft.blender3dMode}
              disabled={!canEdit}
              onChange={(e) =>
                setField("blender3dMode", e.target.value as VisualPolicy["blender3dMode"])
              }
            >
              <option value="full">full</option>
              <option value="full_except_hook_outro">full_except_hook_outro</option>
              <option value="disabled">disabled</option>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <ColorField
              id="brand-primary-color"
              label={t("Warna Primary", "Primary Color")}
              value={draft.primaryColor}
              disabled={!canEdit}
              onChange={(next) => setField("primaryColor", next)}
            />
            <ColorField
              id="brand-accent-color"
              label={t("Warna Accent", "Accent Color")}
              value={draft.accentColor}
              disabled={!canEdit}
              onChange={(next) => setField("accentColor", next)}
            />
            <ColorField
              id="brand-bg-color"
              label={t("Warna Background", "Background Color")}
              value={draft.backgroundColor}
              disabled={!canEdit}
              onChange={(next) => setField("backgroundColor", next)}
            />
            <ColorField
              id="brand-text-color"
              label={t("Warna Teks", "Text Color")}
              value={draft.textColor}
              disabled={!canEdit}
              onChange={(next) => setField("textColor", next)}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Input
              id="brand-font-family"
              label="Font Family"
              value={draft.fontFamily}
              disabled={!canEdit}
              onChange={(e) => setField("fontFamily", e.target.value)}
            />
            <Input
              id="brand-gdrive-folder"
              label="Google Drive Folder ID"
              value={draft.googleDriveFolderId}
              disabled={!canEdit}
              onChange={(e) => setField("googleDriveFolderId", e.target.value)}
              placeholder={t("Opsional", "Optional")}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Input
              id="brand-wa-cta"
              label={t("Label CTA WhatsApp", "WhatsApp CTA Label")}
              value={draft.whatsappCtaLabel}
              disabled={!canEdit}
              onChange={(e) => setField("whatsappCtaLabel", e.target.value)}
            />
            <Input
              id="brand-location-footer"
              label={t("Footer Lokasi", "Location Footer")}
              value={draft.locationFooter}
              disabled={!canEdit}
              onChange={(e) => setField("locationFooter", e.target.value)}
              placeholder={t("Opsional", "Optional")}
            />
          </div>

          {formError ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {formError}
            </p>
          ) : null}

          {canEdit ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <span className="text-[11px] text-success">{saveSuccess ?? ""}</span>
              <Button type="submit" variant="primary" size="md" disabled={updateMutation.isPending}>
                <Save size={13} aria-hidden="true" />
                <span>
                  {updateMutation.isPending
                    ? t("Menyimpan...", "Saving...")
                    : t("Simpan Brand Kit", "Save Brand Kit")}
                </span>
              </Button>
            </div>
          ) : null}
        </form>
      </Card>

      {canEdit ? <WorkspaceIntegrationCard clientSlug={clientSlug} lang={lang} /> : null}
    </div>
  );
};
