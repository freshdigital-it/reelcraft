import React, { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Play, Save, Sliders, Trash2, Volume2 } from "lucide-react";
import type { Keyframe, OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type { JobDetail, StudioCapabilities } from "../types";
import { BezierEditor } from "./BezierEditor";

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
  const [confirmGpuOverride, setConfirmGpuOverride] = useState(false);
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  useEffect(() => {
    if (mobileMode === "qc-render") setTab("qc");
    else if (mobileMode === "inspector" && tab === "qc") setTab("props");
  }, [mobileMode, tab]);

  useEffect(() => {
    setConfirmGpuOverride(false);
  }, [job.jobId]);

  const activeBezier: [number, number, number, number] =
    selectedOverlay?.keyframes?.[1]?.bezier ??
    selectedScene?.keyframes?.[1]?.bezier ??
    [0.25, 0.1, 0.25, 1];

  const updateBezier = (bezier: [number, number, number, number]) => {
    const buildKfs = (existing?: Keyframe[]): Keyframe[] => {
      const k0: Keyframe = existing?.[0] ?? { atProgress: 0, x: 0, y: 24, scale: 0.94, rotation: 0, opacity: 0, easing: "ease-in-out" };
      const k1: Keyframe = existing?.[1] ?? { atProgress: 1, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, easing: "ease-in-out" };
      return [k0, { ...k1, bezier }];
    };

    if (selectedOverlay) {
      onUpdateOverlay({ ...selectedOverlay, keyframes: buildKfs(selectedOverlay.keyframes) });
    } else if (selectedScene) {
      onUpdateScene({ ...selectedScene, keyframes: buildKfs(selectedScene.keyframes) });
    }
  };

  return (
    <aside className="panel panel-right">
      {mobileMode !== "qc-render" ? (
        <div className="panel-tabs">
          <button type="button" className={`tab-btn ${tab === "props" ? "active" : ""}`} onClick={() => setTab("props")}>
            <Sliders size={14} aria-hidden="true" /> Inspector
          </button>
          <button type="button" className={`tab-btn ${tab === "audio" ? "active" : ""}`} onClick={() => setTab("audio")}>
            <Volume2 size={14} aria-hidden="true" /> Audio & Copy
          </button>
          {!mobileMode ? (
            <button type="button" className={`tab-btn ${tab === "qc" ? "active" : ""}`} onClick={() => setTab("qc")}>
              <CheckCircle2 size={14} aria-hidden="true" /> QC
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="panel-body">
        {tab === "props" && (
          <>
            {selectedScene ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 700 }}>Scene: {selectedScene.id}</span>
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ height: 26 }}
                    aria-label={`Hapus scene ${selectedScene.id}`}
                    onClick={() => onDeleteScene(selectedScene.id)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
                <div className="row-2">
                  <div>
                    <label className="field-label">{t("Tipe Scene", "Scene Type")}</label>
                    <select
                      className="select"
                      value={selectedScene.type}
                      onChange={(e) =>
                        onUpdateScene({ ...selectedScene, type: e.target.value as SceneSpec["type"] })
                      }
                    >
                      <option value="footage">Footage</option>
                      <option value="motion-card">Motion Card</option>
                      <option value="kinetic-text">Kinetic Text</option>
                      <option value="image-pan">Image Pan</option>
                      <option value="split-screen">Split Screen</option>
                      <option value="before-after">Before / After</option>
                      <option value="blender-3d">Blender 3D</option>
                    </select>
                  </div>
                  <div>
                    <label className="field-label">{t("Durasi (detik)", "Duration (sec)")}</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.5"
                      className="input tabular"
                      value={selectedScene.durationSec}
                      onChange={(e) =>
                        onUpdateScene({ ...selectedScene, durationSec: Math.max(0.5, Number(e.target.value)) })
                      }
                    />
                  </div>
                </div>
                <div className="row-2">
                  <div>
                    <label className="field-label">{t("Transisi", "Transition")}</label>
                    <select
                      className="select"
                      value={selectedScene.transition}
                      onChange={(e) =>
                        onUpdateScene({ ...selectedScene, transition: e.target.value as SceneSpec["transition"] })
                      }
                    >
                      <option value="fade">Fade</option>
                      <option value="slide-left">Slide Left</option>
                      <option value="zoom">Zoom</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                  <div>
                    <label className="field-label">Badge</label>
                    <input
                      className="input"
                      value={selectedScene.badge ?? ""}
                      onChange={(e) => onUpdateScene({ ...selectedScene, badge: e.target.value || undefined })}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">Headline</label>
                  <input
                    className="input"
                    value={selectedScene.headline ?? ""}
                    onChange={(e) => onUpdateScene({ ...selectedScene, headline: e.target.value || undefined })}
                  />
                </div>
                <div>
                  <label className="field-label">Body</label>
                  <textarea
                    className="textarea"
                    value={selectedScene.body ?? ""}
                    onChange={(e) => onUpdateScene({ ...selectedScene, body: e.target.value || undefined })}
                  />
                </div>
                <div>
                  <label className="field-label">Keyframe Easing Curve</label>
                  <BezierEditor value={activeBezier} onChange={updateBezier} />
                </div>
              </div>
            ) : null}

            {selectedOverlay ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ fontWeight: 700 }}>Overlay: {selectedOverlay.kind}</span>
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ height: 26 }}
                    aria-label={`Hapus overlay ${selectedOverlay.id}`}
                    onClick={() => onDeleteOverlay(selectedOverlay.id)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
                <div className="row-2">
                  <div>
                    <label className="field-label">Start (s)</label>
                    <input
                      type="number"
                      step="0.1"
                      className="input tabular"
                      value={selectedOverlay.startSec}
                      onChange={(e) =>
                        onUpdateOverlay({ ...selectedOverlay, startSec: Math.max(0, Number(e.target.value)) })
                      }
                    />
                  </div>
                  <div>
                    <label className="field-label">Durasi (s)</label>
                    <input
                      type="number"
                      step="0.1"
                      className="input tabular"
                      value={selectedOverlay.durationSec}
                      onChange={(e) =>
                        onUpdateOverlay({ ...selectedOverlay, durationSec: Math.max(0.5, Number(e.target.value)) })
                      }
                    />
                  </div>
                </div>
                <div className="row-2">
                  <div>
                    <label className="field-label">Posisi X</label>
                    <input
                      type="number"
                      className="input tabular"
                      value={selectedOverlay.x}
                      onChange={(e) => onUpdateOverlay({ ...selectedOverlay, x: Number(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Posisi Y</label>
                    <input
                      type="number"
                      className="input tabular"
                      value={selectedOverlay.y}
                      onChange={(e) => onUpdateOverlay({ ...selectedOverlay, y: Number(e.target.value) })}
                    />
                  </div>
                </div>
                <div className="row-2">
                  <div>
                    <label className="field-label">Scale</label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.2"
                      className="input tabular"
                      value={selectedOverlay.scale}
                      onChange={(e) => onUpdateOverlay({ ...selectedOverlay, scale: Math.max(0.2, Number(e.target.value)) })}
                    />
                  </div>
                  <div>
                    <label className="field-label">Rotasi (deg)</label>
                    <input
                      type="number"
                      className="input tabular"
                      value={selectedOverlay.rotation}
                      onChange={(e) => onUpdateOverlay({ ...selectedOverlay, rotation: Number(e.target.value) })}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">Judul Overlay</label>
                  <input
                    className="input"
                    value={selectedOverlay.title ?? ""}
                    onChange={(e) => onUpdateOverlay({ ...selectedOverlay, title: e.target.value || undefined })}
                  />
                </div>
                <div>
                  <label className="field-label">Keyframe Easing Curve</label>
                  <BezierEditor value={activeBezier} onChange={updateBezier} />
                </div>
              </div>
            ) : null}

            {!selectedScene && !selectedOverlay ? (
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {t(
                  "Pilih Scene atau Overlay di Timeline untuk mengedit properti dan keyframe.",
                  "Select a Scene or Overlay on the Timeline to edit properties and keyframes.",
                )}
              </div>
            ) : null}
          </>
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
                placeholder="z8tj1j..."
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

      {mobileMode === "inspector" ? (
        <div className="inspector-footer">
          <button type="button" className="btn btn-primary" onClick={onSaveSpec} disabled={saving}>
            <Save size={14} aria-hidden="true" />{" "}
            {saving ? t("Menyimpan...", "Saving...") : t("Simpan Perubahan", "Save Changes")}
          </button>
        </div>
      ) : (
        <div className="inspector-footer">
        {job.renderState.status === "waiting_for_runner" ? (
          <div className="hold-banner" role="status" aria-atomic="true">
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700 }}>
              <AlertTriangle size={14} aria-hidden="true" /> HOLD: Menunggu Runner
            </div>
            <div>
              {job.renderState.holdReason ||
                "Workload berat ditahan sementara Local Mac offline."}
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
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setConfirmGpuOverride(false)}
                  >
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
      )}
    </aside>
  );
};
