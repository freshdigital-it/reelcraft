import React, { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import {
  CheckCircle2,
  Clapperboard,
  Film,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  KpiCard,
  Skeleton,
} from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import { useJobsQuery } from "../../queries/studio-queries";
import {
  classifyJobPipelineStage,
  formatJobDurationSec,
  getPipelineStageLabel,
  getPipelineStageTone,
  type PipelineStageKey,
} from "./project-status";

export interface ProjectsPageProps {
  lang: StudioUiLang;
}

const FILTER_TABS: Array<{ key: PipelineStageKey; idLabel: string; enLabel: string }> = [
  { key: "all", idLabel: "Semua", enLabel: "All" },
  { key: "vo_review", idLabel: "Review VO", enLabel: "VO Review" },
  { key: "contact_sheet", idLabel: "3D Sheet", enLabel: "3D Sheet" },
  { key: "rendering", idLabel: "Rendering", enLabel: "Rendering" },
  { key: "qc_ready", idLabel: "QC Ready", enLabel: "QC Ready" },
  { key: "approved", idLabel: "Approved", enLabel: "Approved" },
  { key: "error", idLabel: "Error", enLabel: "Error" },
];

export const ProjectsPage: React.FC<ProjectsPageProps> = ({ lang }) => {
  const { clientSlug = "" } = useParams<{ clientSlug: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);

  const previewState = searchParams.get("__state");
  const activeStage = (searchParams.get("stage") as PipelineStageKey) || "all";
  const [query, setQuery] = useState("");

  const jobsQuery = useJobsQuery(clientSlug, previewState !== "loading" && previewState !== "error");

  const jobs = previewState === "empty" ? [] : (jobsQuery.data ?? []);

  const counts = useMemo(() => {
    const map: Record<PipelineStageKey, number> = {
      all: jobs.length,
      draft: 0,
      vo_review: 0,
      contact_sheet: 0,
      rendering: 0,
      qc_ready: 0,
      approved: 0,
      error: 0,
    };
    for (const j of jobs) {
      map[classifyJobPipelineStage(j)] += 1;
    }
    return map;
  }, [jobs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs.filter((job) => {
      const stage = classifyJobPipelineStage(job);
      if (activeStage !== "all" && stage !== activeStage) return false;
      if (!q) return true;
      const hook = job.spec?.hook?.text ?? "";
      return job.jobId.toLowerCase().includes(q) || hook.toLowerCase().includes(q);
    });
  }, [jobs, activeStage, query]);

  const setStageFilter = (stage: PipelineStageKey) => {
    const next = new URLSearchParams(searchParams);
    if (stage === "all") next.delete("stage");
    else next.set("stage", stage);
    setSearchParams(next, { replace: true });
  };

  const openProject = (jobId: string, preferredStage?: string) => {
    const qs = preferredStage ? `?stage=${preferredStage}` : "";
    navigate(`/w/${encodeURIComponent(clientSlug)}/projects/${encodeURIComponent(jobId)}${qs}`);
  };

  const isLoading = previewState === "loading" || jobsQuery.isLoading;
  const isError = previewState === "error" || jobsQuery.isError;
  const kpiUnavailable = isLoading || isError;
  const lastSyncLabel = jobsQuery.dataUpdatedAt
    ? new Date(jobsQuery.dataUpdatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : null;
  const errorMeta = isError
    ? lastSyncLabel
      ? t(`Sync gagal (${lastSyncLabel})`, `Sync failed (${lastSyncLabel})`)
      : t("Data belum tersinkron", "Not synced")
    : undefined;

  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 px-4 py-4 md:px-6 md:py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold tracking-tight text-text">Projects</h1>
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            onClick={() => navigate(`/w/${encodeURIComponent(clientSlug)}/library`)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t("Auto-Draft dari Library", "Auto-Draft from Library")}</span>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <KpiCard
          label={t("Total Project", "Total Projects")}
          value={kpiUnavailable ? "-" : counts.all}
          meta={errorMeta}
          active={activeStage === "all"}
          onClick={() => setStageFilter("all")}
        />
        <KpiCard
          label={t("Menunggu Gate", "Gate Queue")}
          value={kpiUnavailable ? "-" : counts.vo_review + counts.contact_sheet}
          meta={errorMeta ?? `${counts.vo_review} VO, ${counts.contact_sheet} 3D`}
          active={activeStage === "vo_review" || activeStage === "contact_sheet"}
          onClick={() => setStageFilter(counts.vo_review > 0 ? "vo_review" : "contact_sheet")}
        />
        <KpiCard
          label="QC Ready"
          value={kpiUnavailable ? "-" : counts.qc_ready}
          meta={errorMeta}
          active={activeStage === "qc_ready"}
          onClick={() => setStageFilter("qc_ready")}
        />
        <KpiCard
          label="Approved"
          value={kpiUnavailable ? "-" : counts.approved}
          meta={errorMeta}
          active={activeStage === "approved"}
          onClick={() => setStageFilter("approved")}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-surface-2 p-0.5">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStageFilter(tab.key)}
              className={[
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer",
                activeStage === tab.key
                  ? "bg-surface text-text border border-border shadow-xs"
                  : "text-muted hover:text-text border border-transparent",
              ].join(" ")}
            >
              <span>{t(tab.idLabel, tab.enLabel)}</span>
              <span className="text-[10px] text-muted tabular-nums">{counts[tab.key]}</span>
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Cari job atau hook...", "Search job or hook...")}
            aria-label={t("Cari project", "Search projects")}
            className="h-8 w-full rounded-md border border-border-strong bg-surface pl-8 pr-3 text-xs text-text placeholder:text-muted/70"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : isError ? (
        <ErrorState
          message={t("Gagal memuat daftar project. Periksa koneksi atau coba lagi.", "Failed to load projects. Check connection and retry.")}
          onRetry={() => void jobsQuery.refetch()}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={
            jobs.length === 0
              ? t("Belum ada project di workspace ini.", "No projects in this workspace yet.")
              : t("Tidak ada project yang cocok dengan filter.", "No projects match the current filter.")
          }
          action={
            jobs.length === 0 ? (
              <Button
                variant="primary"
                onClick={() => navigate(`/w/${encodeURIComponent(clientSlug)}/library`)}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("Buat Auto-Draft Pertama", "Create First Auto-Draft")}</span>
              </Button>
            ) : (
              <Button
                onClick={() => {
                  setQuery("");
                  setStageFilter("all");
                }}
              >
                {t("Reset filter", "Reset filter")}
              </Button>
            )
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <div className="hidden md:grid grid-cols-[minmax(0,1.6fr)_110px_110px_90px_100px_120px] items-center gap-3 border-b border-border bg-surface-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-muted">
            <span>Project</span>
            <span>Status</span>
            <span>Template</span>
            <span>{t("Durasi", "Duration")}</span>
            <span>3D / Sheet</span>
            <span className="text-right">{t("Aksi", "Action")}</span>
          </div>
          <div className="divide-y divide-border">
            {filtered.map((job) => {
              const stage = classifyJobPipelineStage(job);
              const has3d = Boolean(
                job.spec?.scenes?.some((s) => s.type === "blender-3d" || s.blender),
              );
              const preferredEditorStage =
                stage === "vo_review"
                  ? "vo"
                  : stage === "contact_sheet"
                    ? "3d"
                    : stage === "qc_ready" || stage === "approved" || stage === "error"
                      ? "qc"
                      : "timeline";

              return (
                <div
                  key={job.jobId}
                  onClick={() => openProject(job.jobId, preferredEditorStage)}
                  className="flex flex-col gap-2 px-4 py-2.5 transition-colors hover:bg-surface-2 cursor-pointer md:grid md:grid-cols-[minmax(0,1.6fr)_110px_110px_90px_100px_120px] md:items-center md:gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-bold text-text tabular-nums">
                        {job.jobId}
                      </span>
                      {job.qcReport?.passed ? (
                        <CheckCircle2 size={12} className="shrink-0 text-success" aria-label="QC Pass" />
                      ) : null}
                    </div>
                    <div className="truncate text-[11px] text-muted">
                      {job.spec?.hook?.text || "-"}
                    </div>
                  </div>

                  <div>
                    <Badge tone={getPipelineStageTone(stage)}>
                      {getPipelineStageLabel(stage, lang)}
                    </Badge>
                  </div>

                  <div className="hidden md:flex items-center gap-1.5 text-xs text-muted">
                    <Film size={12} aria-hidden="true" />
                    <span className="truncate">{job.spec?.template ?? "SceneComposer"}</span>
                  </div>

                  <div className="hidden md:block text-xs font-medium text-text tabular-nums">
                    {formatJobDurationSec(job)}
                  </div>

                  <div className="hidden md:block">
                    {has3d ? (
                      <Badge tone={job.hasContactSheet ? "success" : "warn"}>
                        {job.hasContactSheet ? "Sheet Ready" : "3D Pending"}
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted">-</span>
                    )}
                  </div>

                  <div className="flex items-center justify-end" onClick={(e) => e.stopPropagation()}>
                    <Button
                      size="sm"
                      variant={stage === "vo_review" || stage === "contact_sheet" ? "primary" : "default"}
                      onClick={() => openProject(job.jobId, preferredEditorStage)}
                    >
                      <Clapperboard size={12} aria-hidden="true" />
                      <span>{t("Buka", "Open")}</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
