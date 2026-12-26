import { useCallback, useEffect, useState } from "react";
import type { OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../../../src/types";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import {
  useApproveJobMutation,
  useOverrideGpuMutation,
  useSaveSpecMutation,
  useTriggerRenderMutation,
} from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { JobDetail } from "../../types";

interface UseEditorActionsParams {
  lang: StudioUiLang;
  jobId: string;
  returnUrl?: string | null;
  activeJob: JobDetail | null;
  currentFrame: number;
  selectedSceneId: string | null;
  selectedOverlayId: string | null;
}

export function useEditorActions({
  lang,
  jobId,
  returnUrl,
  activeJob,
  currentFrame,
  selectedSceneId,
  selectedOverlayId,
}: UseEditorActionsParams) {
  const t = useCallback(
    (idText: string, enText: string) => pickStudioText(lang, idText, enText),
    [lang],
  );
  const [approvedReturnReady, setApprovedReturnReady] = useState(false);

  const saveSpecMutation = useSaveSpecMutation(jobId);
  const renderMutation = useTriggerRenderMutation(jobId);
  const overrideGpuMutation = useOverrideGpuMutation(jobId);
  const approveMutation = useApproveJobMutation(jobId);

  const applySpecEdit = useEditorStore((s) => s.applySpecEdit);
  const applyScenesEdit = useEditorStore((s) => s.applyScenesEdit);
  const markSaved = useEditorStore((s) => s.markSaved);
  const selectScene = useEditorStore((s) => s.selectScene);
  const selectOverlay = useEditorStore((s) => s.selectOverlay);
  const pushNotice = useEditorStore((s) => s.pushNotice);

  useEffect(() => {
    setApprovedReturnReady(false);
  }, [jobId]);

  const handleSaveSpec = useCallback(async () => {
    const active = useEditorStore.getState().draftJob;
    if (!active) return;
    try {
      const res = await saveSpecMutation.mutateAsync(active.spec);
      if (res.ok) {
        markSaved();
        pushNotice(t("Spec tersimpan.", "Spec saved."), "success");
      } else {
        pushNotice(
          res.errors?.join("; ") || t("Gagal menyimpan spec.", "Failed to save spec."),
          "danger",
        );
      }
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menyimpan spec.", "Failed to save spec."),
        "danger",
      );
    }
  }, [saveSpecMutation, markSaved, pushNotice, t]);

  const handleRender = useCallback(
    async (target?: RenderTarget) => {
      const active = useEditorStore.getState().draftJob;
      if (!active) return;
      const chosen = target ?? active.spec.renderTarget ?? "auto";
      try {
        await renderMutation.mutateAsync(chosen);
        pushNotice(t(`Render dijadwalkan (${chosen}).`, `Render queued (${chosen}).`), "info");
      } catch (err) {
        pushNotice(
          err instanceof Error
            ? err.message
            : t("Gagal menjadwalkan render.", "Failed to queue render."),
          "danger",
        );
      }
    },
    [renderMutation, pushNotice, t],
  );

  const handleOverrideGpu = useCallback(async () => {
    try {
      await overrideGpuMutation.mutateAsync();
      pushNotice(
        t("Override ke RunPod Cloud GPU diajukan.", "RunPod Cloud GPU override requested."),
        "warn",
      );
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal override GPU.", "Failed to override GPU."),
        "danger",
      );
    }
  }, [overrideGpuMutation, pushNotice, t]);

  const handleApprove = useCallback(async () => {
    try {
      const res = await approveMutation.mutateAsync("Approved via ReelCraft Studio");
      if (res.ok) {
        if (returnUrl) setApprovedReturnReady(true);
        pushNotice(
          res.data.reporting?.ok
            ? t(
                "Video disetujui dan dikirim ke Reporting.",
                "Video approved and pushed to Reporting.",
              )
            : t("Video disetujui.", "Video approved."),
          "success",
        );
      } else {
        pushNotice(
          res.data.error || t("Gagal menyetujui video.", "Failed to approve video."),
          "danger",
        );
      }
    } catch (err) {
      pushNotice(
        err instanceof Error ? err.message : t("Gagal menyetujui video.", "Failed to approve video."),
        "danger",
      );
    }
  }, [approveMutation, returnUrl, pushNotice, t]);

  const handleUpdateSpec = useCallback((next: VideoSpec) => applySpecEdit(next), [applySpecEdit]);

  const handleUpdateScene = useCallback(
    (updated: SceneSpec) => {
      if (!activeJob) return;
      applyScenesEdit(activeJob.scenes.map((sc) => (sc.id === updated.id ? updated : sc)));
    },
    [activeJob, applyScenesEdit],
  );

  const handleDeleteScene = useCallback(
    (id: string) => {
      if (!activeJob) return;
      const next = activeJob.scenes.filter((sc) => sc.id !== id);
      applyScenesEdit(next);
      if (selectedSceneId === id) selectScene(next[0]?.id ?? null);
    },
    [activeJob, applyScenesEdit, selectedSceneId, selectScene],
  );

  const handleAddScene = useCallback(
    (scene: SceneSpec) => {
      if (!activeJob) return;
      applyScenesEdit([...activeJob.scenes, scene]);
      selectScene(scene.id);
    },
    [activeJob, applyScenesEdit, selectScene],
  );

  const handleAdd3dScene = useCallback(() => {
    handleAddScene({
      id: `s3d-${Date.now().toString(36)}`,
      type: "blender-3d",
      durationSec: 3,
      clipStartSec: 0,
      secondaryClipStartSec: 0,
      transition: "fade",
      panDirection: "in",
      headline: "3D Shot",
      blender: {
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
      },
    });
  }, [handleAddScene]);

  const handleReorderScenes = useCallback(
    (fromIdx: number, toIdx: number) => {
      if (!activeJob || toIdx < 0 || toIdx >= activeJob.scenes.length) return;
      const copy = [...activeJob.scenes];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      applyScenesEdit(copy);
    },
    [activeJob, applyScenesEdit],
  );

  const handleResizeScene = useCallback(
    (id: string, durationSec: number) => {
      if (!activeJob) return;
      applyScenesEdit(activeJob.scenes.map((sc) => (sc.id === id ? { ...sc, durationSec } : sc)));
    },
    [activeJob, applyScenesEdit],
  );

  const handleAddOverlay = useCallback(
    (kind: "lower-third" | "badge" | "pip-image" | "callout") => {
      if (!activeJob) return;
      const ov: OverlayLayer = {
        id: `ov-${Date.now().toString(36)}`,
        kind,
        startSec: Math.max(0, Number((currentFrame / (activeJob.spec.fps || 30)).toFixed(2))),
        durationSec: 2.5,
        title: kind,
        x: 0,
        y: 0,
        scale: 1,
        rotation: 0,
      };
      applySpecEdit({
        ...activeJob.spec,
        overlays: [...(activeJob.spec.overlays ?? []), ov],
      });
      selectOverlay(ov.id);
    },
    [activeJob, currentFrame, applySpecEdit, selectOverlay],
  );

  const handleUpdateOverlay = useCallback(
    (updated: OverlayLayer) => {
      if (!activeJob) return;
      applySpecEdit({
        ...activeJob.spec,
        overlays: (activeJob.spec.overlays ?? []).map((ov) =>
          ov.id === updated.id ? updated : ov,
        ),
      });
    },
    [activeJob, applySpecEdit],
  );

  const handleDeleteOverlay = useCallback(
    (id: string) => {
      if (!activeJob) return;
      applySpecEdit({
        ...activeJob.spec,
        overlays: (activeJob.spec.overlays ?? []).filter((ov) => ov.id !== id),
      });
      if (selectedOverlayId === id) selectOverlay(null);
    },
    [activeJob, applySpecEdit, selectedOverlayId, selectOverlay],
  );

  const handleMoveOverlay = useCallback(
    (id: string, x: number, y: number) => {
      if (!activeJob) return;
      applySpecEdit(
        {
          ...activeJob.spec,
          overlays: (activeJob.spec.overlays ?? []).map((ov) =>
            ov.id === id ? { ...ov, x, y } : ov,
          ),
        },
        { recordHistory: false },
      );
    },
    [activeJob, applySpecEdit],
  );

  const handleMoveOverlayTime = useCallback(
    (id: string, startSec: number, durationSec: number) => {
      if (!activeJob) return;
      applySpecEdit({
        ...activeJob.spec,
        overlays: (activeJob.spec.overlays ?? []).map((ov) =>
          ov.id === id ? { ...ov, startSec, durationSec } : ov,
        ),
      });
    },
    [activeJob, applySpecEdit],
  );

  return {
    approvedReturnReady,
    isSaving: saveSpecMutation.isPending,
    isApproving: approveMutation.isPending,
    handleSaveSpec,
    handleRender,
    handleOverrideGpu,
    handleApprove,
    handleUpdateSpec,
    handleUpdateScene,
    handleDeleteScene,
    handleAddScene,
    handleAdd3dScene,
    handleReorderScenes,
    handleResizeScene,
    handleAddOverlay,
    handleUpdateOverlay,
    handleDeleteOverlay,
    handleMoveOverlay,
    handleMoveOverlayTime,
  };
}

export function useEditorGuards(params: {
  isDirty: boolean;
  onSave: () => Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { isDirty, onSave, onUndo, onRedo } = params;

  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod) return;
      const key = e.key.toLowerCase();

      if (key === "s") {
        e.preventDefault();
        void onSave();
        return;
      }

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) {
        return;
      }

      if (key === "z" && e.shiftKey) {
        e.preventDefault();
        onRedo();
      } else if (key === "z") {
        e.preventDefault();
        onUndo();
      } else if (key === "y") {
        e.preventDefault();
        onRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onSave, onUndo, onRedo]);
}
