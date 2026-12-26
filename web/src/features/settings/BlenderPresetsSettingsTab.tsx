import React, { useMemo, useState } from "react";
import { Lock, Pencil, Plus, Trash2 } from "lucide-react";
import type { BlenderPresetConfig } from "../../../../src/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Textarea,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useBlenderPresetsQuery,
  useDeleteBlenderPresetMutation,
  useUpsertBlenderPresetMutation,
  type BlenderPresetRecord,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";

export interface BlenderPresetsSettingsTabProps {
  clientSlug: string;
  lang: StudioUiLang;
  canEdit: boolean;
}

const BUILTIN_PRESET_SLUGS = new Set([
  "explainer-9x16",
  "packshot-studio",
  "cad-turntable",
]);

const FALLBACK_BUILTIN_PRESETS: BlenderPresetRecord[] = [
  {
    id: "builtin-explainer-9x16",
    workspaceSlug: null,
    slug: "explainer-9x16",
    name: "Explainer 9:16",
    description: "Vertical motion explainer with AgX color management and 2x2 contact sheet QA.",
    config: { engine: "EEVEE", samples: 32, colorTransform: "AgX", transparentBg: false, preset: "exploded-layers" },
    isBuiltin: true,
    updatedAt: "",
  },
  {
    id: "builtin-packshot-studio",
    workspaceSlug: null,
    slug: "packshot-studio",
    name: "Packshot Studio",
    description: "Three-point studio lighting packshot preset for transparent overlay composites.",
    config: { engine: "CYCLES", samples: 64, colorTransform: "AgX", transparentBg: true, preset: "badge-3d" },
    isBuiltin: true,
    updatedAt: "",
  },
  {
    id: "builtin-cad-turntable",
    workspaceSlug: null,
    slug: "cad-turntable",
    name: "CAD Turntable",
    description: "Smooth 360-degree orthographic or low-FOV turntable for mechanical and CAD parts.",
    config: { engine: "EEVEE", samples: 32, colorTransform: "AgX", transparentBg: true, preset: "turntable" },
    isBuiltin: true,
    updatedAt: "",
  },
];

function readPresetString(config: Record<string, unknown>, key: string, fallback: string): string {
  const val = config[key];
  return typeof val === "string" && val.trim() ? val : fallback;
}

function readPresetNumber(config: Record<string, unknown>, key: string, fallback: number): number {
  const val = config[key];
  return typeof val === "number" && Number.isFinite(val) ? val : fallback;
}

function readPresetBoolean(config: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const val = config[key];
  return typeof val === "boolean" ? val : fallback;
}

const PresetSpecBadges: React.FC<{ config: Record<string, unknown> }> = ({ config }) => (
  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
    <Badge tone="primary">{readPresetString(config, "engine", "EEVEE")}</Badge>
    <Badge tone="neutral" className="tabular-nums">
      {readPresetNumber(config, "samples", 32)} samples
    </Badge>
    <Badge tone="neutral">{readPresetString(config, "colorTransform", "AgX")}</Badge>
    {readPresetBoolean(config, "transparentBg", false) ? (
      <Badge tone="success">RGBA</Badge>
    ) : null}
  </div>
);

export const BlenderPresetsSettingsTab: React.FC<BlenderPresetsSettingsTabProps> = ({
  clientSlug,
  lang,
  canEdit,
}) => {
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const presetsQuery = useBlenderPresetsQuery(clientSlug, true);
  const upsertPreset = useUpsertBlenderPresetMutation(clientSlug);
  const deletePreset = useDeleteBlenderPresetMutation(clientSlug);

  const [presetSlug, setPresetSlug] = useState("");
  const [presetName, setPresetName] = useState("");
  const [presetDescription, setPresetDescription] = useState("");
  const [presetEngine, setPresetEngine] = useState<"WORKBENCH" | "EEVEE" | "CYCLES">("EEVEE");
  const [presetSamples, setPresetSamples] = useState("32");
  const [presetColorTransform, setPresetColorTransform] = useState<"AgX" | "Filmic" | "Standard">("AgX");
  const [presetTransparentBg, setPresetTransparentBg] = useState(false);
  const [editingPresetSlug, setEditingPresetSlug] = useState<string | null>(null);

  const { builtinPresets, customPresets } = useMemo(() => {
    const all = presetsQuery.data ?? [];
    const builtinsFromApi = all.filter((p) => p.isBuiltin || BUILTIN_PRESET_SLUGS.has(p.slug));
    const seen = new Set(builtinsFromApi.map((p) => p.slug));
    const mergedBuiltins = [
      ...builtinsFromApi,
      ...FALLBACK_BUILTIN_PRESETS.filter((p) => !seen.has(p.slug)),
    ];
    const customs = all.filter((p) => !p.isBuiltin && !BUILTIN_PRESET_SLUGS.has(p.slug));
    return { builtinPresets: mergedBuiltins, customPresets: customs };
  }, [presetsQuery.data]);

  const resetPresetForm = () => {
    setPresetSlug("");
    setPresetName("");
    setPresetDescription("");
    setPresetEngine("EEVEE");
    setPresetSamples("32");
    setPresetColorTransform("AgX");
    setPresetTransparentBg(false);
    setEditingPresetSlug(null);
  };

  const handlePresetEdit = (preset: BlenderPresetRecord) => {
    setEditingPresetSlug(preset.slug);
    setPresetSlug(preset.slug);
    setPresetName(preset.name);
    setPresetDescription(preset.description ?? "");
    const engine = readPresetString(preset.config, "engine", "EEVEE");
    setPresetEngine(engine === "WORKBENCH" || engine === "CYCLES" ? engine : "EEVEE");
    setPresetSamples(String(readPresetNumber(preset.config, "samples", 32)));
    const colorTransform = readPresetString(preset.config, "colorTransform", "AgX");
    setPresetColorTransform(
      colorTransform === "Filmic" || colorTransform === "Standard" ? colorTransform : "AgX",
    );
    setPresetTransparentBg(readPresetBoolean(preset.config, "transparentBg", false));
  };

  const handlePresetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = presetSlug.trim().toLowerCase();
    const name = presetName.trim();
    const samples = Math.max(1, Math.round(Number(presetSamples) || 32));
    if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(slug)) {
      pushNotice(
        t(
          "Slug harus 2-63 karakter huruf kecil, angka, tanda hubung, atau garis bawah.",
          "Slug must be 2-63 lowercase letters, numbers, dashes, or underscores.",
        ),
        "warn",
      );
      return;
    }
    if (name.length < 2) {
      pushNotice(
        t("Nama preset minimal 2 karakter.", "Preset name must be at least 2 characters."),
        "warn",
      );
      return;
    }

    const config: BlenderPresetConfig = {
      preset: "custom",
      engine: presetEngine,
      samples,
      colorTransform: presetColorTransform,
      transparentBg: presetTransparentBg,
      durationSec: 3,
      fps: 30,
      width: 1080,
      height: 1920,
      outputKind: "mp4",
      device: "METAL",
    };

    try {
      await upsertPreset.mutateAsync({
        slug,
        name,
        description: presetDescription.trim() || undefined,
        config,
      });
      pushNotice(
        editingPresetSlug
          ? t(`Preset "${name}" diperbarui.`, `Preset "${name}" updated.`)
          : t(`Preset "${name}" disimpan.`, `Preset "${name}" saved.`),
        "success",
      );
      resetPresetForm();
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menyimpan preset.", "Failed to save preset."),
        "danger",
      );
    }
  };

  const handlePresetDelete = async (preset: BlenderPresetRecord) => {
    try {
      await deletePreset.mutateAsync(preset.slug);
      if (editingPresetSlug === preset.slug) resetPresetForm();
      pushNotice(t(`Preset "${preset.name}" dihapus.`, `Preset "${preset.name}" deleted.`), "info");
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menghapus preset.", "Failed to delete preset."),
        "danger",
      );
    }
  };

  return (
    <div className="flex flex-col gap-4" role="tabpanel">
      {presetsQuery.isLoading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : presetsQuery.isError ? (
        <ErrorState
          message={t(
            "Gagal memuat Blender presets workspace.",
            "Failed to load workspace Blender presets.",
          )}
          onRetry={() => void presetsQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : (
        <>
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">{t("Preset Bawaan", "Built-in Presets")}</h2>
              <Badge tone="neutral" className="tabular-nums">{builtinPresets.length}</Badge>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {builtinPresets.map((preset) => (
                <Card key={preset.slug} className="flex flex-col gap-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold text-text">{preset.name}</div>
                      <div className="truncate text-[11px] text-muted">{preset.slug}</div>
                    </div>
                    <Badge tone="neutral">
                      <Lock size={10} aria-hidden="true" />
                      <span>{t("Read-only", "Read-only")}</span>
                    </Badge>
                  </div>
                  {preset.description ? <p className="text-xs text-muted">{preset.description}</p> : null}
                  <PresetSpecBadges config={preset.config} />
                </Card>
              ))}
            </div>
          </div>

          {canEdit ? (
            <Card className="p-4">
              <form onSubmit={(e) => void handlePresetSubmit(e)} className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-text">
                    {editingPresetSlug
                      ? t(`Ubah Preset: ${editingPresetSlug}`, `Edit Preset: ${editingPresetSlug}`)
                      : t("Buat Custom Blender Preset", "Create Custom Blender Preset")}
                  </h2>
                  {editingPresetSlug ? (
                    <Button size="sm" variant="ghost" onClick={resetPresetForm}>
                      {t("Batal", "Cancel")}
                    </Button>
                  ) : null}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Input id="preset-slug" label="Slug" value={presetSlug} onChange={(e) => setPresetSlug(e.target.value)} placeholder="packshot-glossy" disabled={Boolean(editingPresetSlug)} required />
                  <Input id="preset-name" label={t("Nama Preset", "Preset Name")} value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Packshot Glossy" required />
                  <Select id="preset-engine" label="Engine" value={presetEngine} onChange={(e) => setPresetEngine(e.target.value as "WORKBENCH" | "EEVEE" | "CYCLES")}>
                    <option value="EEVEE">EEVEE</option>
                    <option value="CYCLES">CYCLES</option>
                    <option value="WORKBENCH">WORKBENCH</option>
                  </Select>
                  <Input id="preset-samples" label="Samples" type="number" min={1} max={2048} value={presetSamples} onChange={(e) => setPresetSamples(e.target.value)} className="tabular-nums" required />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Select id="preset-color-transform" label="Color Transform" value={presetColorTransform} onChange={(e) => setPresetColorTransform(e.target.value as "AgX" | "Filmic" | "Standard")}>
                    <option value="AgX">AgX</option>
                    <option value="Filmic">Filmic</option>
                    <option value="Standard">Standard</option>
                  </Select>
                  <div className="flex items-end pb-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-text">
                      <input type="checkbox" checked={presetTransparentBg} onChange={(e) => setPresetTransparentBg(e.target.checked)} className="h-3.5 w-3.5 rounded border-border-strong accent-primary" />
                      <span>{t("Background Transparan (RGBA)", "Transparent Background (RGBA)")}</span>
                    </label>
                  </div>
                  <div className="sm:col-span-2">
                    <Textarea id="preset-description" label={t("Deskripsi (Opsional)", "Description (Optional)")} rows={2} value={presetDescription} onChange={(e) => setPresetDescription(e.target.value)} placeholder={t("Catatan pencahayaan atau kamera", "Lighting or camera notes")} />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button type="submit" variant="primary" disabled={upsertPreset.isPending}>
                    <Plus size={14} aria-hidden="true" />
                    <span>
                      {upsertPreset.isPending
                        ? t("Menyimpan...", "Saving...")
                        : editingPresetSlug
                          ? t("Simpan Perubahan", "Save Changes")
                          : t("Simpan Preset", "Save Preset")}
                    </span>
                  </Button>
                </div>
              </form>
            </Card>
          ) : null}

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">
                {t("Preset Kustom Workspace", "Workspace Custom Presets")}
              </h2>
              <Badge tone="neutral" className="tabular-nums">{customPresets.length}</Badge>
            </div>
            {customPresets.length === 0 ? (
              <EmptyState
                title={t(
                  "Belum ada custom Blender preset di workspace ini.",
                  "No custom Blender presets in this workspace yet.",
                )}
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {customPresets.map((preset) => (
                  <Card key={preset.slug} className="flex flex-col gap-2.5 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-text">{preset.name}</div>
                        <div className="truncate text-[11px] text-muted">{preset.slug}</div>
                      </div>
                      {canEdit ? (
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="ghost" onClick={() => handlePresetEdit(preset)} aria-label={t(`Ubah ${preset.name}`, `Edit ${preset.name}`)}>
                            <Pencil size={12} aria-hidden="true" />
                          </Button>
                          <Button size="sm" variant="danger" disabled={deletePreset.isPending} onClick={() => void handlePresetDelete(preset)} aria-label={t(`Hapus ${preset.name}`, `Delete ${preset.name}`)}>
                            <Trash2 size={12} aria-hidden="true" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {preset.description ? <p className="text-xs text-muted">{preset.description}</p> : null}
                    <PresetSpecBadges config={preset.config} />
                  </Card>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
