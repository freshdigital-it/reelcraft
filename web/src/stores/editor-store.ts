import { create } from "zustand";
import type { SceneSpec, VideoSpec } from "../../../src/types";
import type { JobDetail } from "../types";

const MAX_HISTORY = 40;

export interface ToastNotice {
  id: number;
  message: string;
  tone: "info" | "success" | "warn" | "danger";
}

interface EditorState {
  activeJobId: string | null;
  draftJob: JobDetail | null;
  pastSpecs: VideoSpec[];
  futureSpecs: VideoSpec[];
  isDirty: boolean;
  currentFrame: number;
  selectedSceneId: string | null;
  selectedOverlayId: string | null;
  notices: ToastNotice[];

  loadJobDraft: (job: JobDetail) => void;
  clearDraft: () => void;
  applySpecEdit: (nextSpec: VideoSpec, opts?: { recordHistory?: boolean }) => void;
  applyScenesEdit: (nextScenes: SceneSpec[]) => void;
  markSaved: () => void;
  undo: () => void;
  redo: () => void;
  setCurrentFrame: (frame: number) => void;
  selectScene: (id: string | null) => void;
  selectOverlay: (id: string | null) => void;
  pushNotice: (message: string, tone?: ToastNotice["tone"]) => void;
  dismissNotice: (id: number) => void;
}

let noticeSeq = 1;

export const useEditorStore = create<EditorState>((set, get) => ({
  activeJobId: null,
  draftJob: null,
  pastSpecs: [],
  futureSpecs: [],
  isDirty: false,
  currentFrame: 0,
  selectedSceneId: null,
  selectedOverlayId: null,
  notices: [],

  loadJobDraft: (job) => {
    const prev = get();
    const isSameJob = prev.activeJobId === job.jobId;
    if (isSameJob && prev.isDirty && prev.draftJob) {
      // Preserve unsaved local edits while refreshing render status/qc/urls
      set({
        draftJob: {
          ...job,
          spec: prev.draftJob.spec,
          scenes: prev.draftJob.scenes,
        },
      });
      return;
    }
    const nextSceneId =
      isSameJob && prev.selectedSceneId && job.scenes.some((s) => s.id === prev.selectedSceneId)
        ? prev.selectedSceneId
        : (job.scenes[0]?.id ?? null);
    set({
      activeJobId: job.jobId,
      draftJob: job,
      pastSpecs: isSameJob ? prev.pastSpecs : [],
      futureSpecs: isSameJob ? prev.futureSpecs : [],
      isDirty: false,
      currentFrame: isSameJob ? prev.currentFrame : 0,
      selectedSceneId: nextSceneId,
      selectedOverlayId: isSameJob ? prev.selectedOverlayId : null,
    });
  },

  clearDraft: () =>
    set({
      activeJobId: null,
      draftJob: null,
      pastSpecs: [],
      futureSpecs: [],
      isDirty: false,
      currentFrame: 0,
      selectedSceneId: null,
      selectedOverlayId: null,
    }),

  applySpecEdit: (nextSpec, opts = {}) => {
    const prev = get().draftJob;
    if (!prev) return;
    const recordHistory = opts.recordHistory !== false;
    const nextPast = recordHistory ? [...get().pastSpecs.slice(-(MAX_HISTORY - 1)), prev.spec] : get().pastSpecs;
    set({
      draftJob: {
        ...prev,
        spec: nextSpec,
        scenes: nextSpec.scenes ?? prev.scenes,
      },
      pastSpecs: nextPast,
      futureSpecs: recordHistory ? [] : get().futureSpecs,
      isDirty: true,
    });
  },

  applyScenesEdit: (nextScenes) => {
    const prev = get().draftJob;
    if (!prev) return;
    const nextSpec: VideoSpec = {
      ...prev.spec,
      template: "SceneComposer",
      scenes: nextScenes,
    };
    get().applySpecEdit(nextSpec);
  },

  markSaved: () => set({ isDirty: false }),

  undo: () => {
    const { pastSpecs, futureSpecs, draftJob } = get();
    if (!draftJob || pastSpecs.length === 0) return;
    const previous = pastSpecs[pastSpecs.length - 1];
    set({
      pastSpecs: pastSpecs.slice(0, -1),
      futureSpecs: [draftJob.spec, ...futureSpecs.slice(0, MAX_HISTORY - 1)],
      draftJob: {
        ...draftJob,
        spec: previous,
        scenes: previous.scenes ?? draftJob.scenes,
      },
      isDirty: true,
    });
  },

  redo: () => {
    const { pastSpecs, futureSpecs, draftJob } = get();
    if (!draftJob || futureSpecs.length === 0) return;
    const next = futureSpecs[0];
    set({
      pastSpecs: [...pastSpecs.slice(-(MAX_HISTORY - 1)), draftJob.spec],
      futureSpecs: futureSpecs.slice(1),
      draftJob: {
        ...draftJob,
        spec: next,
        scenes: next.scenes ?? draftJob.scenes,
      },
      isDirty: true,
    });
  },

  setCurrentFrame: (frame) => set({ currentFrame: Math.max(0, Math.floor(frame)) }),
  selectScene: (id) => set({ selectedSceneId: id, selectedOverlayId: id ? null : get().selectedOverlayId }),
  selectOverlay: (id) => set({ selectedOverlayId: id, selectedSceneId: id ? null : get().selectedSceneId }),

  pushNotice: (message, tone = "info") => {
    const id = noticeSeq++;
    const wordCount = message.trim().split(/\s+/).filter(Boolean).length;
    const durationMs = Math.max(4000, wordCount * 400 + 2000);
    set((s) => ({ notices: [...s.notices.slice(-2), { id, message, tone }] }));
    if (typeof window !== "undefined") {
      window.setTimeout(() => {
        get().dismissNotice(id);
      }, durationMs);
    }
  },

  dismissNotice: (id) => set((s) => ({ notices: s.notices.filter((n) => n.id !== id) })),
}));
