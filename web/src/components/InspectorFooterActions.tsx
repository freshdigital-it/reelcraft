import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Play, Save } from "lucide-react";
import type { RenderTarget, VideoSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type { JobDetail, StudioCapabilities } from "../types";

interface InspectorFooterActionsProps {
  lang: StudioUiLang;
  job: JobDetail;
  capabilities?: StudioCapabilities;
  saving: boolean;
  mobileMode?: "inspector" | "qc-render";
  onUpdateSpec: (next: VideoSpec) => void;
  onSaveSpec: () => void;
  onRender: (target?: RenderTarget) => void;
  onOverrideGpu: () => void;
  onApprove: () => void;
}

export const InspectorFooterActions: React.FC<InspectorFooterActionsProps> = ({
  lang,
  job,
  capabilities,
  saving,
  mobileMode,
  onUpdateSpec,
  onSaveSpec,
  onRender,
  onOverrideGpu,
  onApprove,
}) => {
  const [confirmGpuOverride, setConfirmGpuOverride] = useState(false);
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  useEffect(() => {
    setConfirmGpuOverride(false);
  }, [job.jobId]);

  if (mobileMode === "inspector") {
    return (
      <div className="inspector-footer">
        <button type="button" className="btn btn-primary" onClick={onSaveSpec} disabled={saving}>
          <Save size={14} aria-hidden="true" />{" "}
          {saving ? t("Menyimpan...", "Saving...") : t("Simpan Perubahan", "Save Changes")}
        </button>
      </div>
    );
  }

  return (
    <div className="inspector-footer">
      {job.renderState.status === "waiting_for_runner" ? (
        <div className="hold-banner" role="status" aria-atomic="true">
          <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
            <AlertTriangle size={14} aria-hidden="true" /> HOLD: Menunggu Runner
          </div>
          <div>
            {job.renderState.holdReason || "Workload berat ditahan sementara Local Mac offline."}
          </div>
          {capabilities?.canOverrideCloudGpu !== false ? (
            !confirmGpuOverride ? (
              <button
                type="button"
                className="btn btn-warn"
                onClick={() => setConfirmGpuOverride(true)}
              >
                Override ke RunPod Cloud GPU
              </button>
            ) : (
              <div className="row-2">
                <button type="button" className="btn" onClick={() => setConfirmGpuOverride(false)}>
                  Batal
                </button>
                <button
                  type="button"
                  className="btn btn-warn"
                  onClick={() => {
                    setConfirmGpuOverride(false);
                    onOverrideGpu();
                  }}
                >
                  Ya, Jalankan RunPod
                </button>
              </div>
            )
          ) : (
            <div className="hold-banner-note">
              Hubungi Agency Admin untuk override RunPod Cloud GPU.
            </div>
          )}
        </div>
      ) : null}
      <div>
        <label className="field-label" htmlFor="render-target-select">
          Render Target
        </label>
        <select
          id="render-target-select"
          className="select"
          value={job.spec.renderTarget === "cloud-gpu" ? "auto" : (job.spec.renderTarget ?? "auto")}
          onChange={(e) =>
            onUpdateSpec({ ...job.spec, renderTarget: e.target.value as RenderTarget })
          }
        >
          <option value="auto">Auto (Ringan CF / Berat Mac)</option>
          <option value="cloudflare">Cloudflare Container</option>
          <option value="local-mac">Local Mac Runner</option>
        </select>
      </div>
      <div className="row-2">
        <button type="button" className="btn" onClick={onSaveSpec} disabled={saving}>
          <Save size={13} aria-hidden="true" /> {t("Simpan Spec", "Save Spec")}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() =>
            onRender(
              job.spec.renderTarget === "cloud-gpu" ? "auto" : (job.spec.renderTarget ?? "auto"),
            )
          }
          disabled={job.renderState.status === "rendering" || job.renderState.status === "queued"}
        >
          <Play size={13} aria-hidden="true" />{" "}
          {job.renderState.status === "rendering"
            ? "Rendering..."
            : job.renderState.status === "queued"
              ? "Queued..."
              : "Render MP4"}
        </button>
      </div>
      <button
        type="button"
        className="btn btn-approve"
        onClick={onApprove}
        disabled={!job.qcReport?.passed || job.approved || capabilities?.canApproveMedia === false}
      >
        <CheckCircle2 size={14} aria-hidden="true" />{" "}
        {job.approved
          ? job.reportingMediaId
            ? "Approved & Pushed"
            : "Approved"
          : job.spec.contentTaskId
            ? "Approve & Push Reporting"
            : "Approve Video"}
      </button>
    </div>
  );
};
