import React from "react";
import { ArrowLeft, CheckCircle2, Play, Redo2, Save, Undo2 } from "lucide-react";
import type { JobGateRecord } from "../../../../src/types";
import { Badge, Button, GateBadge, Modal } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";

export type EditorStageKey = "vo" | "3d" | "timeline" | "qc";

export const STAGE_KEYS: EditorStageKey[] = ["vo", "3d", "timeline", "qc"];

export function parseStageParam(raw: string | null): EditorStageKey {
  if (raw && STAGE_KEYS.includes(raw as EditorStageKey)) {
    return raw as EditorStageKey;
  }
  return "vo";
}

export interface EditorStepperItem {
  key: EditorStageKey;
  label: string;
  gateStatus?: "pending" | "in_review" | "approved" | "rejected";
}

export function buildStepperItems(
  lang: StudioUiLang,
  gates: Record<"vo" | "contact_sheet" | "final_qc", JobGateRecord | null>,
  approved: boolean,
): EditorStepperItem[] {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  return [
    { key: "vo", label: t("1. Script & VO", "1. Script & VO"), gateStatus: gates.vo?.status ?? "pending" },
    {
      key: "3d",
      label: t("2. 3D & Contact Sheet", "2. 3D & Contact Sheet"),
      gateStatus: gates.contact_sheet?.status ?? "pending",
    },
    { key: "timeline", label: t("3. Timeline & Polish", "3. Timeline & Polish") },
    {
      key: "qc",
      label: t("4. QC & Export", "4. QC & Export"),
      gateStatus: gates.final_qc?.status ?? (approved ? "approved" : "pending"),
    },
  ];
}

export interface EditorStepperBarProps {
  lang: StudioUiLang;
  jobId: string;
  isDirty: boolean;
  stage: EditorStageKey;
  stepperItems: EditorStepperItem[];
  pastCount: number;
  futureCount: number;
  isSaving: boolean;
  isRendering: boolean;
  canApprove: boolean;
  approved: boolean;
  onBack: () => void;
  onSelectStage: (stage: EditorStageKey) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  onRender: () => void;
  onApprove: () => void;
}

export const EditorStepperBar: React.FC<EditorStepperBarProps> = ({
  lang,
  jobId,
  isDirty,
  stage,
  stepperItems,
  pastCount,
  futureCount,
  isSaving,
  isRendering,
  canApprove,
  approved,
  onBack,
  onSelectStage,
  onUndo,
  onRedo,
  onSave,
  onRender,
  onApprove,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={onBack}
          aria-label={t("Kembali ke Projects", "Back to Projects")}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </Button>
        <span className="truncate text-xs font-bold text-text max-w-[160px]" title={jobId}>
          {jobId}
        </span>
        {isDirty ? <Badge tone="warn">{t("Unsaved", "Unsaved")}</Badge> : null}

        <nav
          className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface-2 p-0.5"
          aria-label={t("Tahapan editor", "Editor stages")}
        >
          {stepperItems.map((item) => {
            const isActive = stage === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onSelectStage(item.key)}
                className={[
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer",
                  isActive
                    ? "bg-surface text-text border border-border shadow-xs"
                    : "text-muted hover:text-text border border-transparent",
                ].join(" ")}
              >
                <span>{item.label}</span>
                {item.gateStatus ? <GateBadge status={item.gateStatus} /> : null}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="sm"
          onClick={onUndo}
          disabled={pastCount === 0}
          aria-label={t("Undo", "Undo")}
          title="Undo (Cmd/Ctrl+Z)"
        >
          <Undo2 size={13} aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          onClick={onRedo}
          disabled={futureCount === 0}
          aria-label={t("Redo", "Redo")}
          title="Redo (Cmd/Ctrl+Shift+Z)"
        >
          <Redo2 size={13} aria-hidden="true" />
        </Button>
        <Button size="sm" onClick={onSave} disabled={isSaving}>
          <Save size={13} aria-hidden="true" />
          <span>{isSaving ? t("Menyimpan...", "Saving...") : t("Simpan", "Save")}</span>
        </Button>
        <Button size="sm" variant="primary" disabled={isRendering} onClick={onRender}>
          <Play size={13} aria-hidden="true" />
          <span>{isRendering ? t("Rendering...", "Rendering...") : "Render"}</span>
        </Button>
        <Button
          size="sm"
          variant="approve"
          disabled={!canApprove || approved}
          onClick={onApprove}
        >
          <CheckCircle2 size={13} aria-hidden="true" />
          <span>{approved ? "Approved" : "Approve"}</span>
        </Button>
      </div>
    </div>
  );
};

export interface UnsavedChangesModalProps {
  lang: StudioUiLang;
  open: boolean;
  isMobile: boolean;
  onStay: () => void;
  onLeave: () => void;
}

export const UnsavedChangesModal: React.FC<UnsavedChangesModalProps> = ({
  lang,
  open,
  isMobile,
  onStay,
  onLeave,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  return (
    <Modal
      open={open}
      title={t("Perubahan belum disimpan", "Unsaved changes")}
      onClose={onStay}
      footer={
        <>
          <Button onClick={onStay}>
            {isMobile ? t("Tetap di sini", "Stay") : t("Tetap di editor", "Stay in editor")}
          </Button>
          <Button variant="danger" onClick={onLeave}>
            {isMobile ? t("Tinggalkan", "Leave") : t("Tinggalkan tanpa simpan", "Leave without saving")}
          </Button>
        </>
      }
    >
      <p className="text-xs text-muted">
        {isMobile
          ? t(
              "Ada perubahan yang belum disimpan. Yakin ingin keluar dari editor?",
              "You have unsaved changes. Are you sure you want to leave the editor?",
            )
          : t(
              "Anda memiliki perubahan spec yang belum disimpan. Yakin ingin berpindah halaman?",
              "You have unsaved spec changes. Are you sure you want to leave this page?",
            )}
      </p>
    </Modal>
  );
};
