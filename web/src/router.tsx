import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  createBrowserRouter,
  Link,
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
import { SettingsPage } from "./features/settings/SettingsPage";
import { Skeleton } from "./design-system/primitives";

const LazyInsightsPage = React.lazy(() =>
  import("./features/insights/InsightsPage").then((m) => ({ default: m.InsightsPage })),
);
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
  const prevUserKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const currentKey = session ? `${session.userId ?? session.identity}` : null;
    if (prevUserKeyRef.current !== null && prevUserKeyRef.current !== currentKey) {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
    }
    prevUserKeyRef.current = currentKey;
  }, [session, queryClient]);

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
          queryClient.clear();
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
          queryClient.clear();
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
          onLoggedOut={() => {
            queryClient.clear();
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
  return (
    <React.Suspense
      fallback={
        <div className="mx-auto w-full max-w-[1320px] px-4 py-4 md:px-6 md:py-5">
          <Skeleton className="h-72 w-full" />
        </div>
      }
    >
      <LazyInsightsPage lang={lang} capabilities={capabilities} isSuperAdmin={isSuperAdmin} />
    </React.Suspense>
  );
};

const SettingsRoute: React.FC = () => {
  const { lang, capabilities } = useOutletContext<StudioOutletContext>();
  return <SettingsPage lang={lang} capabilities={capabilities} />;
};

const PublicLegalPage: React.FC<{ title: string; sections: Array<{ heading: string; body: string }> }> = ({
  title,
  sections,
}) => (
  <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-5 px-6 py-10 text-text">
    <div className="flex items-center justify-between gap-4 border-b border-border pb-4">
      <h1 className="text-xl font-bold tracking-tight">{title}</h1>
      <Link to="/" className="text-xs font-semibold text-primary hover:underline">
        Back to ReelCraft Studio
      </Link>
    </div>
    {sections.map((s) => (
      <section key={s.heading} className="flex flex-col gap-1.5">
        <h2 className="text-sm font-bold text-text">{s.heading}</h2>
        <p className="text-xs leading-relaxed text-muted">{s.body}</p>
      </section>
    ))}
  </main>
);

const PrivacyPage: React.FC = () => (
  <PublicLegalPage
    title="Privacy Policy"
    sections={[
      {
        heading: "Workspace Data Isolation",
        body: "ReelCraft isolates media assets, creative attribution metrics, and render jobs per tenant workspace. Secrets and integration tokens are encrypted at rest and never exposed in client responses.",
      },
      {
        heading: "Authentication & Sessions",
        body: "Session cookies are HttpOnly and scoped to your deployment origin. Signing out revokes the active server session and clears local client cache.",
      },
      {
        heading: "Contact",
        body: "For data deletion or privacy requests, contact your workspace administrator.",
      },
    ]}
  />
);

const TermsPage: React.FC = () => (
  <PublicLegalPage
    title="Terms of Service"
    sections={[
      {
        heading: "Authorized Use",
        body: "Access to ReelCraft Studio is restricted to authorized workspace members. You are responsible for ensuring uploaded media assets and brand kits comply with applicable rights and licenses.",
      },
      {
        heading: "Render Pipeline & Availability",
        body: "Video rendering, 3D scene processing, and webhook deliveries are executed according to workspace quotas and quality gates.",
      },
    ]}
  />
);

const NotFoundPage: React.FC = () => (
  <main className="auth-shell">
    <section className="auth-card flex flex-col items-center gap-3 p-6 text-center">
      <div className="text-3xl font-bold tracking-tight text-text tabular-nums">404</div>
      <h1 className="text-base font-bold text-text">Page not found</h1>
      <p className="text-xs text-muted">
        The studio route you requested does not exist or has been moved.
      </p>
      <Link to="/" className="btn btn-primary mt-1">
        Return to Studio
      </Link>
    </section>
  </main>
);

export function createStudioRouter() {
  return createBrowserRouter(
    [
      {
        path: "/",
        element: <LegacyEntryRedirect />,
      },
      {
        path: "/privacy",
        element: <PrivacyPage />,
      },
      {
        path: "/terms",
        element: <TermsPage />,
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
        element: <NotFoundPage />,
      },
    ],
    { basename: resolveStudioBasename() },
  );
}
