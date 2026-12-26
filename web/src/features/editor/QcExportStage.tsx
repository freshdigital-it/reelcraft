import React from "react";
import { ArrowLeft, CheckCircle2, Play } from "lucide-react";
import type { RenderTarget, VideoSpec } from "../../../../src/types";
import { Badge, Button, Card, EmptyState, Select } from "../../design-system/primitives";
import {
  pickStudioText,
  type StudioHostContext,
  type StudioUiLang,
} from "../../host-context";
import type { JobDetail, StudioCapabilities } from "../../types";

export interface QcExportStageProps {
  lang: StudioUiLang;
  hostCtx: StudioHostContext;
  job: JobDetail;
  capabilities: StudioCapabilities;
  renderTarget: RenderTarget;
  isRendering: boolean;
  isApproving: boolean;
  approvedReturnReady: boolean;
  onUpdateSpec: (next: VideoSpec) => void;
  onRender: (target?: RenderTarget) => void;
  onOverrideGpu: () => void;
  onApprove: () => void;
}

export const QcExportStage: React.FC<QcExportStageProps> = ({
  lang,
  hostCtx,
  job,
  capabilities,
  renderTarget,
  isRendering,
  isApproving,
  approvedReturnReady,
  onUpdateSpec,
  onRender,
  onOverrideGpu,
  onApprove,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-4 p-4 lg:grid-cols-3">
      {approvedReturnReady && hostCtx.returnUrl ? (
        <div className="lg:col-span-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success-border bg-success-bg px-4 py-3 text-xs font-semibold text-success">
          <span>
            {t(
              "Video berhasil disetujui. Kembali ke task asal untuk melanjutkan.",
              "Video approved. Return to the host task to continue.",
            )}
          </span>
          <a
            href={hostCtx.returnUrl}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-success px-3 text-xs font-semibold text-white hover:opacity-90"
          >
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t("Kembali ke Task", "Back to Task")}</span>
          </a>
        </div>
      ) : null}

      {/* Left 2 columns: MP4 preview */}
      <Card className="flex flex-col gap-3 p-4 lg:col-span-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-text">{t("Preview MP4 Final", "Final MP4 Preview")}</h2>
          <Badge
            tone={
              job.renderState.status === "done"
                ? "success"
                : job.renderState.status === "error"
                  ? "danger"
                  : "neutral"
            }
          >
            {job.renderState.status}
          </Badge>
        </div>
        {job.mp4Url ? (
          <video
            src={job.mp4Url}
            controls
            className="max-h-[60vh] w-full rounded-lg border border-border bg-black object-contain"
          />
        ) : (
          <EmptyState
            title={t("Belum ada file MP4 yang dirender.", "No rendered MP4 available yet.")}
            action={
              <Button
                variant="primary"
                size="sm"
                disabled={isRendering}
                onClick={() => onRender(renderTarget)}
              >
                <Play size={13} aria-hidden="true" />
                <span>{t("Render MP4", "Render MP4")}</span>
              </Button>
            }
          />
        )}

        {job.renderState.logs.length > 0 ? (
          <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-3 text-[11px] font-mono text-muted">
            {job.renderState.logs.join("\n")}
          </pre>
        ) : null}
      </Card>

      {/* Right column: QC Report + Render Target + Approve */}
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-text">{t("Laporan QC", "QC Report")}</h2>
            {job.qcReport ? (
              <Badge tone={job.qcReport.passed ? "success" : "danger"}>
                {job.qcReport.passed ? "PASS" : "FAIL"}
              </Badge>
            ) : (
              <Badge tone="neutral">{t("Pending", "Pending")}</Badge>
            )}
          </div>

          {job.qcReport ? (
            <>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-border bg-surface-2 p-2.5">
                  <div className="text-muted">{t("Durasi", "Duration")}</div>
                  <div className="text-sm font-bold text-text tabular-nums">
                    {job.qcReport.durationSec.toFixed(2)}s
                  </div>
                </div>
                <div className="rounded-md border border-border bg-surface-2 p-2.5">
                  <div className="text-muted">{t("Ukuran", "Size")}</div>
                  <div className="text-sm font-bold text-text tabular-nums">
                    {job.qcReport.sizeMiB.toFixed(2)} MiB
                  </div>
                </div>
                <div className="rounded-md border border-border bg-surface-2 p-2.5">
                  <div className="text-muted">Loudness</div>
                  <div className="text-sm font-bold text-text tabular-nums">
                    {job.qcReport.integratedLufs.toFixed(1)} LUFS
                  </div>
                </div>
                <div className="rounded-md border border-border bg-surface-2 p-2.5">
                  <div className="text-muted">True Peak</div>
                  <div className="text-sm font-bold text-text tabular-nums">
                    {job.qcReport.truePeakDb.toFixed(1)} dBTP
                  </div>
                </div>
              </div>

              {job.qcReport.reasons.length > 0 ? (
                <ul className="flex flex-col gap-1 rounded-md border border-danger-border bg-danger-bg p-2.5 text-xs text-danger">
                  {job.qcReport.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-muted">
              {t(
                "Jalankan render terlebih dahulu untuk menghasilkan laporan qc-report.json.",
                "Run a render first to generate qc-report.json.",
              )}
            </p>
          )}
        </Card>

        <Card className="flex flex-col gap-3 p-4">
          <h2 className="text-sm font-bold text-text">{t("Render & Approval", "Render & Approval")}</h2>

          <Select
            id="qc-render-target"
            label="Render Target"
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

          {job.renderState.status === "waiting_for_runner" ? (
            <div className="flex flex-col gap-2 rounded-md border border-warn-border bg-warn-bg p-3 text-xs text-warn">
              <div className="font-bold">{t("HOLD: Menunggu Runner", "HOLD: Waiting for Runner")}</div>
              <div>
                {job.renderState.holdReason ||
                  t(
                    "Workload berat menunggu runner tersedia.",
                    "Heavy workload waiting for an available runner.",
                  )}
              </div>
              {capabilities.canOverrideCloudGpu ? (
                <Button size="sm" onClick={onOverrideGpu}>
                  {t("Override ke Cloud GPU", "Override to Cloud GPU")}
                </Button>
              ) : null}
            </div>
          ) : null}

          <Button
            variant="primary"
            disabled={isRendering}
            onClick={() => onRender(renderTarget)}
          >
            <Play size={14} aria-hidden="true" />
            <span>
              {job.renderState.status === "rendering"
                ? t("Rendering...", "Rendering...")
                : job.renderState.status === "queued"
                  ? t("Queued...", "Queued...")
                  : t("Render MP4", "Render MP4")}
            </span>
          </Button>

          <Button
            variant="approve"
            disabled={
              !job.qcReport?.passed ||
              job.approved ||
              !capabilities.canApproveMedia ||
              isApproving
            }
            onClick={onApprove}
          >
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>
              {job.approved
                ? job.reportingMediaId
                  ? t("Approved & Pushed", "Approved & Pushed")
                  : t("Approved", "Approved")
                : job.spec.contentTaskId
                  ? t("Approve & Push Webhook", "Approve & Push Webhook")
                  : t("Approve Video", "Approve Video")}
            </span>
          </Button>
        </Card>
      </div>
    </div>
  );
};
