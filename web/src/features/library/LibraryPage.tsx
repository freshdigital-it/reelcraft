import React, { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { ArrowUpRight, Box, Film, Settings2 } from "lucide-react";
import type { SceneSpec } from "../../../../src/types";
import { MediaLibraryView } from "../../components/MediaLibraryView";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  cn,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import { useBlenderPresetsQuery } from "../../queries/studio-queries";
import { useEditorStore } from "../../stores/editor-store";
import type { StudioCapabilities } from "../../types";

export interface LibraryPageProps {
  lang: StudioUiLang;
  capabilities: StudioCapabilities;
  initialAutoDraftBrief?: string | null;
}

type LibraryTab = "media" | "assets3d";

interface BuiltinLauncher {
  slug: string;
  name: string;
  engine: string;
  samples: number;
  colorTransform: string;
  transparentBg: boolean;
}

const BUILTIN_LAUNCHERS: BuiltinLauncher[] = [
  {
    slug: "explainer-9x16",
    name: "Explainer 9:16",
    engine: "EEVEE",
    samples: 32,
    colorTransform: "AgX",
    transparentBg: false,
  },
  {
    slug: "packshot-studio",
    name: "Packshot Studio",
    engine: "CYCLES",
    samples: 64,
    colorTransform: "AgX",
    transparentBg: true,
  },
  {
    slug: "cad-turntable",
    name: "CAD Turntable",
    engine: "EEVEE",
    samples: 32,
    colorTransform: "AgX",
    transparentBg: true,
  },
];

export const LibraryPage: React.FC<LibraryPageProps> = ({
  lang,
  capabilities,
  initialAutoDraftBrief,
}) => {
  const { clientSlug = "" } = useParams<{ clientSlug: string }>();
  const navigate = useNavigate();
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const activeJobId = useEditorStore((s) => s.activeJobId);
  const draftJob = useEditorStore((s) => s.draftJob);
  const applyScenesEdit = useEditorStore((s) => s.applyScenesEdit);
  const pushNotice = useEditorStore((s) => s.pushNotice);

  const [activeTab, setActiveTab] = useState<LibraryTab>("media");
  const presetsQuery = useBlenderPresetsQuery(clientSlug, activeTab === "assets3d");

  const launchers = useMemo(() => {
    const apiBuiltins = (presetsQuery.data ?? []).filter((p) =>
      BUILTIN_LAUNCHERS.some((b) => b.slug === p.slug),
    );
    if (apiBuiltins.length === 0) return BUILTIN_LAUNCHERS;
    const bySlug = new Map(apiBuiltins.map((p) => [p.slug, p]));
    return BUILTIN_LAUNCHERS.map((fallback) => {
      const api = bySlug.get(fallback.slug);
      if (!api) return fallback;
      const cfg = api.config ?? {};
      return {
        slug: api.slug,
        name: api.name || fallback.name,
        engine: typeof cfg.engine === "string" ? cfg.engine : fallback.engine,
        samples: typeof cfg.samples === "number" ? cfg.samples : fallback.samples,
        colorTransform:
          typeof cfg.colorTransform === "string" ? cfg.colorTransform : fallback.colorTransform,
        transparentBg:
          typeof cfg.transparentBg === "boolean" ? cfg.transparentBg : fallback.transparentBg,
      };
    });
  }, [presetsQuery.data]);

  const handleAutoDraftCreated = (jobId: string) => {
    navigate(`/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(jobId)}?stage=vo`);
  };

  const handleAddSceneToJob = (scene: SceneSpec) => {
    if (!activeJobId || !draftJob) {
      pushNotice(
        t(
          "Buka project terlebih dahulu untuk menambahkan scene ke timeline.",
          "Open a project first to add scenes to its timeline.",
        ),
        "warn",
      );
      return;
    }
    applyScenesEdit([...draftJob.scenes, scene]);
    pushNotice(
      t(`Scene ditambahkan ke ${activeJobId}.`, `Scene added to ${activeJobId}.`),
      "success",
    );
    navigate(
      `/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(activeJobId)}?stage=timeline`,
    );
  };

  const handleLaunchPreset = () => {
    if (activeJobId) {
      navigate(
        `/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(activeJobId)}?stage=3d`,
      );
      return;
    }
    navigate(`/w/${encodeURIComponent(clientSlug)}/settings?tab=presets`);
  };

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 py-4 md:px-6 md:py-5">
      <div
        className="flex flex-wrap items-center gap-1 border-b border-border"
        role="tablist"
        aria-label={t("Tab Library", "Library tabs")}
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "media"}
          onClick={() => setActiveTab("media")}
          className={cn(
            "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors cursor-pointer",
            activeTab === "media"
              ? "border-primary text-text"
              : "border-transparent text-muted hover:text-text",
          )}
        >
          <Film size={14} aria-hidden="true" />
          <span>{t("Media (Video & Photo)", "Media (Video & Photo)")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "assets3d"}
          onClick={() => setActiveTab("assets3d")}
          className={cn(
            "inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition-colors cursor-pointer",
            activeTab === "assets3d"
              ? "border-primary text-text"
              : "border-transparent text-muted hover:text-text",
          )}
        >
          <Box size={14} aria-hidden="true" />
          <span>{t("Aset 3D (.glb / .blend)", "3D Assets (.glb / .blend)")}</span>
        </button>
      </div>

      {activeTab === "media" ? (
        <div role="tabpanel">
          <MediaLibraryView
            lang={lang}
            clientSlug={clientSlug}
            capabilities={capabilities}
            hasActiveJob={Boolean(activeJobId && draftJob)}
            initialAutoDraftBrief={initialAutoDraftBrief}
            onAddSceneToJob={handleAddSceneToJob}
            onAutoDraftCreated={handleAutoDraftCreated}
            onNotify={(msg) => pushNotice(msg)}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-5" role="tabpanel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-lg font-bold tracking-tight text-text">
              {t("Aset 3D (.glb / .blend)", "3D Assets (.glb / .blend)")}
            </h1>
            <Button
              variant="default"
              size="sm"
              onClick={() => navigate(`/w/${encodeURIComponent(clientSlug)}/settings?tab=presets`)}
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>{t("Kelola Presets", "Manage Presets")}</span>
            </Button>
          </div>

          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-text">
                {t("Blender Preset Quick-Launch", "Blender Preset Quick-Launch")}
              </h2>
              <Badge tone="neutral" className="tabular-nums">
                {launchers.length}
              </Badge>
            </div>

            {presetsQuery.isLoading ? (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
                <Skeleton className="h-28 w-full" />
              </div>
            ) : presetsQuery.isError ? (
              <ErrorState
                message={t(
                  "Gagal memuat preset Blender bawaan.",
                  "Failed to load built-in Blender presets.",
                )}
                onRetry={() => void presetsQuery.refetch()}
                retryLabel={t("Coba lagi", "Retry")}
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {launchers.map((preset) => (
                  <Card
                    key={preset.slug}
                    interactive
                    onClick={handleLaunchPreset}
                    className="group flex flex-col gap-3 p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-bold text-text">{preset.name}</div>
                        <div className="truncate text-[11px] text-muted">{preset.slug}</div>
                      </div>
                      <ArrowUpRight
                        size={14}
                        aria-hidden="true"
                        className="shrink-0 text-muted opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="primary">{preset.engine}</Badge>
                      <Badge tone="neutral" className="tabular-nums">
                        {preset.samples} samples
                      </Badge>
                      <Badge tone="neutral">{preset.colorTransform}</Badge>
                      {preset.transparentBg ? <Badge tone="success">RGBA</Badge> : null}
                    </div>
                  </Card>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2.5">
            <h2 className="text-sm font-bold text-text">
              {t("Katalog Model Workspace", "Workspace Model Catalog")}
            </h2>
            <EmptyState
              title={t(
                "Belum ada file aset .glb, .fbx, atau .blend yang terdaftar untuk workspace ini.",
                "No .glb, .fbx, or .blend asset files are registered for this workspace yet.",
              )}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Badge tone="neutral">.glb</Badge>
                  <Badge tone="neutral">.fbx</Badge>
                  <Badge tone="neutral">.blend</Badge>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={() => navigate(`/w/${encodeURIComponent(clientSlug)}/projects`)}
                  >
                    {t("Buka Projects", "Open Projects")}
                  </Button>
                </div>
              }
            />
          </div>
        </div>
      )}
    </div>
  );
};
