import React from "react";
import {
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Clapperboard,
  Cpu,
  FolderKanban,
  Moon,
  Play,
  RefreshCw,
  ShieldCheck,
  Sun,
} from "lucide-react";
import { pickStudioText, type StudioUiLang, type StudioUiTheme } from "../host-context";
import type { JobDetail, StudioCapabilities, StudioSessionMe } from "../types";

export interface AppShellHeaderProps {
  lang: StudioUiLang;
  theme: StudioUiTheme;
  isMobile: boolean;
  view: "editor" | "library" | "insights";
  returnUrl?: string | null;
  backTargetLabel: string;
  clients: Array<{ slug: string; name: string }>;
  activeClientSlug: string;
  job: JobDetail | null;
  session: StudioSessionMe | null;
  capabilities: StudioCapabilities;
  notice: string | null;
  onSetView: (view: "editor" | "library" | "insights") => void;
  onSelectClient: (slug: string) => void;
  onApprove: () => void;
  onRender: () => void;
  onToggleLang: () => void;
  onToggleTheme: () => void;
  onOpenAccount: () => void;
  onRefresh: () => void;
}

export const AppShellHeader: React.FC<AppShellHeaderProps> = ({
  lang,
  theme,
  isMobile,
  view,
  returnUrl,
  backTargetLabel,
  clients,
  activeClientSlug,
  job,
  session,
  capabilities,
  notice,
  onSetView,
  onSelectClient,
  onApprove,
  onRender,
  onToggleLang,
  onToggleTheme,
  onOpenAccount,
  onRefresh,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  return (
    <header className="topbar">
      <div className="topbar-left">
        {returnUrl ? (
          <a
            href={returnUrl}
            className="btn back-host-btn"
            aria-label={t(`Kembali ke ${backTargetLabel}`, `Back to ${backTargetLabel}`)}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span className="back-host-label">
              {t(`Kembali ke ${backTargetLabel}`, `Back to ${backTargetLabel}`)}
            </span>
          </a>
        ) : null}

        <div className="brand-mark">
          <Clapperboard size={18} style={{ color: "var(--primary)" }} aria-hidden="true" />
          <span className="brand-mark-text">Creative Studio</span>
        </div>

        <nav className="segmented-nav" aria-label="Mode Studio">
          <button
            type="button"
            className={`seg-btn ${view === "editor" ? "active" : ""}`}
            onClick={() => onSetView("editor")}
          >
            <Clapperboard size={13} aria-hidden="true" /> {t("Editor", "Editor")}
          </button>
          <button
            type="button"
            className={`seg-btn ${view === "library" ? "active" : ""}`}
            onClick={() => onSetView("library")}
          >
            <FolderKanban size={13} aria-hidden="true" /> {t("Library", "Library")}
          </button>
          <button
            type="button"
            className={`seg-btn ${view === "insights" ? "active" : ""}`}
            onClick={() => onSetView("insights")}
          >
            <BarChart3 size={13} aria-hidden="true" /> {t("Insights", "Insights")}
          </button>
        </nav>

        {clients.length > 1 ? (
          <select
            aria-label={t("Pilih klien", "Select workspace")}
            className="select topbar-client-select"
            value={activeClientSlug}
            onChange={(e) => onSelectClient(e.target.value)}
          >
            {clients.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        ) : job ? (
          <span className="pill desktop-only-pill">{job.brand.name}</span>
        ) : activeClientSlug ? (
          <span className="pill desktop-only-pill">{activeClientSlug}</span>
        ) : null}
        {view === "editor" && job ? (
          <span className="pill tabular desktop-only-pill">{job.jobId}</span>
        ) : null}
      </div>

      <div className="topbar-right">
        {job?.runnerAvailability ? (
          <span
            role="status"
            aria-atomic="true"
            className={`pill desktop-only-pill ${job.runnerAvailability.localMacOnline ? "pill-pass" : ""}`}
          >
            <Cpu size={11} aria-hidden="true" />
            Runner: {job.runnerAvailability.localMacOnline ? "Online" : "Offline"}
          </span>
        ) : null}
        {notice ? (
          <span role="status" aria-atomic="true" className="pill notice-pill">
            {notice}
          </span>
        ) : null}
        {isMobile && view === "editor" && job ? (
          job.qcReport?.passed && !job.approved && capabilities.canApproveMedia ? (
            <button type="button" className="btn btn-approve" onClick={onApprove}>
              <CheckCircle2 size={13} aria-hidden="true" /> {t("Approve", "Approve")}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              disabled={job.renderState.status === "rendering" || job.renderState.status === "queued"}
              onClick={onRender}
            >
              <Play size={13} aria-hidden="true" /> {t("Render", "Render")}
            </button>
          )
        ) : null}
        <button
          type="button"
          className="btn topbar-icon-btn"
          aria-label={t("Ubah bahasa", "Switch language")}
          onClick={onToggleLang}
        >
          {lang.toUpperCase()}
        </button>
        <button
          type="button"
          className="btn topbar-icon-btn"
          aria-label={t("Ubah tema", "Toggle theme")}
          onClick={onToggleTheme}
        >
          {theme === "dark" ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
        </button>
        {session?.kind === "session" ? (
          <button type="button" className="btn desktop-only-btn" onClick={onOpenAccount}>
            <ShieldCheck size={13} aria-hidden="true" /> Account
          </button>
        ) : null}
        <button
          type="button"
          className="btn topbar-icon-btn topbar-refresh-btn"
          aria-label={t("Muat ulang", "Refresh")}
          onClick={onRefresh}
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
