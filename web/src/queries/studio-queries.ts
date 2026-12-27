import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BlenderPresetInput,
  GateDecisionInput,
  GateKey,
  JobGateRecord,
  PronunciationEntryInput,
  RenderTarget,
  VideoSpec,
} from "../../../src/types";
import { mediaUrl, studioFetch } from "../api-base";
import type { JobDetail, JobSummary, StudioSessionMe } from "../types";

export function rewriteDetailMediaUrls(detail: JobDetail): JobDetail {
  const sceneMediaMap: Record<string, { primary?: string; secondary?: string }> = {};
  for (const [k, v] of Object.entries(detail.sceneMediaMap ?? {})) {
    sceneMediaMap[k] = {
      primary: mediaUrl(v.primary),
      secondary: mediaUrl(v.secondary),
    };
  }
  const overlayMediaMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(detail.overlayMediaMap ?? {})) {
    const mapped = mediaUrl(v);
    if (mapped) overlayMediaMap[k] = mapped;
  }
  return {
    ...detail,
    sceneMediaMap,
    overlayMediaMap,
    logoSrc: mediaUrl(detail.logoSrc) ?? detail.logoSrc,
    outroBgSrc: mediaUrl(detail.outroBgSrc) ?? detail.outroBgSrc,
    voAudioSrc: mediaUrl(detail.voAudioSrc),
    mp4Url: mediaUrl(detail.mp4Url) ?? null,
    contactSheetUrl: mediaUrl(detail.contactSheetUrl) ?? null,
  };
}

export interface SessionQueryResult {
  authState: "unauthenticated" | "2fa" | "authenticated";
  session: StudioSessionMe | null;
}

export function useSessionQuery() {
  return useQuery<SessionQueryResult>({
    queryKey: ["session"],
    queryFn: async () => {
      try {
        const res = await studioFetch("/api/me");
        if (res.status === 401 || res.status === 403) {
          return { authState: "unauthenticated", session: null };
        }
        if (res.status === 404 || !res.ok) {
          return { authState: "unauthenticated", session: null };
        }
        const me = (await res.json()) as StudioSessionMe;
        if (me.requires2fa) {
          return { authState: "2fa", session: me };
        }
        return { authState: "authenticated", session: me };
      } catch {
        return { authState: "unauthenticated", session: null };
      }
    },
    staleTime: 30_000,
    retry: false,
  });
}

export interface ClientOption {
  slug: string;
  name: string;
}

export function useClientsQuery(enabled: boolean) {
  return useQuery<ClientOption[]>({
    queryKey: ["clients"],
    enabled,
    queryFn: async () => {
      const res = await studioFetch("/api/clients");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { brands?: ClientOption[] };
      return data.brands ?? [];
    },
    staleTime: 60_000,
  });
}

export function useJobsQuery(clientSlug: string, enabled = true) {
  return useQuery<JobSummary[]>({
    queryKey: ["jobs", clientSlug],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async () => {
      const qs = clientSlug ? `?client=${encodeURIComponent(clientSlug)}` : "";
      const res = await studioFetch(`/api/jobs${qs}`);
      if (!res.ok) throw new Error(`Gagal memuat daftar project (HTTP ${res.status})`);
      const data = (await res.json()) as { jobs?: JobSummary[] };
      return data.jobs ?? [];
    },
    refetchInterval: (query) => {
      const jobs = query.state.data ?? [];
      const active = jobs.some(
        (j) => j.renderState.status === "rendering" || j.renderState.status === "queued",
      );
      return active ? 2500 : false;
    },
  });
}

export function useJobDetailQuery(jobId: string, enabled = true) {
  return useQuery<JobDetail>({
    queryKey: ["job", jobId],
    enabled: enabled && Boolean(jobId),
    queryFn: async () => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (!res.ok) throw new Error(`Gagal memuat project ${jobId} (HTTP ${res.status})`);
      const data = (await res.json()) as JobDetail;
      return rewriteDetailMediaUrls(data);
    },
    refetchInterval: (query) => {
      const status = query.state.data?.renderState.status;
      return status === "rendering" || status === "queued" ? 2000 : false;
    },
  });
}

export function useSaveSpecMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (spec: VideoSpec) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/spec`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        errors?: string[];
      };
      if (!res.ok) {
        throw new Error(data.errors?.join("; ") || data.error || `Failed to save spec (HTTP ${res.status})`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useTriggerRenderMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (target: RenderTarget) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        started?: boolean;
        status?: string;
        provider?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to queue render (HTTP ${res.status})`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useOverrideGpuMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/override-gpu`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => ({}))) as {
        status?: string;
        holdReason?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to override GPU (HTTP ${res.status})`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useApproveJobMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (note?: string) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: note ?? "Approved via ReelCraft Studio", pushToReporting: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        reporting?: { ok?: boolean; skipped?: boolean; reason?: string };
      };
      return { ok: res.ok && data.ok !== false, status: res.status, data };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void qc.invalidateQueries({ queryKey: ["job-gates", jobId] });
    },
  });
}

export type JobGatesMap = Record<GateKey, JobGateRecord>;

export function useJobGatesQuery(jobId: string, enabled = true) {
  return useQuery<JobGatesMap>({
    queryKey: ["job-gates", jobId],
    enabled: enabled && Boolean(jobId),
    queryFn: async () => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/gates`);
      if (!res.ok) throw new Error(`Gagal memuat status gate (HTTP ${res.status})`);
      const data = (await res.json()) as { gates: JobGatesMap };
      return data.gates;
    },
  });
}

export function useUpdateGateMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ gateKey, input }: { gateKey: GateKey; input: GateDecisionInput }) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/gates/${gateKey}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; gate?: JobGateRecord };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return data.gate;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job-gates", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export interface LexiconEntryRecord {
  id: string;
  workspaceSlug: string;
  term: string;
  spoken: string;
  languageCode: string;
  note: string | null;
  updatedAt: string;
}

export function useLexiconQuery(clientSlug: string, enabled = true) {
  return useQuery<LexiconEntryRecord[]>({
    queryKey: ["lexicon", clientSlug],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async () => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/lexicon`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { entries?: LexiconEntryRecord[] };
      return data.entries ?? [];
    },
  });
}

export function useUpsertLexiconMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entry: PronunciationEntryInput) => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/lexicon`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["lexicon", clientSlug] });
    },
  });
}

export function useDeleteLexiconMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entryId: string) => {
      const res = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/lexicon/${encodeURIComponent(entryId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["lexicon", clientSlug] });
    },
  });
}

export interface BlenderPresetRecord {
  id: string;
  workspaceSlug: string | null;
  slug: string;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  isBuiltin: boolean;
  updatedAt: string;
}

export function useBlenderPresetsQuery(clientSlug: string, enabled = true) {
  return useQuery<BlenderPresetRecord[]>({
    queryKey: ["blender-presets", clientSlug],
    enabled,
    queryFn: async () => {
      const qs = clientSlug ? `?client=${encodeURIComponent(clientSlug)}` : "";
      const res = await studioFetch(`/api/blender-presets${qs}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { presets?: BlenderPresetRecord[] };
      return data.presets ?? [];
    },
  });
}

export function useUpsertBlenderPresetMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: BlenderPresetInput) => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/blender-presets`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["blender-presets", clientSlug] });
    },
  });
}

export interface GenerateVoInput {
  text?: string;
  voiceId?: string;
  languageCode?: string;
  modelId?: string;
  sceneBeats?: Array<{ sceneId: string; voText: string }>;
}

export interface GenerateVoResult {
  ok: boolean;
  jobId: string;
  cached: boolean;
  appliedLexiconCount: number;
  voAudioSrc: string;
  artifactR2Key: string;
  artifactHash: string;
  ttsTextPreview: string;
  gate: JobGateRecord;
}

export function useGenerateVoMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: GenerateVoInput) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/vo/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<GenerateVoResult> & {
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to generate VO (HTTP ${res.status})`);
      }
      return {
        ...(data as GenerateVoResult),
        voAudioSrc: mediaUrl(data.voAudioSrc) ?? data.voAudioSrc ?? "",
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["job-gates", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export interface GenerateContactSheetInput {
  sceneId?: string;
  cellWidth?: number;
}

export interface GenerateContactSheetResult {
  ok: boolean;
  jobId: string;
  sceneId: string;
  cellWidth: number;
  contactSheetUrl: string;
  artifactR2Key: string;
  artifactHash: string;
  gate: JobGateRecord;
}

export function useGenerateContactSheetMutation(jobId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: GenerateContactSheetInput) => {
      const res = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}/contact-sheet/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<GenerateContactSheetResult> & {
        error?: string;
        code?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Failed to generate contact sheet (HTTP ${res.status})`);
      }
      return {
        ...(data as GenerateContactSheetResult),
        contactSheetUrl: mediaUrl(data.contactSheetUrl) ?? data.contactSheetUrl ?? "",
      };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["job", jobId] });
      void qc.invalidateQueries({ queryKey: ["job-gates", jobId] });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
    },
  });
}

export function useDeleteBlenderPresetMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (presetSlug: string) => {
      const res = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/blender-presets/${encodeURIComponent(presetSlug)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["blender-presets", clientSlug] });
    },
  });
}
