import React, { useEffect, useState } from "react";
import {
  Box,
  CheckCircle2,
  Plus,
  Sparkles,
  XCircle,
} from "lucide-react";
import type { BlenderSpec, JobGateRecord, SceneSpec } from "../../../../src/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  GateBadge,
  Input,
  Select,
  Skeleton,
  Textarea,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useBlenderPresetsQuery,
  useUpdateGateMutation,
  type BlenderPresetRecord,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { JobDetail, StudioCapabilities } from "../../types";
import { Asset3dPickerField } from "./Asset3dPickerField";
import { ContactSheetPanel } from "./ContactSheetPanel";

export interface Blender3dStageProps {
  lang: StudioUiLang;
  clientSlug: string;
  job: JobDetail;
  gate: JobGateRecord | null;
  capabilities: StudioCapabilities;
  selectedSceneId: string | null;
  onSelectScene: (id: string) => void;
  onUpdateScene: (scene: SceneSpec) => void;
  onAdd3dScene: () => void;
  onJumpToRender: () => void;
}

const DEFAULT_BLENDER_SPEC: BlenderSpec = {
  preset: "turntable",
  colorTransform: "AgX",
  engine: "EEVEE",
  samples: 32,
  durationSec: 3,
  fps: 30,
  width: 1080,
  height: 1920,
  outputKind: "mp4",
  transparentBg: false,
};

const VALID_PRESET_ENUM = new Set<BlenderSpec["preset"]>([
  "turntable",
  "exploded-layers",
  "badge-3d",
  "custom",
]);

function normalizePresetKey(raw: unknown): BlenderSpec["preset"] {
  if (typeof raw === "string" && VALID_PRESET_ENUM.has(raw as BlenderSpec["preset"])) {
    return raw as BlenderSpec["preset"];
  }
  return "custom";
}

export const Blender3dStage: React.FC<Blender3dStageProps> = ({
  lang,
  clientSlug,
  job,
  gate,
  capabilities,
  selectedSceneId,
  onSelectScene,
  onUpdateScene,
  onAdd3dScene,
  onJumpToRender,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const presetsQuery = useBlenderPresetsQuery(clientSlug);
  const updateGateMutation = useUpdateGateMutation(job.jobId);

  const [note, setNote] = useState(gate?.note ?? "");
  useEffect(() => {
    setNote(gate?.note ?? "");
  }, [job.jobId, gate?.note]);

  const scenes3d = job.scenes.filter((s) => s.type === "blender-3d");
  const activeScene =
    scenes3d.find((s) => s.id === selectedSceneId) ?? scenes3d[0] ?? null;

  const blender: BlenderSpec = activeScene?.blender ?? DEFAULT_BLENDER_SPEC;
  const appliedPresetSlug =
    typeof blender.params?.presetSlug === "string"
      ? blender.params.presetSlug
      : "";
  const gateStatus = gate?.status ?? "pending";
  const presets = presetsQuery.data ?? [];

  const updateBlenderField = (patch: Partial<BlenderSpec>) => {
    if (!activeScene) return;
    onUpdateScene({
      ...activeScene,
      blender: {
        ...blender,
        ...patch,
      },
    });
  };

  const applyPreset = (preset: BlenderPresetRecord) => {
    if (!activeScene) return;
    const cfg = preset.config ?? {};
    const nextEngine =
      cfg.engine === "WORKBENCH" || cfg.engine === "EEVEE" || cfg.engine === "CYCLES"
        ? cfg.engine
        : blender.engine;
    const nextColor =
      cfg.colorTransform === "AgX" ||
      cfg.colorTransform === "Filmic" ||
      cfg.colorTransform === "Standard"
        ? cfg.colorTransform
        : blender.colorTransform;
    const nextSamples =
      typeof cfg.samples === "number" && cfg.samples > 0
        ? Math.round(cfg.samples)
        : blender.samples;
    const nextTransparent =
      typeof cfg.transparentBg === "boolean"
        ? cfg.transparentBg
        : blender.transparentBg;

    onUpdateScene({
      ...activeScene,
      blender: {
        ...blender,
        preset: normalizePresetKey(cfg.preset),
        engine: nextEngine,
        samples: nextSamples,
        colorTransform: nextColor,
        transparentBg: nextTransparent,
        durationSec:
          typeof cfg.durationSec === "number" && cfg.durationSec > 0
            ? cfg.durationSec
            : blender.durationSec,
        params: {
          ...(blender.params ?? {}),
          presetSlug: preset.slug,
        },
      },
    });
    pushNotice(
      t(`Preset "${preset.name}" diterapkan.`, `Preset "${preset.name}" applied.`),
      "success",
    );
  };

  const handleGateDecision = async (status: "approved" | "rejected") => {
    try {
      await updateGateMutation.mutateAsync({
        gateKey: "contact_sheet",
        input: {
          status,
          note: note.trim() || undefined,
        },
      });
      pushNotice(
        status === "approved"
          ? t("Gate 2 (Contact Sheet) disetujui.", "Gate 2 (Contact Sheet) approved.")
          : t("Gate 2 (Contact Sheet) ditolak.", "Gate 2 (Contact Sheet) rejected."),
        status === "approved" ? "success" : "warn",
      );
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal memperbarui Gate 2.", "Failed to update Gate 2."),
        "danger",
      );
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-4 p-4 lg:grid-cols-3">
      {/* Left 2 columns: 3D scene list + inspector */}
      <div className="flex flex-col gap-4 lg:col-span-2">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Box size={15} className="text-primary" aria-hidden="true" />
              <h2 className="text-sm font-bold text-text">{t("Scene Blender 3D", "Blender 3D Scenes")}</h2>
              <Badge tone="neutral" className="tabular-nums">
                {scenes3d.length}
              </Badge>
            </div>
            <Button variant="primary" size="sm" onClick={onAdd3dScene}>
              <Plus size={13} aria-hidden="true" />
              <span>{t("Tambah Scene 3D", "Add 3D Scene")}</span>
            </Button>
          </div>

          {scenes3d.length === 0 ? (
            <EmptyState
              title={t("Belum ada scene blender-3d di project ini.", "No blender-3d scenes in this project yet.")}
              action={
                <Button variant="primary" size="sm" onClick={onAdd3dScene}>
                  <Plus size={13} aria-hidden="true" />
                  <span>{t("Buat Scene 3D Pertama", "Create First 3D Scene")}</span>
                </Button>
              }
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              {scenes3d.map((sc, idx) => {
                const isActive = activeScene?.id === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => onSelectScene(sc.id)}
                    className={[
                      "inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer",
                      isActive
                        ? "border-primary bg-primary-tint text-primary"
                        : "border-border bg-surface-2 text-text hover:border-border-strong",
                    ].join(" ")}
                  >
                    <span className="tabular-nums">#{idx + 1}</span>
                    <span className="truncate max-w-[160px]">{sc.headline || sc.id}</span>
                    <span className="text-[11px] text-muted tabular-nums">{sc.durationSec.toFixed(1)}s</span>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        {activeScene ? (
          <Card className="flex flex-col gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">
                {t("Konfigurasi:", "Configuration:")} {activeScene.headline || activeScene.id}
              </h2>
              {appliedPresetSlug ? (
                <Badge tone="primary">{appliedPresetSlug}</Badge>
              ) : (
                <Badge tone="neutral">{blender.preset}</Badge>
              )}
            </div>

            {/* Presets row */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted">
                <Sparkles size={12} aria-hidden="true" />
                <span>{t("Blender Presets", "Blender Presets")}</span>
              </div>
              {presetsQuery.isLoading ? (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {presets.map((preset) => {
                    const isSelected = appliedPresetSlug === preset.slug;
                    return (
                      <Button
                        key={preset.id}
                        size="sm"
                        variant={isSelected ? "primary" : "default"}
                        onClick={() => applyPreset(preset)}
                      >
                        {preset.name}
                      </Button>
                    );
                  })}
                  {presets.length === 0 ? (
                    <span className="text-xs text-muted">
                      {t("Belum ada preset tersedia.", "No presets available.")}
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Select
                id="blender-engine"
                label="Engine"
                value={blender.engine}
                onChange={(e) =>
                  updateBlenderField({ engine: e.target.value as BlenderSpec["engine"] })
                }
              >
                <option value="EEVEE">EEVEE</option>
                <option value="CYCLES">CYCLES</option>
                <option value="WORKBENCH">WORKBENCH</option>
              </Select>

              <Input
                id="blender-samples"
                label="Samples"
                type="number"
                min={1}
                max={4096}
                className="tabular-nums"
                value={blender.samples}
                onChange={(e) => {
                  const val = Math.max(1, Math.round(Number(e.target.value) || 1));
                  updateBlenderField({ samples: val });
                }}
              />

              <Select
                id="blender-color-transform"
                label="Color Transform"
                value={blender.colorTransform}
                onChange={(e) =>
                  updateBlenderField({
                    colorTransform: e.target.value as BlenderSpec["colorTransform"],
                  })
                }
              >
                <option value="AgX">AgX</option>
                <option value="Filmic">Filmic</option>
                <option value="Standard">Standard</option>
              </Select>
            </div>

            <label className="inline-flex w-fit items-center gap-2 text-xs font-semibold text-text cursor-pointer">
              <input
                type="checkbox"
                checked={blender.transparentBg}
                onChange={(e) => updateBlenderField({ transparentBg: e.target.checked })}
              />
              <span>{t("Transparent Background (RGBA Alpha)", "Transparent Background (RGBA Alpha)")}</span>
            </label>

            <Asset3dPickerField
              clientSlug={clientSlug}
              lang={lang}
              modelSrc={blender.modelSrc}
              sceneSrc={blender.sceneSrc}
              onSelectAsset={(asset) => {
                const ref = `r2:${asset.r2Key}`;
                if (asset.format === "blend") {
                  updateBlenderField({ sceneSrc: ref, modelSrc: undefined });
                } else {
                  updateBlenderField({ modelSrc: ref, sceneSrc: undefined });
                }
                pushNotice(
                  t(`Aset "${asset.name}" dipilih.`, `Asset "${asset.name}" selected.`),
                  "success",
                );
              }}
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                id="blender-model-src"
                label={t("Model Asset (.glb / .blend)", "Model Asset (.glb / .blend)")}
                value={blender.modelSrc ?? blender.sceneSrc ?? ""}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    updateBlenderField({ modelSrc: undefined, sceneSrc: undefined });
                  } else if (raw.toLowerCase().endsWith(".blend")) {
                    updateBlenderField({ sceneSrc: e.target.value, modelSrc: undefined });
                  } else {
                    updateBlenderField({ modelSrc: e.target.value, sceneSrc: undefined });
                  }
                }}
                placeholder="assets/product.glb"
              />
              <Input
                id="blender-script-src"
                label={t("Modular Script (.py)", "Modular Script (.py)")}
                value={blender.scriptSrc ?? ""}
                onChange={(e) => updateBlenderField({ scriptSrc: e.target.value || undefined })}
                placeholder="blender/scenes/s01_hero.py"
              />
            </div>
          </Card>
        ) : null}
      </div>

      {/* Right column: Contact Sheet preview + Gate 2 decision */}
      <div className="flex flex-col gap-4">
        <ContactSheetPanel
          lang={lang}
          jobId={job.jobId}
          contactSheetUrl={job.contactSheetUrl}
          gate={gate}
          activeSceneId={activeScene?.id ?? null}
          has3dScene={scenes3d.length > 0}
          capabilities={capabilities}
          onJumpToRender={onJumpToRender}
        />

        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-text">
              {t("Keputusan Gate 2 (Contact Sheet)", "Gate 2 Decision (Contact Sheet)")}
            </h2>
            <GateBadge status={gateStatus} />
          </div>

          <Textarea
            id="gate-cs-note"
            label={t("Catatan Review", "Review Note")}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("Catatan framing, lighting, atau material...", "Framing, lighting, or material notes...")}
          />

          {gate?.decidedAt ? (
            <div className="text-[11px] text-muted tabular-nums">
              {t("Diperbarui:", "Updated:")} {new Date(gate.decidedAt).toLocaleString()}
              {gate.reviewerEmail ? ` (${gate.reviewerEmail})` : ""}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="approve"
              disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
              onClick={() => void handleGateDecision("approved")}
            >
              <CheckCircle2 size={14} aria-hidden="true" />
              <span>{t("Approve Contact Sheet", "Approve Contact Sheet")}</span>
            </Button>
            <Button
              variant="danger"
              disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
              onClick={() => void handleGateDecision("rejected")}
            >
              <XCircle size={14} aria-hidden="true" />
              <span>{t("Reject", "Reject")}</span>
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
};
