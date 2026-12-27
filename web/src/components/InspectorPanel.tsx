import React, { useEffect, useState } from "react";
import { CheckCircle2, Sliders, Volume2 } from "lucide-react";
import type { OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type { JobDetail, StudioCapabilities } from "../types";
import { InspectorFooterActions } from "./InspectorFooterActions";
import { InspectorPropsSection } from "./InspectorPropsSection";

interface InspectorPanelProps {
  lang?: StudioUiLang;
  job: JobDetail;
  capabilities?: StudioCapabilities;
  selectedScene: SceneSpec | null;
  selectedOverlay: OverlayLayer | null;
  onUpdateSpec: (next: VideoSpec) => void;
  onUpdateScene: (scene: SceneSpec) => void;
  onDeleteScene: (id: string) => void;
  onUpdateOverlay: (overlay: OverlayLayer) => void;
  onDeleteOverlay: (id: string) => void;
  onSaveSpec: () => void;
  onRender: (target?: RenderTarget) => void;
  onOverrideGpu: () => void;
  onApprove: () => void;
  saving: boolean;
  mobileMode?: "inspector" | "qc-render";
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  lang = "id",
  job,
  capabilities,
  selectedScene,
  selectedOverlay,
  onUpdateSpec,
  onUpdateScene,
  onDeleteScene,
  onUpdateOverlay,
  onDeleteOverlay,
  onSaveSpec,
  onRender,
  onOverrideGpu,
  onApprove,
  saving,
  mobileMode,
}) => {
  const [tab, setTab] = useState<"props" | "audio" | "qc">(
    mobileMode === "qc-render" ? "qc" : "props",
  );
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  useEffect(() => {
    if (mobileMode === "qc-render") setTab("qc");
    else if (mobileMode === "inspector" && tab === "qc") setTab("props");
  }, [mobileMode, tab]);

  return (
    <aside className="panel panel-right">
      {mobileMode !== "qc-render" ? (
        <div className="panel-tabs">
          <button
            type="button"
            className={`tab-btn ${tab === "props" ? "active" : ""}`}
            onClick={() => setTab("props")}
          >
            <Sliders size={14} aria-hidden="true" /> Inspector
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === "audio" ? "active" : ""}`}
            onClick={() => setTab("audio")}
          >
            <Volume2 size={14} aria-hidden="true" /> Audio & Copy
          </button>
          {!mobileMode ? (
            <button
              type="button"
              className={`tab-btn ${tab === "qc" ? "active" : ""}`}
              onClick={() => setTab("qc")}
            >
              <CheckCircle2 size={14} aria-hidden="true" /> QC
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="panel-body">
        {tab === "props" && (
          <InspectorPropsSection
            lang={lang}
            selectedScene={selectedScene}
            selectedOverlay={selectedOverlay}
            onUpdateScene={onUpdateScene}
            onDeleteScene={onDeleteScene}
            onUpdateOverlay={onUpdateOverlay}
            onDeleteOverlay={onDeleteOverlay}
          />
        )}

        {tab === "audio" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div>
              <label className="field-label">{t("Hook Pembuka", "Opening Hook")}</label>
              <input
                className="input"
                value={job.spec.hook.text}
                onChange={(e) =>
                  onUpdateSpec({ ...job.spec, hook: { ...job.spec.hook, text: e.target.value } })
                }
              />
            </div>
            <div>
              <label className="field-label">{t("Naskah Voiceover", "Voiceover Script")}</label>
              <textarea
                className="textarea"
                style={{ minHeight: 110 }}
                value={job.spec.vo.text}
                onChange={(e) =>
                  onUpdateSpec({ ...job.spec, vo: { ...job.spec.vo, text: e.target.value } })
                }
              />
            </div>
            <div>
              <label className="field-label">Headline Outro</label>
              <input
                className="input"
                value={job.spec.outro.headline}
                onChange={(e) =>
                  onUpdateSpec({ ...job.spec, outro: { ...job.spec.outro, headline: e.target.value } })
                }
              />
            </div>
            {job.spec.audio?.bgm ? (
              <div className="row-2">
                <div>
                  <label className="field-label">BGM Volume</label>
                  <input
                    type="number"
                    step="0.05"
                    className="input tabular"
                    value={job.spec.audio.bgm.volume}
                    onChange={(e) =>
                      onUpdateSpec({
                        ...job.spec,
                        audio: {
                          ...job.spec.audio!,
                          bgm: { ...job.spec.audio!.bgm!, volume: Number(e.target.value) },
                        },
                      })
                    }
                  />
                </div>
                <div>
                  <label className="field-label">Ducking Volume</label>
                  <input
                    type="number"
                    step="0.02"
                    className="input tabular"
                    value={job.spec.audio.bgm.duckVolume}
                    onChange={(e) =>
                      onUpdateSpec({
                        ...job.spec,
                        audio: {
                          ...job.spec.audio!,
                          bgm: { ...job.spec.audio!.bgm!, duckVolume: Number(e.target.value) },
                        },
                      })
                    }
                  />
                </div>
              </div>
            ) : null}
          </div>
        )}

        {tab === "qc" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div>
              <label className="field-label" htmlFor="content-task-id">
                Reporting Content Task ID (opsional)
              </label>
              <input
                id="content-task-id"
                className="input tabular"
                placeholder="task-123..."
                value={job.spec.contentTaskId ?? ""}
                onChange={(e) =>
                  onUpdateSpec({
                    ...job.spec,
                    contentTaskId: e.target.value.trim() || undefined,
                  })
                }
              />
            </div>
            {job.qcReport ? (
              <>
                <div className={`pill ${job.qcReport.passed ? "pill-pass" : "pill-fail"}`}>
                  {job.qcReport.passed ? "QC PASSED" : "QC FAILED"}
                </div>
                <div className="row-2">
                  <div className="list-item">
                    <span className="field-label">Loudness</span>
                    <strong className="tabular">{job.qcReport.integratedLufs} LUFS</strong>
                  </div>
                  <div className="list-item">
                    <span className="field-label">True Peak</span>
                    <strong className="tabular">{job.qcReport.truePeakDb} dBTP</strong>
                  </div>
                  <div className="list-item">
                    <span className="field-label">Ukuran File</span>
                    <strong className="tabular">{job.qcReport.sizeMiB} MiB</strong>
                  </div>
                  <div className="list-item">
                    <span className="field-label">Durasi</span>
                    <strong className="tabular">{job.qcReport.durationSec}s</strong>
                  </div>
                </div>
              </>
            ) : (
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {t("Belum ada hasil render QC untuk job ini.", "No QC render result for this job yet.")}
              </div>
            )}
            {job.renderState.logs.length > 0 ? (
              <pre className="log-box">{job.renderState.logs.join("\n")}</pre>
            ) : null}
          </div>
        )}
      </div>

      <InspectorFooterActions
        lang={lang}
        job={job}
        capabilities={capabilities}
        saving={saving}
        mobileMode={mobileMode}
        onUpdateSpec={onUpdateSpec}
        onSaveSpec={onSaveSpec}
        onRender={onRender}
        onOverrideGpu={onOverrideGpu}
        onApprove={onApprove}
      />
    </aside>
  );
};
