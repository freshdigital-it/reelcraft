import React, { useCallback, useEffect, useState } from "react";
import { BarChart3, Clapperboard, Cpu, FolderKanban, RefreshCw, ShieldCheck } from "lucide-react";
import type { OverlayLayer, RenderTarget, SceneSpec, VideoSpec } from "../../src/types";
import { mediaUrl, studioFetch } from "./api-base";
import { AccountModal } from "./components/AccountModal";
import { AuthScreen } from "./components/AuthScreen";
import { InsightsView } from "./components/InsightsView";
import { InspectorPanel } from "./components/InspectorPanel";
import { InteractiveStage } from "./components/InteractiveStage";
import { MediaDrawer } from "./components/MediaDrawer";
import { MediaLibraryView } from "./components/MediaLibraryView";
import { TimelineDock } from "./components/TimelineDock";
import type { JobDetail, JobSummary, StudioCapabilities, StudioSessionMe } from "./types";

const DEFAULT_CAPABILITIES: StudioCapabilities = {
  canUseReelcraftStudio: true,
  canManageMediaLibrary: true,
  canOverrideCloudGpu: true,
  canApproveMedia: true,
};

function rewriteDetailMediaUrls(detail: JobDetail): JobDetail {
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

export const App: React.FC = () => {
  const [view, setView] = useState<"editor" | "library" | "insights">(() => {
    const v = new URLSearchParams(window.location.search).get("view");
    return v === "library" || v === "insights" ? v : "editor";
  });
  const [session, setSession] = useState<StudioSessionMe | null>(null);
  const [authState, setAuthState] = useState<"loading" | "unauthenticated" | "2fa" | "authenticated">("loading");
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [clients, setClients] = useState<Array<{ slug: string; name: string }>>([]);
  const [selectedClientSlug, setSelectedClientSlug] = useState<string>("");

  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [activeJobId, setActiveJobId] = useState<string>("");
  const [job, setJob] = useState<JobDetail | null>(null);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const capabilities = session?.capabilities ?? DEFAULT_CAPABILITIES;
  const activeClientSlug = job?.spec.client || selectedClientSlug || session?.tenantSlug || "";

  const loadSessionAndClients = useCallback(async () => {
    try {
      const meRes = await studioFetch("/api/me");
      if (meRes.status === 401 || meRes.status === 403) {
        setSession(null);
        setAuthState("unauthenticated");
        return;
      }
      if (meRes.status === 404) {
        // Local studio:api dev server without cloud /api/me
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
      // Local dev server without /api/me falls back to default capabilities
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
    const r = await studioFetch("/api/jobs");
    if (!r.ok) return;
    const d = (await r.json()) as { jobs?: JobSummary[] };
    const list: JobSummary[] = d.jobs ?? [];
    setJobs(list);
    if (list.length > 0) {
      setActiveJobId((prev) => prev || list[0].jobId);
    }
  }, []);

  const loadJobDetail = useCallback(async (jobId: string) => {
    if (!jobId) return;
    const r = await studioFetch(`/api/jobs/${jobId}`);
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
    if (activeJobId) void loadJobDetail(activeJobId);
  }, [activeJobId, loadJobDetail]);

  // Poll render status while rendering or queued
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
      setNotice(d.ok ? "Spec tersimpan" : `Peringatan: ${(d.errors ?? []).join(", ")}`);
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
      setNotice("Job HOLD: menunggu Local Mac runner atau override RunPod");
    } else if (d.provider) {
      setNotice(`Render dikirim ke ${d.provider}`);
    } else {
      setNotice("Render dimulai...");
    }
    void loadJobDetail(job.jobId);
    void loadJobs();
  };

  const overrideCloudGpu = async () => {
    if (!job || !capabilities.canOverrideCloudGpu) return;
    const r = await studioFetch(`/api/jobs/${job.jobId}/override-gpu`, { method: "POST" });
    const d = (await r.json().catch(() => ({}))) as { status?: string; holdReason?: string };
    if (d.status === "waiting_for_runner") {
      setNotice(d.holdReason || "RunPod belum dikonfigurasi");
    } else {
      setNotice("Job dikirim ke RunPod Cloud GPU");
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
      setNotice(`Gagal approve: ${d.error || d.reporting?.reason || `HTTP ${r.status}`}`);
    } else if (d.reporting?.ok && !d.reporting?.skipped) {
      setNotice("Video disetujui & terkirim via webhook");
    } else if (d.reporting && !d.reporting.ok && !d.reporting.skipped) {
      setNotice(`Disetujui lokal, pengiriman webhook gagal: ${d.reporting.reason ?? "error"}`);
    } else {
      setNotice("Video disetujui");
    }
    void loadJobDetail(job.jobId);
    void loadJobs();
  };

  const selectedScene = job?.scenes.find((s) => s.id === selectedSceneId) ?? null;
  const selectedOverlay = job?.spec.overlays.find((o) => o.id === selectedOverlayId) ?? null;

  if (authState === "loading") {
    return (
      <main className="auth-shell" aria-busy="true">
        <div className="muted-line">Loading studio...</div>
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

  return (
    <div className={`studio-shell ${view === "editor" ? "mode-editor" : "mode-page"}`}>
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-mark">
            <Clapperboard size={18} color="#2563eb" aria-hidden="true" />
            <span>ReelCraft Studio</span>
          </div>
          <nav className="segmented-nav" aria-label="Mode Studio">
            <button
              type="button"
              className={`seg-btn ${view === "editor" ? "active" : ""}`}
              onClick={() => setView("editor")}
            >
              <Clapperboard size={13} aria-hidden="true" /> Editor
            </button>
            <button
              type="button"
              className={`seg-btn ${view === "library" ? "active" : ""}`}
              onClick={() => setView("library")}
            >
              <FolderKanban size={13} aria-hidden="true" /> Media Library
            </button>
            <button
              type="button"
              className={`seg-btn ${view === "insights" ? "active" : ""}`}
              onClick={() => setView("insights")}
            >
              <BarChart3 size={13} aria-hidden="true" /> Insights
            </button>
          </nav>
          {clients.length > 1 ? (
            <select
              aria-label="Pilih klien"
              className="select"
              style={{ width: "auto", height: 30, padding: "0 10px" }}
              value={activeClientSlug}
              onChange={(e) => setSelectedClientSlug(e.target.value)}
            >
              {clients.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : job ? (
            <span className="pill">{job.brand.name}</span>
          ) : activeClientSlug ? (
            <span className="pill">{activeClientSlug}</span>
          ) : null}
          {view === "editor" && job ? <span className="pill tabular">{job.jobId}</span> : null}
        </div>
        <div className="topbar-right">
          {job?.runnerAvailability ? (
            <span
              role="status"
              aria-atomic="true"
              className={`pill ${job.runnerAvailability.localMacOnline ? "pill-pass" : ""}`}
            >
              <Cpu size={11} aria-hidden="true" />
              Mac Runner: {job.runnerAvailability.localMacOnline ? "Online" : "Offline"}
            </span>
          ) : null}
          {notice ? (
            <span role="status" aria-atomic="true" className="pill">
              {notice}
            </span>
          ) : null}
          {session?.kind === "session" ? (
            <button
              type="button"
              className="btn"
              onClick={() => setAccountModalOpen(true)}
            >
              <ShieldCheck size={13} aria-hidden="true" /> Account
            </button>
          ) : null}
          <button
            type="button"
            className="btn"
            onClick={() => {
              void loadJobs();
              if (activeJobId) void loadJobDetail(activeJobId);
            }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Refresh
          </button>
        </div>
      </header>

      {view === "library" ? (
        <MediaLibraryView
          clientSlug={activeClientSlug}
          capabilities={capabilities}
          hasActiveJob={Boolean(job)}
          onAddSceneToJob={(sc) => {
            if (!job) return;
            updateScenes([...job.scenes, sc]);
            setSelectedSceneId(sc.id);
            setSelectedOverlayId(null);
            setView("editor");
            setNotice("Aset ditambahkan ke timeline");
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
          clientSlug={activeClientSlug}
          isSuperAdmin={Boolean(session?.isSuperAdmin)}
          capabilities={capabilities}
          onNotify={setNotice}
        />
      ) : (
        <>
          <div className="workspace-grid">
            <MediaDrawer
              jobs={jobs}
              activeJobId={activeJobId}
              activeClientSlug={activeClientSlug}
              onSelectJob={(id) => {
                setActiveJobId(id);
                setCurrentFrame(0);
              }}
              onAddScene={(sc) => {
                if (!job) return;
                updateScenes([...job.scenes, sc]);
                setSelectedSceneId(sc.id);
                setSelectedOverlayId(null);
              }}
              onAddOverlay={(kind) => {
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
              }}
            />

            {job ? (
              <InteractiveStage
                job={job}
                currentFrame={currentFrame}
                onFrameChange={setCurrentFrame}
                selectedOverlay={selectedOverlay}
                onMoveOverlay={(id, x, y) => {
                  const next = job.spec.overlays.map((o) => (o.id === id ? { ...o, x, y } : o));
                  updateSpec({ ...job.spec, overlays: next });
                }}
              />
            ) : (
              <main className="stage-wrap">
                <span style={{ color: "#475569" }}>
                  Belum ada job aktif. Buka Media Library untuk Auto-Draft atau pilih job.
                </span>
              </main>
            )}

            {job ? (
              <InspectorPanel
                job={job}
                capabilities={capabilities}
                selectedScene={selectedScene}
                selectedOverlay={selectedOverlay}
                onUpdateSpec={updateSpec}
                onUpdateScene={(updated) => {
                  updateScenes(job.scenes.map((s) => (s.id === updated.id ? updated : s)));
                }}
                onDeleteScene={(id) => {
                  updateScenes(job.scenes.filter((s) => s.id !== id));
                  setSelectedSceneId(null);
                }}
                onUpdateOverlay={(updated) => {
                  updateSpec({
                    ...job.spec,
                    overlays: job.spec.overlays.map((o) => (o.id === updated.id ? updated : o)),
                  });
                }}
                onDeleteOverlay={(id) => {
                  updateSpec({ ...job.spec, overlays: job.spec.overlays.filter((o) => o.id !== id) });
                  setSelectedOverlayId(null);
                }}
                onSaveSpec={saveSpec}
                onRender={triggerRender}
                onOverrideGpu={overrideCloudGpu}
                onApprove={approveJob}
                saving={saving}
              />
            ) : (
              <aside className="panel panel-right" />
            )}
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
                setSelectedSceneId(id);
                setSelectedOverlayId(null);
              }}
              onSelectOverlay={(id) => {
                setSelectedOverlayId(id);
                setSelectedSceneId(null);
              }}
              onSeekFrame={setCurrentFrame}
              onReorderScenes={(from, to) => {
                const copy = [...job.scenes];
                const [moved] = copy.splice(from, 1);
                copy.splice(to, 0, moved);
                updateScenes(copy);
              }}
              onResizeScene={(id, durationSec) => {
                updateScenes(job.scenes.map((s) => (s.id === id ? { ...s, durationSec } : s)));
              }}
              onMoveOverlayTime={(id, startSec, durationSec) => {
                updateSpec({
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
