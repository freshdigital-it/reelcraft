import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft } from "lucide-react";
import type { OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../src/types";
import { studioFetch } from "./api-base";
import { AccountModal } from "./components/AccountModal";
import { AppEditorWorkspace } from "./components/AppEditorWorkspace";
import { AppShellHeader } from "./components/AppShellHeader";
import { AuthScreen } from "./components/AuthScreen";
import { InsightsView } from "./components/InsightsView";
import { MediaLibraryView } from "./components/MediaLibraryView";
import {
  applyStudioThemeAndLang,
  pickStudioText,
  readStudioHostContext,
  type StudioUiLang,
  type StudioUiTheme,
} from "./host-context";
import { useIsMobileViewport } from "./lib/viewport";
import { rewriteDetailMediaUrls } from "./queries/studio-queries";
import type { JobDetail, JobSummary, StudioCapabilities, StudioSessionMe } from "./types";

const DEFAULT_CAPABILITIES: StudioCapabilities = {
  canUseReelcraftStudio: true,
  canManageMediaLibrary: true,
  canOverrideCloudGpu: true,
  canApproveMedia: true,
};

type MobileEditorTab = "timeline" | "inspector" | "media" | "render";

export const App: React.FC = () => {
  const hostCtx = useMemo(() => readStudioHostContext(), []);
  const isMobile = useIsMobileViewport();
  const [theme, setTheme] = useState<StudioUiTheme>(hostCtx.theme);
  const [lang, setLang] = useState<StudioUiLang>(hostCtx.lang);
  const [mobileTab, setMobileTab] = useState<MobileEditorTab>("timeline");
  const [approvedReturnReady, setApprovedReturnReady] = useState(false);

  const [view, setView] = useState<"editor" | "library" | "insights">(() => {
    const v = new URLSearchParams(window.location.search).get("view");
    if (v === "library" || v === "insights") return v;
    if (hostCtx.remixAd && !hostCtx.jobId) return "library";
    return "editor";
  });
  const [session, setSession] = useState<StudioSessionMe | null>(null);
  const [authState, setAuthState] = useState<"loading" | "unauthenticated" | "2fa" | "authenticated">("loading");
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [clients, setClients] = useState<Array<{ slug: string; name: string }>>([]);
  const [selectedClientSlug, setSelectedClientSlug] = useState<string>(hostCtx.workspaceSlug ?? "");

  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [activeJobId, setActiveJobId] = useState<string>(hostCtx.jobId ?? "");
  const [job, setJob] = useState<JobDetail | null>(null);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const t = useCallback((idText: string, enText: string) => pickStudioText(lang, idText, enText), [lang]);

  useEffect(() => {
    applyStudioThemeAndLang(theme, lang);
  }, [theme, lang]);

  const capabilities = session?.capabilities ?? DEFAULT_CAPABILITIES;
  const activeClientSlug =
    job?.spec.client || selectedClientSlug || session?.workspaceSlug || session?.tenantSlug || "";

  const loadSessionAndClients = useCallback(async () => {
    try {
      const meRes = await studioFetch("/api/me");
      if (meRes.status === 401 || meRes.status === 403) {
        setSession(null);
        setAuthState("unauthenticated");
        return;
      }
      if (meRes.status === 404) {
        setAuthState("authenticated");
      } else if (meRes.ok) {
        const me = (await meRes.json()) as StudioSessionMe;
        setSession(me);
        if (me.requires2fa) {
          setAuthState("2fa");
          return;
        }
        setAuthState("authenticated");
        const activeSlug = me.workspaceSlug || me.tenantSlug;
        if (activeSlug) {
          setSelectedClientSlug((prev) => prev || activeSlug);
        }
      } else {
        setSession(null);
        setAuthState("unauthenticated");
        return;
      }
    } catch {
      setAuthState("authenticated");
    }
    try {
      const cRes = await studioFetch("/api/clients");
      if (cRes.ok) {
        const d = (await cRes.json()) as { brands?: Array<{ slug: string; name: string }> };
        const list = d.brands ?? [];
        setClients(list);
        if (list.length > 0) {
          setSelectedClientSlug((prev) => prev || list[0].slug);
        }
      }
    } catch {
      // Ignore if offline
    }
  }, []);

  const loadJobs = useCallback(async () => {
    const qs = hostCtx.workspaceSlug ? `?client=${encodeURIComponent(hostCtx.workspaceSlug)}` : "";
    const r = await studioFetch(`/api/jobs${qs}`);
    if (!r.ok) return;
    const d = (await r.json()) as { jobs?: JobSummary[] };
    const list: JobSummary[] = d.jobs ?? [];
    setJobs(list);
    if (list.length > 0) {
      setActiveJobId((prev) => prev || hostCtx.jobId || list[0].jobId);
    }
  }, [hostCtx.jobId, hostCtx.workspaceSlug]);

  const loadJobDetail = useCallback(async (jobId: string) => {
    if (!jobId) return;
    const r = await studioFetch(`/api/jobs/${encodeURIComponent(jobId)}`);
    if (!r.ok) return;
    const detail = rewriteDetailMediaUrls((await r.json()) as JobDetail);
    setJob(detail);
    setSelectedClientSlug((prev) => detail.spec.client || prev);
    setSelectedSceneId((prev) =>
      prev && detail.scenes.some((s) => s.id === prev) ? prev : (detail.scenes[0]?.id ?? null),
    );
  }, []);

  useEffect(() => {
    void loadSessionAndClients();
  }, [loadSessionAndClients]);

  useEffect(() => {
    if (authState === "authenticated") {
      void loadJobs();
    }
  }, [authState, loadJobs]);

  useEffect(() => {
    if (authState === "authenticated" && activeJobId) {
      void loadJobDetail(activeJobId);
    }
  }, [activeJobId, authState, loadJobDetail]);

  useEffect(() => {
    if (!job || (job.renderState.status !== "rendering" && job.renderState.status !== "queued")) return;
    const timer = setInterval(() => {
      void loadJobDetail(job.jobId);
      void loadJobs();
    }, 2000);
    return () => clearInterval(timer);
  }, [job, loadJobDetail, loadJobs]);

  const updateScenes = (nextScenes: SceneSpec[]) => {
    if (!job) return;
    const nextSpec: VideoSpec = { ...job.spec, template: "SceneComposer", scenes: nextScenes };
    setJob({ ...job, spec: nextSpec, scenes: nextScenes });
  };

  const updateSpec = (nextSpec: VideoSpec) => {
    if (!job) return;
    setJob({ ...job, spec: nextSpec, scenes: nextSpec.scenes ?? job.scenes });
  };

  const saveSpec = async () => {
    if (!job) return;
    setSaving(true);
    try {
      const r = await studioFetch(`/api/jobs/${job.jobId}/spec`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(job.spec),
      });
      const d = (await r.json()) as { ok?: boolean; errors?: string[] };
      setNotice(
        d.ok
          ? t("Spec tersimpan", "Spec saved")
          : `${t("Peringatan", "Warning")}: ${(d.errors ?? []).join(", ")}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const triggerRender = async (target?: RenderTarget) => {
    if (!job) return;
    await saveSpec();
    const r = await studioFetch(`/api/jobs/${job.jobId}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target ? { target } : { target: job.spec.renderTarget ?? "auto" }),
    });
    const d = (await r.json().catch(() => ({}))) as { status?: string; provider?: string };
    if (d.status === "waiting_for_runner") {
      setNotice(t("Job HOLD: menunggu runner", "Job HOLD: waiting for runner"));
    } else if (d.provider) {
      setNotice(t(`Render dikirim ke ${d.provider}`, `Render dispatched to ${d.provider}`));
    } else {
      setNotice(t("Render dimulai...", "Render started..."));
    }
    void loadJobDetail(job.jobId);
    void loadJobs();
  };

  const overrideCloudGpu = async () => {
    if (!job || !capabilities.canOverrideCloudGpu) return;
    const r = await studioFetch(`/api/jobs/${job.jobId}/override-gpu`, { method: "POST" });
    const d = (await r.json().catch(() => ({}))) as { status?: string; holdReason?: string };
    if (d.status === "waiting_for_runner") {
      setNotice(d.holdReason || t("Cloud GPU belum dikonfigurasi", "Cloud GPU not configured"));
    } else {
      setNotice(t("Job dikirim ke Cloud GPU", "Job sent to Cloud GPU"));
    }
    void loadJobDetail(job.jobId);
    void loadJobs();
  };

  const approveJob = async () => {
    if (!job || !capabilities.canApproveMedia) return;
    const r = await studioFetch(`/api/jobs/${job.jobId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note: "Approved via ReelCraft Studio", pushToReporting: true }),
    });
    const d = (await r.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      reporting?: { ok?: boolean; skipped?: boolean; reason?: string };
    };
    if (!r.ok || d.ok === false) {
      setNotice(
        `${t("Gagal approve", "Approve failed")}: ${d.error || d.reporting?.reason || `HTTP ${r.status}`}`,
      );
    } else {
      setApprovedReturnReady(true);
      if (d.reporting?.ok && !d.reporting?.skipped) {
        setNotice(t("Video disetujui & terkirim ke workspace", "Video approved & pushed to workspace"));
      } else if (d.reporting && !d.reporting.ok && !d.reporting.skipped) {
        setNotice(
          `${t("Disetujui lokal, webhook gagal", "Approved locally, webhook failed")}: ${d.reporting.reason ?? "error"}`,
        );
      } else {
        setNotice(t("Video disetujui", "Video approved"));
      }
    }
    void loadJobDetail(job.jobId);
    void loadJobs();
  };

  const addQuickScene = () => {
    if (!job) return;
    const sc: SceneSpec = {
      id: `sc-${Date.now()}`,
      type: "motion-card",
      durationSec: 3.0,
      clipStartSec: 0,
      secondaryClipStartSec: 0,
      headline: t("Scene Baru", "New Scene"),
      badge: "HIGHLIGHT",
      transition: "slide-left",
      panDirection: "in",
    };
    updateScenes([...job.scenes, sc]);
    setSelectedSceneId(sc.id);
    setSelectedOverlayId(null);
  };

  const handleAddOverlay = (kind: "lower-third" | "badge" | "pip-image" | "callout") => {
    if (!job) return;
    const ov: OverlayLayer = {
      id: `ov-${Date.now()}`,
      kind,
      startSec: Number((currentFrame / (job.spec.fps || 30)).toFixed(2)),
      durationSec: 2.5,
      title: kind === "badge" ? "GARANSI RESMI" : "Studio Overlay",
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
    };
    updateSpec({ ...job.spec, overlays: [...job.spec.overlays, ov] });
    setSelectedOverlayId(ov.id);
    setSelectedSceneId(null);
    if (isMobile) setMobileTab("inspector");
  };

  const selectedScene = job?.scenes.find((s) => s.id === selectedSceneId) ?? null;
  const selectedOverlay = job?.spec.overlays.find((o) => o.id === selectedOverlayId) ?? null;

  if (authState === "loading") {
    return (
      <main className="auth-shell" aria-busy="true">
        <div className="muted-line">{t("Memuat studio...", "Loading studio...")}</div>
      </main>
    );
  }

  if (authState === "unauthenticated") {
    return (
      <AuthScreen
        mode="login"
        onAuthenticated={() => {
          void loadSessionAndClients();
        }}
      />
    );
  }

  if (authState === "2fa") {
    return (
      <AuthScreen
        mode="2fa"
        identityEmail={session?.identity}
        onAuthenticated={() => {
          void loadSessionAndClients();
        }}
      />
    );
  }

  const backTargetLabel = hostCtx.workspaceName || t("Workspace", "Workspace");
  const shellClass = [
    "studio-shell",
    view === "editor" ? "mode-editor" : "mode-page",
    isMobile ? "is-mobile-layout" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={shellClass}>
      <AppShellHeader
        lang={lang}
        theme={theme}
        isMobile={isMobile}
        view={view}
        returnUrl={hostCtx.returnUrl}
        backTargetLabel={backTargetLabel}
        clients={clients}
        activeClientSlug={activeClientSlug}
        job={job}
        session={session}
        capabilities={capabilities}
        notice={notice}
        onSetView={setView}
        onSelectClient={setSelectedClientSlug}
        onApprove={() => void approveJob()}
        onRender={() => void triggerRender()}
        onToggleLang={() => setLang((prev) => (prev === "id" ? "en" : "id"))}
        onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onOpenAccount={() => setAccountModalOpen(true)}
        onRefresh={() => {
          void loadJobs();
          if (activeJobId) void loadJobDetail(activeJobId);
        }}
      />

      {approvedReturnReady && hostCtx.returnUrl ? (
        <div className="return-ready-banner" role="status">
          <span>
            {t(
              "Video telah disetujui dan dikirim ke media versions task.",
              "Video approved and attached to task media versions.",
            )}
          </span>
          <a href={hostCtx.returnUrl} className="btn btn-approve">
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t("Kembali ke Task Konten", "Return to Content Task")}</span>
          </a>
        </div>
      ) : null}

      {view === "library" ? (
        <MediaLibraryView
          lang={lang}
          clientSlug={activeClientSlug}
          capabilities={capabilities}
          hasActiveJob={Boolean(job)}
          initialAutoDraftBrief={hostCtx.remixAd}
          onAddSceneToJob={(sc) => {
            if (!job) return;
            updateScenes([...job.scenes, sc]);
            setSelectedSceneId(sc.id);
            setSelectedOverlayId(null);
            setView("editor");
            setNotice(t("Aset ditambahkan ke timeline", "Asset added to timeline"));
          }}
          onAutoDraftCreated={(newJobId) => {
            void loadJobs();
            setActiveJobId(newJobId);
            setView("editor");
          }}
          onNotify={setNotice}
        />
      ) : view === "insights" ? (
        <InsightsView
          lang={lang}
          clientSlug={activeClientSlug}
          isSuperAdmin={Boolean(session?.isSuperAdmin)}
          capabilities={capabilities}
          onNotify={setNotice}
        />
      ) : (
        <AppEditorWorkspace
          lang={lang}
          isMobile={isMobile}
          mobileTab={mobileTab}
          onSetMobileTab={setMobileTab}
          jobs={jobs}
          activeJobId={activeJobId}
          activeClientSlug={activeClientSlug}
          job={job}
          capabilities={capabilities}
          currentFrame={currentFrame}
          selectedSceneId={selectedSceneId}
          selectedOverlayId={selectedOverlayId}
          selectedScene={selectedScene}
          selectedOverlay={selectedOverlay}
          saving={saving}
          onSelectJob={setActiveJobId}
          onSetCurrentFrame={setCurrentFrame}
          onSelectScene={setSelectedSceneId}
          onSelectOverlay={setSelectedOverlayId}
          onUpdateSpec={updateSpec}
          onUpdateScenes={updateScenes}
          onAddOverlay={handleAddOverlay}
          onAddQuickScene={addQuickScene}
          onSaveSpec={saveSpec}
          onRender={triggerRender}
          onOverrideGpu={overrideCloudGpu}
          onApprove={approveJob}
        />
      )}
      {accountModalOpen && session ? (
        <AccountModal
          session={session}
          onClose={() => setAccountModalOpen(false)}
          onSessionUpdated={() => {
            void loadSessionAndClients();
          }}
        />
      ) : null}
    </div>
  );
};
