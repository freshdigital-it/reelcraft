import React, { useCallback, useEffect } from "react";
import { useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { AlertTriangle } from "lucide-react";
import type { RenderTarget } from "../../../../src/types";
import { InspectorPanel } from "../../components/InspectorPanel";
import { InteractiveStage } from "../../components/InteractiveStage";
import { MediaDrawer } from "../../components/MediaDrawer";
import { TimelineDock } from "../../components/TimelineDock";
import { Button, ErrorState, Skeleton } from "../../design-system/primitives";
import {
  pickStudioText,
  type StudioHostContext,
  type StudioUiLang,
} from "../../host-context";
import { useIsMobileViewport } from "../../lib/viewport";
import {
  useJobDetailQuery,
  useJobGatesQuery,
  useJobsQuery,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { StudioCapabilities } from "../../types";
import { MobileCompanionView } from "../mobile/MobileCompanionView";
import { Blender3dStage } from "./Blender3dStage";
import {
  buildStepperItems,
  EditorStepperBar,
  parseStageParam,
  UnsavedChangesModal,
  type EditorStageKey,
} from "./EditorStepperBar";
import { QcExportStage } from "./QcExportStage";
import { useEditorActions, useEditorGuards } from "./useEditorActions";
import { VoGateStage } from "./VoGateStage";

export interface ProjectEditorPageProps {
  lang: StudioUiLang;
  hostCtx: StudioHostContext;
  capabilities: StudioCapabilities;
}

export const ProjectEditorPage: React.FC<ProjectEditorPageProps> = ({
  lang,
  hostCtx,
  capabilities,
}) => {
  const { clientSlug = "", jobId = "" } = useParams<{
    clientSlug: string;
    jobId: string;
  }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobile = useIsMobileViewport();
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const stage = parseStageParam(searchParams.get("stage"));

  const jobQuery = useJobDetailQuery(jobId);
  const jobsQuery = useJobsQuery(clientSlug);
  const gatesQuery = useJobGatesQuery(jobId);

  const draftJob = useEditorStore((s) => s.draftJob);
  const isDirty = useEditorStore((s) => s.isDirty);
  const pastCount = useEditorStore((s) => s.pastSpecs.length);
  const futureCount = useEditorStore((s) => s.futureSpecs.length);
  const currentFrame = useEditorStore((s) => s.currentFrame);
  const selectedSceneId = useEditorStore((s) => s.selectedSceneId);
  const selectedOverlayId = useEditorStore((s) => s.selectedOverlayId);

  const loadJobDraft = useEditorStore((s) => s.loadJobDraft);
  const undo = useEditorStore((s) => s.undo);
  const redo = useEditorStore((s) => s.redo);
  const setCurrentFrame = useEditorStore((s) => s.setCurrentFrame);
  const selectScene = useEditorStore((s) => s.selectScene);
  const selectOverlay = useEditorStore((s) => s.selectOverlay);

  const activeJob = draftJob && draftJob.jobId === jobId ? draftJob : (jobQuery.data ?? null);

  const actions = useEditorActions({
    lang,
    jobId,
    returnUrl: hostCtx.returnUrl,
    activeJob,
    currentFrame,
    selectedSceneId,
    selectedOverlayId,
  });

  // Sync fetched job into Zustand draft store
  useEffect(() => {
    if (jobQuery.data) {
      loadJobDraft(jobQuery.data);
    }
  }, [jobQuery.data, loadJobDraft]);

  // Dirty-state guard for in-app navigation
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDirty && currentLocation.pathname !== nextLocation.pathname,
  );

  // Dirty-state guards & keyboard shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z/Y, Cmd/Ctrl+S)
  useEditorGuards({ isDirty, onSave: actions.handleSaveSpec, onUndo: undo, onRedo: redo });

  const setStage = useCallback(
    (nextStage: EditorStageKey) => {
      const next = new URLSearchParams(searchParams);
      next.set("stage", nextStage);
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  if (jobQuery.isLoading && !activeJob) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 p-6">
        <Skeleton className="h-11 w-full" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <Skeleton className="h-72 lg:col-span-2" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }

  if (jobQuery.isError || !activeJob) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorState
          message={
            jobQuery.error instanceof Error
              ? jobQuery.error.message
              : t(`Project ${jobId} tidak ditemukan.`, `Project ${jobId} not found.`)
          }
          onRetry={() => void jobQuery.refetch()}
        />
      </div>
    );
  }

  const gates = gatesQuery.data ?? { vo: null, contact_sheet: null, final_qc: null };
  const voApproved = gates.vo?.status === "approved";
  const selectedScene = activeJob.scenes.find((s) => s.id === selectedSceneId) ?? null;
  const selectedOverlay =
    (activeJob.spec.overlays ?? []).find((o) => o.id === selectedOverlayId) ?? null;
  const isRendering =
    activeJob.renderState.status === "rendering" || activeJob.renderState.status === "queued";
  const renderTarget: RenderTarget = activeJob.spec.renderTarget ?? "auto";

  const stepperItems = buildStepperItems(lang, gates, activeJob.approved);

  const dirtyModal = (
    <UnsavedChangesModal
      lang={lang}
      open={blocker.state === "blocked"}
      isMobile={isMobile}
      onStay={() => blocker.reset?.()}
      onLeave={() => blocker.proceed?.()}
    />
  );

  if (isMobile) {
    return (
      <>
        <MobileCompanionView
          lang={lang}
          job={activeJob}
          gates={gates}
          capabilities={capabilities}
          saving={actions.isSaving}
          isDirty={isDirty}
          onUpdateSpec={actions.handleUpdateSpec}
          onUpdateScene={actions.handleUpdateScene}
          onReorderScenes={actions.handleReorderScenes}
          onSaveSpec={() => void actions.handleSaveSpec()}
          onRender={(target) => void actions.handleRender(target)}
          onApprove={() => void actions.handleApprove()}
        />
        {dirtyModal}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-bg">
      <EditorStepperBar
        lang={lang}
        jobId={activeJob.jobId}
        isDirty={isDirty}
        stage={stage}
        stepperItems={stepperItems}
        pastCount={pastCount}
        futureCount={futureCount}
        isSaving={actions.isSaving}
        isRendering={isRendering}
        canApprove={Boolean(activeJob.qcReport?.passed) && capabilities.canApproveMedia}
        approved={activeJob.approved}
        onBack={() => navigate(`/w/${encodeURIComponent(clientSlug)}/projects`)}
        onSelectStage={setStage}
        onUndo={undo}
        onRedo={redo}
        onSave={() => void actions.handleSaveSpec()}
        onRender={() => void actions.handleRender(renderTarget)}
        onApprove={() => void actions.handleApprove()}
      />

      {stage !== "vo" && !voApproved ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn-border bg-warn-bg px-4 py-1.5 text-xs font-medium text-warn"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              {t(
                "Gate 1 (VO) belum disetujui. Perubahan durasi 3D atau timeline mungkin perlu disesuaikan kembali.",
                "Gate 1 (VO) is not approved yet. 3D or timeline durations may need readjustment later.",
              )}
            </span>
          </div>
          <Button size="sm" onClick={() => setStage("vo")}>
            {t("Buka Stage 1 (VO)", "Open Stage 1 (VO)")}
          </Button>
        </div>
      ) : null}

      {stage === "vo" ? (
        <div className="flex-1 overflow-y-auto">
          <VoGateStage
            lang={lang}
            clientSlug={clientSlug}
            job={activeJob}
            gate={gates.vo}
            capabilities={capabilities}
            onUpdateSpec={actions.handleUpdateSpec}
            onUpdateScene={actions.handleUpdateScene}
          />
        </div>
      ) : null}

      {stage === "3d" ? (
        <div className="flex-1 overflow-y-auto">
          <Blender3dStage
            lang={lang}
            clientSlug={clientSlug}
            job={activeJob}
            gate={gates.contact_sheet}
            capabilities={capabilities}
            selectedSceneId={selectedSceneId}
            onSelectScene={(id) => selectScene(id)}
            onUpdateScene={actions.handleUpdateScene}
            onAdd3dScene={actions.handleAdd3dScene}
            onJumpToRender={() => setStage("qc")}
          />
        </div>
      ) : null}

      {stage === "timeline" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="workspace-grid min-h-0 flex-1">
            <MediaDrawer
              jobs={jobsQuery.data ?? []}
              activeJobId={activeJob.jobId}
              activeClientSlug={clientSlug}
              onSelectJob={(nextId) =>
                navigate(
                  `/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(nextId)}?stage=timeline`,
                )
              }
              onAddScene={actions.handleAddScene}
              onAddOverlay={actions.handleAddOverlay}
            />
            <InteractiveStage
              job={activeJob}
              currentFrame={currentFrame}
              onFrameChange={setCurrentFrame}
              selectedOverlay={selectedOverlay}
              onMoveOverlay={actions.handleMoveOverlay}
            />
            <InspectorPanel
              lang={lang}
              job={activeJob}
              capabilities={capabilities}
              selectedScene={selectedScene}
              selectedOverlay={selectedOverlay}
              onUpdateSpec={actions.handleUpdateSpec}
              onUpdateScene={actions.handleUpdateScene}
              onDeleteScene={actions.handleDeleteScene}
              onUpdateOverlay={actions.handleUpdateOverlay}
              onDeleteOverlay={actions.handleDeleteOverlay}
              onSaveSpec={() => void actions.handleSaveSpec()}
              onRender={(target) => void actions.handleRender(target)}
              onOverrideGpu={() => void actions.handleOverrideGpu()}
              onApprove={() => void actions.handleApprove()}
              saving={actions.isSaving}
            />
          </div>
          <TimelineDock
            scenes={activeJob.scenes}
            overlays={activeJob.spec.overlays ?? []}
            chunks={activeJob.chunks}
            outroDurationSec={activeJob.spec.outro.durationSec}
            hasBgm={Boolean(activeJob.spec.audio?.bgm?.src)}
            sfxCount={activeJob.spec.audio?.sfx?.length ?? 0}
            fps={activeJob.spec.fps || 30}
            currentFrame={currentFrame}
            selectedSceneId={selectedSceneId}
            selectedOverlayId={selectedOverlayId}
            onSelectScene={selectScene}
            onSelectOverlay={selectOverlay}
            onSeekFrame={setCurrentFrame}
            onReorderScenes={actions.handleReorderScenes}
            onResizeScene={actions.handleResizeScene}
            onMoveOverlayTime={actions.handleMoveOverlayTime}
          />
        </div>
      ) : null}

      {stage === "qc" ? (
        <div className="flex-1 overflow-y-auto">
          <QcExportStage
            lang={lang}
            hostCtx={hostCtx}
            job={activeJob}
            capabilities={capabilities}
            renderTarget={renderTarget}
            isRendering={isRendering}
            isApproving={actions.isApproving}
            approvedReturnReady={actions.approvedReturnReady}
            onUpdateSpec={actions.handleUpdateSpec}
            onRender={(target) => void actions.handleRender(target)}
            onOverrideGpu={() => void actions.handleOverrideGpu()}
            onApprove={() => void actions.handleApprove()}
          />
        </div>
      ) : null}

      {dirtyModal}
    </div>
  );
};
