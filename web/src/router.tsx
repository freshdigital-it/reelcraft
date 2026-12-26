import React, { useEffect, useMemo, useState } from "react";
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router";
import { isProxyMounted } from "./api-base";
import { AccountModal } from "./components/AccountModal";
import { AuthScreen } from "./components/AuthScreen";
import { ProjectsPage } from "./features/projects/ProjectsPage";
import { ProjectEditorPage } from "./features/editor/ProjectEditorPage";
import { LibraryPage } from "./features/library/LibraryPage";
import { InsightsPage } from "./features/insights/InsightsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import {
  applyStudioThemeAndLang,
  pickStudioText,
  readStudioHostContext,
  type StudioUiLang,
  type StudioUiTheme,
} from "./host-context";
import { AppShell } from "./layout/AppShell";
import { useClientsQuery, useSessionQuery } from "./queries/studio-queries";
import { useQueryClient } from "@tanstack/react-query";
import type { StudioCapabilities } from "./types";

const DEFAULT_CAPABILITIES: StudioCapabilities = {
  canUseReelcraftStudio: false,
  canManageMediaLibrary: false,
  canOverrideCloudGpu: false,
  canApproveMedia: false,
};

export function resolveStudioBasename(): string {
  return isProxyMounted() ? "/studio" : "/";
}

const LegacyEntryRedirect: React.FC = () => {
  const [searchParams] = useSearchParams();
  const hostCtx = useMemo(() => readStudioHostContext(), []);
  const sessionQuery = useSessionQuery();
  const clientsQuery = useClientsQuery(sessionQuery.data?.authState === "authenticated");

  if (sessionQuery.isLoading) {
    return (
      <main className="auth-shell" aria-busy="true">
        <div className="muted-line">Memuat studio...</div>
      </main>
    );
  }

  const slug =
    searchParams.get("tenant") ||
    searchParams.get("workspace") ||
    hostCtx.workspaceSlug ||
    sessionQuery.data?.session?.workspaceSlug ||
    sessionQuery.data?.session?.tenantSlug ||
    clientsQuery.data?.[0]?.slug ||
    "default";

  const jobId = searchParams.get("job") || hostCtx.jobId;
  const view = searchParams.get("view");
  const remixAd = searchParams.get("remixAd") || hostCtx.remixAd;

  const forwardParams = new URLSearchParams();
  for (const key of ["returnTo", "remixAd", "theme", "lang"]) {
    const val = searchParams.get(key);
    if (val) forwardParams.set(key, val);
  }
  const suffix = forwardParams.toString() ? `?${forwardParams.toString()}` : "";

  if (jobId) {
    return (
      <Navigate
        to={`/w/${encodeURIComponent(slug)}/projects/${encodeURIComponent(jobId)}${suffix}`}
        replace
      />
    );
  }
  if (view === "library" || remixAd) {
    return <Navigate to={`/w/${encodeURIComponent(slug)}/library${suffix}`} replace />;
  }
  if (view === "insights") {
    return <Navigate to={`/w/${encodeURIComponent(slug)}/insights${suffix}`} replace />;
  }
  if (view === "settings") {
    return <Navigate to={`/w/${encodeURIComponent(slug)}/settings${suffix}`} replace />;
  }
  return <Navigate to={`/w/${encodeURIComponent(slug)}/projects${suffix}`} replace />;
};

interface StudioOutletContext {
  lang: StudioUiLang;
  theme: StudioUiTheme;
  hostCtx: ReturnType<typeof readStudioHostContext>;
  capabilities: StudioCapabilities;
  isSuperAdmin: boolean;
}

const WorkspaceLayout: React.FC = () => {
  const { clientSlug = "" } = useParams<{ clientSlug: string }>();
  const location = useLocation();
  const queryClient = useQueryClient();
  const hostCtx = useMemo(() => readStudioHostContext(), []);
  const [theme, setTheme] = useState<StudioUiTheme>(hostCtx.theme);
  const [lang, setLang] = useState<StudioUiLang>(hostCtx.lang);
  const [accountModalOpen, setAccountModalOpen] = useState(false);

  const sessionQuery = useSessionQuery();
  const authState = sessionQuery.data?.authState ?? "loading";
  const session = sessionQuery.data?.session ?? null;
  const clientsQuery = useClientsQuery(authState === "authenticated");

  useEffect(() => {
    applyStudioThemeAndLang(theme, lang);
  }, [theme, lang]);

  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  if (sessionQuery.isLoading || authState === "loading") {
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
          void queryClient.invalidateQueries({ queryKey: ["session"] });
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
          void queryClient.invalidateQueries({ queryKey: ["session"] });
        }}
      />
    );
  }

  const capabilities = session?.capabilities ?? DEFAULT_CAPABILITIES;
  const isEditorRoute = /\/projects\/[^/]+/.test(location.pathname);

  return (
    <>
      <AppShell
        clientSlug={clientSlug || session?.workspaceSlug || ""}
        clients={clientsQuery.data ?? []}
        session={session}
        hostCtx={hostCtx}
        theme={theme}
        lang={lang}
        isEditorRoute={isEditorRoute}
        onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onToggleLang={() => setLang((prev) => (prev === "id" ? "en" : "id"))}
        onOpenAccount={() => setAccountModalOpen(true)}
        onRefresh={() => {
          void queryClient.invalidateQueries();
        }}
      >
        <Outlet
          context={
            {
              lang,
              theme,
              hostCtx,
              capabilities,
              isSuperAdmin: Boolean(session?.isSuperAdmin),
            } satisfies StudioOutletContext
          }
        />
      </AppShell>
      {accountModalOpen && session ? (
        <AccountModal
          session={session}
          onClose={() => setAccountModalOpen(false)}
          onSessionUpdated={() => {
            void queryClient.invalidateQueries({ queryKey: ["session"] });
          }}
        />
      ) : null}
    </>
  );
};

import { useOutletContext } from "react-router";

const ProjectsRoute: React.FC = () => {
  const { lang } = useOutletContext<StudioOutletContext>();
  return <ProjectsPage lang={lang} />;
};

const ProjectEditorRoute: React.FC = () => {
  const { lang, hostCtx, capabilities } = useOutletContext<StudioOutletContext>();
  return <ProjectEditorPage lang={lang} hostCtx={hostCtx} capabilities={capabilities} />;
};

const LibraryRoute: React.FC = () => {
  const { lang, capabilities, hostCtx } = useOutletContext<StudioOutletContext>();
  return (
    <LibraryPage
      lang={lang}
      capabilities={capabilities}
      initialAutoDraftBrief={hostCtx.remixAd}
    />
  );
};

const InsightsRoute: React.FC = () => {
  const { lang, capabilities, isSuperAdmin } = useOutletContext<StudioOutletContext>();
  return <InsightsPage lang={lang} capabilities={capabilities} isSuperAdmin={isSuperAdmin} />;
};

const SettingsRoute: React.FC = () => {
  const { lang, capabilities } = useOutletContext<StudioOutletContext>();
  return <SettingsPage lang={lang} capabilities={capabilities} />;
};

export function createStudioRouter() {
  return createBrowserRouter(
    [
      {
        path: "/",
        element: <LegacyEntryRedirect />,
      },
      {
        path: "/w/:clientSlug",
        element: <WorkspaceLayout />,
        children: [
          { index: true, element: <Navigate to="projects" replace /> },
          { path: "projects", element: <ProjectsRoute /> },
          { path: "projects/:jobId", element: <ProjectEditorRoute /> },
          { path: "library", element: <LibraryRoute /> },
          { path: "insights", element: <InsightsRoute /> },
          { path: "settings", element: <SettingsRoute /> },
        ],
      },
      {
        path: "*",
        element: <LegacyEntryRedirect />,
      },
    ],
    { basename: resolveStudioBasename() },
  );
}
