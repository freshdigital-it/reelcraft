import React, { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Box,
  CheckCircle2,
  List,
  Play,
  Save,
  ShieldCheck,
  Volume2,
  XCircle,
} from "lucide-react";
import type { JobGateRecord, RenderTarget, SceneSpec, VideoSpec } from "../../../../src/types";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  GateBadge,
  Input,
  Select,
  Textarea,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import { useUpdateGateMutation } from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { JobDetail, StudioCapabilities } from "../../types";

export interface MobileCompanionViewProps {
  lang: StudioUiLang;
  job: JobDetail;
  gates: {
    vo: JobGateRecord | null;
    contact_sheet: JobGateRecord | null;
    final_qc: JobGateRecord | null;
  };
  capabilities: StudioCapabilities;
  saving: boolean;
  isDirty: boolean;
  onUpdateSpec: (next: VideoSpec) => void;
  onUpdateScene: (scene: SceneSpec) => void;
  onReorderScenes: (fromIdx: number, toIdx: number) => void;
  onSaveSpec: () => void;
  onRender: (target: RenderTarget) => void;
  onApprove: () => void;
}

type MobileTab = "vo" | "3d" | "scenes" | "qc";

export const MobileCompanionView: React.FC<MobileCompanionViewProps> = ({
  lang,
  job,
  gates,
  capabilities,
  saving,
  isDirty,
  onUpdateSpec,
  onUpdateScene,
  onReorderScenes,
  onSaveSpec,
  onRender,
  onApprove,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const pushNotice = useEditorStore((s) => s.pushNotice);
  const updateGateMutation = useUpdateGateMutation(job.jobId);

  const [activeTab, setActiveTab] = useState<MobileTab>("vo");
  const [voNote, setVoNote] = useState(gates.vo?.note ?? "");
  const [csNote, setCsNote] = useState(gates.contact_sheet?.note ?? "");

  const scenes3d = job.scenes.filter((s) => s.type === "blender-3d");
  const renderTarget: RenderTarget = job.spec.renderTarget ?? "auto";
  const isRendering =
    job.renderState.status === "rendering" || job.renderState.status === "queued";

  const decideGate = async (
    gateKey: "vo" | "contact_sheet",
    status: "approved" | "rejected",
    noteText: string,
  ) => {
    try {
      await updateGateMutation.mutateAsync({
        gateKey,
        input: { status, note: noteText.trim() || undefined },
      });
      pushNotice(
        status === "approved"
          ? t("Gate disetujui.", "Gate approved.")
          : t("Gate ditolak.", "Gate rejected."),
        status === "approved" ? "success" : "warn",
      );
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal memperbarui gate.", "Failed to update gate."),
        "danger",
      );
    }
  };

  const tabs: Array<{ key: MobileTab; label: string; icon: React.FC<{ size?: number }> }> = [
    { key: "vo", label: "VO", icon: Volume2 },
    { key: "3d", label: "3D", icon: Box },
    { key: "scenes", label: t("Scenes", "Scenes"), icon: List },
    { key: "qc", label: "QC & Export", icon: ShieldCheck },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden bg-bg">
      {/* Compact top save bar when dirty */}
      {isDirty ? (
        <div className="flex items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-3 py-2">
          <span className="text-xs font-semibold text-warn">
            {t("Perubahan belum disimpan", "Unsaved changes")}
          </span>
          <Button size="sm" variant="primary" className="min-h-[44px] px-4" onClick={onSaveSpec} disabled={saving}>
            <Save size={14} aria-hidden="true" />
            <span>{saving ? t("Menyimpan...", "Saving...") : t("Simpan", "Save")}</span>
          </Button>
        </div>
      ) : null}

      {/* Main scrollable tab body */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 pb-20">
        {activeTab === "vo" ? (
          <div className="flex flex-col gap-3">
            <Card className="flex flex-col gap-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-text">{t("Review VO (Gate 1)", "VO Review (Gate 1)")}</span>
                <GateBadge status={gates.vo?.status ?? "pending"} />
              </div>

              {job.voAudioSrc ? (
                <audio controls src={job.voAudioSrc} className="w-full" />
              ) : (
                <div className="rounded-md border border-dashed border-border-strong bg-surface-2 px-3 py-4 text-center text-xs text-muted">
                  {t("Audio VO belum tersedia.", "VO audio is not available yet.")}
                </div>
              )}

              <Textarea
                id="mobile-vo-text"
                label={t("Naskah VO", "VO Script")}
                rows={4}
                value={job.spec.vo?.text ?? ""}
                onChange={(e) =>
                  onUpdateSpec({
                    ...job.spec,
                    vo: { ...(job.spec.vo ?? { text: "" }), text: e.target.value },
                  })
                }
              />

              <Textarea
                id="mobile-vo-note"
                label={t("Catatan Gate 1", "Gate 1 Note")}
                rows={2}
                value={voNote}
                onChange={(e) => setVoNote(e.target.value)}
              />

              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="approve"
                  className="min-h-[44px] w-full"
                  disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
                  onClick={() => void decideGate("vo", "approved", voNote)}
                >
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>{t("Approve VO", "Approve VO")}</span>
                </Button>
                <Button
                  variant="danger"
                  className="min-h-[44px] w-full"
                  disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
                  onClick={() => void decideGate("vo", "rejected", voNote)}
                >
                  <XCircle size={15} aria-hidden="true" />
                  <span>{t("Reject", "Reject")}</span>
                </Button>
              </div>
            </Card>
          </div>
        ) : null}

        {activeTab === "3d" ? (
          <div className="flex flex-col gap-3">
            <Card className="flex flex-col gap-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-text">{t("3D Contact Sheet (Gate 2)", "3D Contact Sheet (Gate 2)")}</span>
                <GateBadge status={gates.contact_sheet?.status ?? "pending"} />
              </div>

              {job.contactSheetUrl ? (
                <div className="overflow-hidden rounded-lg border border-border bg-surface-2">
                  <img
                    src={job.contactSheetUrl}
                    alt={t("Contact Sheet 3D", "3D Contact Sheet")}
                    className="w-full h-auto object-contain"
                  />
                </div>
              ) : (
                <EmptyState
                  title={t("Contact sheet belum tersedia.", "Contact sheet not available yet.")}
                />
              )}

              {scenes3d.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  {scenes3d.map((sc, idx) => (
                    <div
                      key={sc.id}
                      className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs"
                    >
                      <span className="font-semibold text-text truncate">
                        #{idx + 1} {sc.headline || sc.id}
                      </span>
                      <Badge tone="neutral" className="tabular-nums shrink-0">
                        {sc.blender?.engine ?? "EEVEE"} · {sc.blender?.samples ?? 32}s
                      </Badge>
                    </div>
                  ))}
                </div>
              ) : null}

              <Textarea
                id="mobile-cs-note"
                label={t("Catatan Gate 2", "Gate 2 Note")}
                rows={2}
                value={csNote}
                onChange={(e) => setCsNote(e.target.value)}
              />

              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="approve"
                  className="min-h-[44px] w-full"
                  disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
                  onClick={() => void decideGate("contact_sheet", "approved", csNote)}
                >
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>{t("Approve Sheet", "Approve Sheet")}</span>
                </Button>
                <Button
                  variant="danger"
                  className="min-h-[44px] w-full"
                  disabled={!capabilities.canApproveMedia || updateGateMutation.isPending}
                  onClick={() => void decideGate("contact_sheet", "rejected", csNote)}
                >
                  <XCircle size={15} aria-hidden="true" />
                  <span>{t("Reject", "Reject")}</span>
                </Button>
              </div>
            </Card>
          </div>
        ) : null}

        {activeTab === "scenes" ? (
          <div className="flex flex-col gap-2.5">
            {job.scenes.length === 0 ? (
              <EmptyState title={t("Belum ada scene.", "No scenes yet.")} />
            ) : (
              job.scenes.map((scene, idx) => (
                <Card key={scene.id} className="flex flex-col gap-2.5 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="primary" className="tabular-nums">
                        #{idx + 1}
                      </Badge>
                      <Badge tone="neutral">{scene.type}</Badge>
                    </div>
                    <span className="text-xs font-semibold text-muted tabular-nums">
                      {scene.durationSec.toFixed(1)}s
                    </span>
                  </div>

                  <Input
                    aria-label={`${t("Headline scene", "Scene headline")} ${idx + 1}`}
                    value={scene.headline ?? ""}
                    onChange={(e) =>
                      onUpdateScene({
                        ...scene,
                        headline: e.target.value || undefined,
                      })
                    }
                    placeholder={t("Headline singkat...", "Short headline...")}
                    className="min-h-[44px] text-sm"
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <Button
                      className="min-h-[44px] w-full"
                      disabled={idx === 0}
                      onClick={() => onReorderScenes(idx, idx - 1)}
                    >
                      <ArrowUp size={15} aria-hidden="true" />
                      <span>{t("Naik", "Move Up")}</span>
                    </Button>
                    <Button
                      className="min-h-[44px] w-full"
                      disabled={idx === job.scenes.length - 1}
                      onClick={() => onReorderScenes(idx, idx + 1)}
                    >
                      <ArrowDown size={15} aria-hidden="true" />
                      <span>{t("Turun", "Move Down")}</span>
                    </Button>
                  </div>
                </Card>
              ))
            )}
          </div>
        ) : null}

        {activeTab === "qc" ? (
          <div className="flex flex-col gap-3">
            <Card className="flex flex-col gap-3 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold text-text">{t("QC & Export", "QC & Export")}</span>
                {job.qcReport ? (
                  <Badge tone={job.qcReport.passed ? "success" : "danger"}>
                    {job.qcReport.passed ? "QC PASS" : "QC FAIL"}
                  </Badge>
                ) : (
                  <Badge tone="neutral">{t("Belum ada QC", "No QC")}</Badge>
                )}
              </div>

              {job.mp4Url ? (
                <video
                  src={job.mp4Url}
                  controls
                  playsInline
                  className="w-full rounded-lg border border-border bg-black"
                />
              ) : null}

              {job.qcReport ? (
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-md border border-border bg-surface-2 p-2.5">
                    <div className="text-muted">{t("Durasi", "Duration")}</div>
                    <div className="font-bold text-text tabular-nums">
                      {job.qcReport.durationSec.toFixed(1)}s
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-surface-2 p-2.5">
                    <div className="text-muted">{t("Ukuran", "Size")}</div>
                    <div className="font-bold text-text tabular-nums">
                      {job.qcReport.sizeMiB.toFixed(1)} MiB
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-surface-2 p-2.5">
                    <div className="text-muted">LUFS</div>
                    <div className="font-bold text-text tabular-nums">
                      {job.qcReport.integratedLufs.toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-surface-2 p-2.5">
                    <div className="text-muted">True Peak</div>
                    <div className="font-bold text-text tabular-nums">
                      {job.qcReport.truePeakDb.toFixed(1)} dBTP
                    </div>
                  </div>
                </div>
              ) : null}

              <Select
                id="mobile-render-target"
                label="Render Target"
                className="min-h-[44px] text-sm"
                value={renderTarget}
                onChange={(e) =>
                  onUpdateSpec({
                    ...job.spec,
                    renderTarget: e.target.value as RenderTarget,
                  })
                }
              >
                <option value="auto">Auto</option>
                <option value="cloudflare">Cloudflare Container</option>
                <option value="local-mac">Local Mac Runner</option>
                <option value="cloud-gpu">Cloud GPU (RunPod)</option>
              </Select>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  className="min-h-[44px] w-full"
                  disabled={saving}
                  onClick={onSaveSpec}
                >
                  <Save size={15} aria-hidden="true" />
                  <span>{t("Simpan", "Save")}</span>
                </Button>
                <Button
                  variant="primary"
                  className="min-h-[44px] w-full"
                  disabled={isRendering}
                  onClick={() => onRender(renderTarget)}
                >
                  <Play size={15} aria-hidden="true" />
                  <span>
                    {job.renderState.status === "rendering"
                      ? t("Rendering...", "Rendering...")
                      : t("Render MP4", "Render MP4")}
                  </span>
                </Button>
              </div>

              <Button
                variant="approve"
                className="min-h-[44px] w-full"
                disabled={!job.qcReport?.passed || job.approved || !capabilities.canApproveMedia}
                onClick={onApprove}
              >
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>
                  {job.approved
                    ? t("Approved", "Approved")
                    : job.spec.contentTaskId
                      ? t("Approve & Push", "Approve & Push")
                      : t("Approve Video", "Approve Video")}
                </span>
              </Button>
            </Card>
          </div>
        ) : null}
      </div>

      {/* Fixed bottom tab bar with >= 44px touch targets */}
      <nav
        className="grid shrink-0 grid-cols-4 border-t border-border bg-surface"
        aria-label={t("Navigasi editor mobile", "Mobile editor navigation")}
      >
        {tabs.map(({ key, label, icon: Icon }) => {
          const isActive = activeTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={[
                "flex min-h-[52px] flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition-colors cursor-pointer",
                isActive ? "text-primary bg-primary-tint/50" : "text-muted hover:text-text",
              ].join(" ")}
            >
              <Icon size={17} aria-hidden="true" />
              <span className="truncate max-w-full px-1">{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
