import React from "react";
import { NavLink, useNavigate } from "react-router";
import {
  ArrowLeft,
  BarChart3,
  Clapperboard,
  FolderKanban,
  LayoutGrid,
  Moon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  X,
} from "lucide-react";
import { Button } from "../design-system/primitives";
import {
  pickStudioText,
  type StudioHostContext,
  type StudioUiLang,
  type StudioUiTheme,
} from "../host-context";
import { useIsMobileViewport } from "../lib/viewport";
import type { ClientOption } from "../queries/studio-queries";
import { useEditorStore } from "../stores/editor-store";
import type { StudioSessionMe } from "../types";

export interface AppShellProps {
  clientSlug: string;
  clients: ClientOption[];
  session: StudioSessionMe | null;
  hostCtx: StudioHostContext;
  theme: StudioUiTheme;
  lang: StudioUiLang;
  isEditorRoute?: boolean;
  onToggleTheme: () => void;
  onToggleLang: () => void;
  onOpenAccount: () => void;
  onRefresh: () => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  clientSlug,
  clients,
  session,
  hostCtx,
  theme,
  lang,
  isEditorRoute = false,
  onToggleTheme,
  onToggleLang,
  onOpenAccount,
  onRefresh,
  children,
}) => {
  const navigate = useNavigate();
  const isMobile = useIsMobileViewport();
  const notices = useEditorStore((s) => s.notices);
  const dismissNotice = useEditorStore((s) => s.dismissNotice);
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const backTargetLabel = hostCtx.workspaceName || "Workspace";
  const basePath = `/w/${encodeURIComponent(clientSlug || "default")}`;

  const navItems = [
    { to: `${basePath}/projects`, label: t("Projects", "Projects"), icon: LayoutGrid },
    { to: `${basePath}/library`, label: t("Library", "Library"), icon: FolderKanban },
    { to: `${basePath}/insights`, label: t("Insights", "Insights"), icon: BarChart3 },
    { to: `${basePath}/settings`, label: t("Settings", "Settings"), icon: Settings },
  ];

  return (
    <div className="rc-shell">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 md:px-4">
        <div className="flex min-w-0 items-center gap-2 md:gap-3">
          {hostCtx.returnUrl ? (
            <a
              href={hostCtx.returnUrl}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-text hover:bg-surface-3"
              aria-label={t(`Kembali ke ${backTargetLabel}`, `Back to ${backTargetLabel}`)}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span className="hidden sm:inline truncate max-w-[160px]">{backTargetLabel}</span>
            </a>
          ) : null}

          <NavLink
            to={`${basePath}/projects`}
            className="inline-flex items-center gap-2 text-sm font-bold tracking-tight text-text shrink-0"
          >
            <Clapperboard size={17} style={{ color: "var(--primary)" }} aria-hidden="true" />
            <span className="hidden md:inline">ReelCraft Studio</span>
          </NavLink>

          {!isMobile ? (
            <nav className="flex items-center gap-0.5 rounded-lg border border-border bg-surface-2 p-0.5" aria-label="Navigasi utama">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    [
                      "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors",
                      isActive
                        ? "bg-surface text-text shadow-xs border border-border"
                        : "text-muted hover:text-text border border-transparent",
                    ].join(" ")
                  }
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
          ) : null}

          {clients.length > 1 ? (
            <select
              aria-label={t("Pilih workspace", "Select workspace")}
              className="h-8 max-w-[160px] rounded-md border border-border-strong bg-surface px-2 text-xs font-medium text-text"
              value={clientSlug}
              onChange={(e) => {
                const nextSlug = e.target.value;
                navigate(`/w/${encodeURIComponent(nextSlug)}/projects`);
              }}
            >
              {clients.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : clientSlug ? (
            <span className="hidden sm:inline-flex items-center rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] font-semibold text-muted">
              {clientSlug}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" onClick={onToggleLang} aria-label={t("Ubah bahasa", "Switch language")}>
            {lang.toUpperCase()}
          </Button>
          <Button size="sm" onClick={onToggleTheme} aria-label={t("Ubah tema", "Toggle theme")}>
            {theme === "dark" ? <Sun size={13} aria-hidden="true" /> : <Moon size={13} aria-hidden="true" />}
          </Button>
          {session?.kind === "session" && !isMobile ? (
            <Button size="sm" onClick={onOpenAccount}>
              <ShieldCheck size={13} aria-hidden="true" />
              <span>Account</span>
            </Button>
          ) : null}
          <Button size="sm" onClick={onRefresh} aria-label={t("Muat ulang", "Refresh")}>
            <RefreshCw size={13} aria-hidden="true" />
          </Button>
        </div>
      </header>

      <main className={isEditorRoute ? "rc-main-editor" : "rc-main"}>{children}</main>

      {isMobile && !isEditorRoute ? (
        <nav
          className="grid h-14 shrink-0 grid-cols-4 border-t border-border bg-surface"
          aria-label={t("Navigasi mobile", "Mobile navigation")}
        >
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                [
                  "flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors",
                  isActive ? "text-primary" : "text-muted",
                ].join(" ")
              }
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
      ) : null}

      {notices.length > 0 ? (
        <div
          className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm"
          role="status"
          aria-live="polite"
        >
          {notices.map((n) => (
            <div
              key={n.id}
              className={[
                "flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs font-semibold shadow-lg",
                n.tone === "success"
                  ? "border-success-border bg-success-bg text-success"
                  : n.tone === "danger"
                    ? "border-danger-border bg-danger-bg text-danger"
                    : n.tone === "warn"
                      ? "border-warn-border bg-warn-bg text-warn"
                      : "border-border-strong bg-surface text-text",
              ].join(" ")}
            >
              <span>{n.message}</span>
              <button
                type="button"
                onClick={() => dismissNotice(n.id)}
                className="opacity-70 hover:opacity-100 cursor-pointer"
                aria-label="Tutup notifikasi"
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
};
