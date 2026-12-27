import React from "react";
import { CheckCircle2, Clapperboard, Film, Sliders } from "lucide-react";
import type { OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../../src/types";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type { JobDetail, JobSummary, StudioCapabilities } from "../types";
import { InspectorPanel } from "./InspectorPanel";
import { InteractiveStage } from "./InteractiveStage";
import { MediaDrawer } from "./MediaDrawer";
import { MobileTimelinePanel } from "./MobileTimelinePanel";
import { TimelineDock } from "./TimelineDock";

export interface AppEditorWorkspaceProps {
  lang: StudioUiLang;
  isMobile: boolean;
  mobileTab: "timeline" | "inspector" | "media" | "render";
  onSetMobileTab: (tab: "timeline" | "inspector" | "media" | "render") => void;
  jobs: JobSummary[];
  activeJobId: string;
  activeClientSlug: string;
  job: JobDetail | null;
  capabilities: StudioCapabilities;
  currentFrame: number;
  selectedSceneId: string | null;
  selectedOverlayId: string | null;
  selectedScene: SceneSpec | null;
  selectedOverlay: OverlayLayer | null;
  saving: boolean;
  onSelectJob: (id: string) => void;
  onSetCurrentFrame: (frame: number) => void;
  onSelectScene: (id: string | null) => void;
  onSelectOverlay: (id: string | null) => void;
  onUpdateSpec: (next: VideoSpec) => void;
  onUpdateScenes: (next: SceneSpec[]) => void;
  onAddOverlay: (kind: "lower-third" | "badge" | "pip-image" | "callout") => void;
  onAddQuickScene: () => void;
  onSaveSpec: () => void;
  onRender: (target?: RenderTarget) => void;
  onOverrideGpu: () => void;
  onApprove: () => void;
}

export const AppEditorWorkspace: React.FC<AppEditorWorkspaceProps> = ({
  lang,
  isMobile,
  mobileTab,
  onSetMobileTab,
  jobs,
  activeJobId,
  activeClientSlug,
  job,
  capabilities,
  currentFrame,
  selectedSceneId,
  selectedOverlayId,
  selectedScene,
  selectedOverlay,
  saving,
  onSelectJob,
  onSetCurrentFrame,
  onSelectScene,
  onSelectOverlay,
  onUpdateSpec,
  onUpdateScenes,
  onAddOverlay,
  onAddQuickScene,
  onSaveSpec,
  onRender,
  onOverrideGpu,
  onApprove,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const renderInspector = (mobileMode?: "inspector" | "qc-render") => {
    if (!job) return null;
    return (
      <InspectorPanel
        lang={lang}
        job={job}
        capabilities={capabilities}
        selectedScene={selectedScene}
        selectedOverlay={selectedOverlay}
        onUpdateSpec={onUpdateSpec}
        onUpdateScene={(updated) => {
          onUpdateScenes(job.scenes.map((s) => (s.id === updated.id ? updated : s)));
        }}
        onDeleteScene={(id) => {
          onUpdateScenes(job.scenes.filter((s) => s.id !== id));
          onSelectScene(null);
        }}
        onUpdateOverlay={(updated) => {
          onUpdateSpec({
            ...job.spec,
            overlays: job.spec.overlays.map((o) => (o.id === updated.id ? updated : o)),
          });
        }}
        onDeleteOverlay={(id) => {
          onUpdateSpec({ ...job.spec, overlays: job.spec.overlays.filter((o) => o.id !== id) });
          onSelectOverlay(null);
        }}
        onSaveSpec={onSaveSpec}
        onRender={onRender}
        onOverrideGpu={onOverrideGpu}
        onApprove={onApprove}
        saving={saving}
        mobileMode={mobileMode}
      />
    );
  };

  const renderStage = (emptyMessage: string) =>
    job ? (
      <InteractiveStage
        job={job}
        currentFrame={currentFrame}
        onFrameChange={onSetCurrentFrame}
        selectedOverlay={selectedOverlay}
        onMoveOverlay={(id, x, y) => {
          const next = job.spec.overlays.map((o) => (o.id === id ? { ...o, x, y } : o));
          onUpdateSpec({ ...job.spec, overlays: next });
        }}
      />
    ) : (
      <main className="stage-wrap">
        <span className="muted-empty">{emptyMessage}</span>
      </main>
    );

  if (isMobile) {
    return (
      <div className="mobile-editor-shell">
        <div className="mobile-stage-pane">
          {renderStage(
            t(
              "Belum ada job aktif. Buka tab Media untuk memilih job atau Library untuk Auto-Draft.",
              "No active job yet. Open Media tab to pick a job or Library to Auto-Draft.",
            ),
          )}
        </div>

        <div className="mobile-work-pane">
          {mobileTab === "timeline" ? (
            job ? (
              <MobileTimelinePanel
                lang={lang}
                scenes={job.scenes}
                overlays={job.spec.overlays}
                outroDurationSec={job.spec.outro.durationSec}
                fps={job.spec.fps || 30}
                currentFrame={currentFrame}
                selectedSceneId={selectedSceneId}
                selectedOverlayId={selectedOverlayId}
                onSelectScene={(id) => {
                  onSelectScene(id);
                  onSelectOverlay(null);
                }}
                onSelectOverlay={(id) => {
                  onSelectOverlay(id);
                  onSelectScene(null);
                }}
                onSeekFrame={onSetCurrentFrame}
                onReorderScenes={(from, to) => {
                  const copy = [...job.scenes];
                  const [moved] = copy.splice(from, 1);
                  copy.splice(to, 0, moved);
                  onUpdateScenes(copy);
                }}
                onResizeScene={(id, durationSec) => {
                  onUpdateScenes(job.scenes.map((s) => (s.id === id ? { ...s, durationSec } : s)));
                }}
                onAddQuickScene={onAddQuickScene}
                onEditInInspector={() => onSetMobileTab("inspector")}
              />
            ) : (
              <div className="empty-state">
                {t("Pilih job terlebih dahulu di tab Media.", "Select a job in Media tab first.")}
              </div>
            )
          ) : mobileTab === "inspector" ? (
            renderInspector("inspector") ?? (
              <div className="empty-state">{t("Belum ada job dipilih.", "No job selected.")}</div>
            )
          ) : mobileTab === "media" ? (
            <MediaDrawer
              jobs={jobs}
              activeJobId={activeJobId}
              activeClientSlug={activeClientSlug}
              onSelectJob={(id) => {
                onSelectJob(id);
                onSetCurrentFrame(0);
                onSetMobileTab("timeline");
              }}
              onAddScene={(sc) => {
                if (!job) return;
                onUpdateScenes([...job.scenes, sc]);
                onSelectScene(sc.id);
                onSelectOverlay(null);
                onSetMobileTab("timeline");
              }}
              onAddOverlay={onAddOverlay}
            />
          ) : (
            renderInspector("qc-render") ?? (
              <div className="empty-state">
                {t("Belum ada job untuk dirender.", "No job to render.")}
              </div>
            )
          )}
        </div>

        <nav className="mobile-editor-tabbar" aria-label={t("Panel editor mobile", "Mobile editor panels")}>
          <button
            type="button"
            className={`mobile-tab-btn ${mobileTab === "timeline" ? "active" : ""}`}
            onClick={() => onSetMobileTab("timeline")}
          >
            <Clapperboard size={16} aria-hidden="true" />
            <span>Timeline</span>
          </button>
          <button
            type="button"
            className={`mobile-tab-btn ${mobileTab === "inspector" ? "active" : ""}`}
            onClick={() => onSetMobileTab("inspector")}
          >
            <Sliders size={16} aria-hidden="true" />
            <span>Inspector</span>
          </button>
          <button
            type="button"
            className={`mobile-tab-btn ${mobileTab === "media" ? "active" : ""}`}
            onClick={() => onSetMobileTab("media")}
          >
            <Film size={16} aria-hidden="true" />
            <span>Media</span>
          </button>
          <button
            type="button"
            className={`mobile-tab-btn ${mobileTab === "render" ? "active" : ""}`}
            onClick={() => onSetMobileTab("render")}
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>{t("Render & QC", "Render & QC")}</span>
          </button>
        </nav>
      </div>
    );
  }

  return (
    <>
      <div className="workspace-grid">
        <MediaDrawer
          jobs={jobs}
          activeJobId={activeJobId}
          activeClientSlug={activeClientSlug}
          onSelectJob={(id) => {
            onSelectJob(id);
            onSetCurrentFrame(0);
          }}
          onAddScene={(sc) => {
            if (!job) return;
            onUpdateScenes([...job.scenes, sc]);
            onSelectScene(sc.id);
            onSelectOverlay(null);
          }}
          onAddOverlay={onAddOverlay}
        />

        {renderStage(
          t(
            "Belum ada job aktif. Buka Media Library untuk Auto-Draft atau pilih job.",
            "No active job yet. Open Media Library for Auto-Draft or select a job.",
          ),
        )}

        {renderInspector() ?? <aside className="panel panel-right" />}
      </div>

      {job ? (
        <TimelineDock
          scenes={job.scenes}
          overlays={job.spec.overlays}
          chunks={job.chunks}
          outroDurationSec={job.spec.outro.durationSec}
          hasBgm={Boolean(job.spec.audio?.bgm)}
          sfxCount={job.spec.audio?.sfx?.length ?? 0}
          fps={job.spec.fps || 30}
          currentFrame={currentFrame}
          selectedSceneId={selectedSceneId}
          selectedOverlayId={selectedOverlayId}
          onSelectScene={(id) => {
            onSelectScene(id);
            onSelectOverlay(null);
          }}
          onSelectOverlay={(id) => {
            onSelectOverlay(id);
            onSelectScene(null);
          }}
          onSeekFrame={onSetCurrentFrame}
          onReorderScenes={(from, to) => {
            const copy = [...job.scenes];
            const [moved] = copy.splice(from, 1);
            copy.splice(to, 0, moved);
            onUpdateScenes(copy);
          }}
          onResizeScene={(id, durationSec) => {
            onUpdateScenes(job.scenes.map((s) => (s.id === id ? { ...s, durationSec } : s)));
          }}
          onMoveOverlayTime={(id, startSec, durationSec) => {
            onUpdateSpec({
              ...job.spec,
              overlays: job.spec.overlays.map((o) =>
                o.id === id ? { ...o, startSec, durationSec } : o,
              ),
            });
          }}
        />
      ) : (
        <section className="timeline-dock" />
      )}
    </>
  );
};
