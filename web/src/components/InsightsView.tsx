import React, { useMemo } from "react";
import { useSearchParams } from "react-router";
import { AlertTriangle, BarChart3, Camera, Lock, RefreshCw, TrendingUp } from "lucide-react";
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, cn } from "../design-system/primitives";
import { InsightsBarChart, type InsightsBarDatum } from "../features/insights/InsightsBarChart";
import { InsightsPatternList, confidenceTone, formatPatternLabel } from "../features/insights/InsightsPatternList";
import { pickStudioText, type StudioUiLang } from "../host-context";
import {
  useAgencyPlaybookQuery,
  useCoverageGapsQuery,
  useInsightsQuery,
  useSyncPerformanceMutation,
} from "../queries/insights-queries";
import type { StudioCapabilities } from "../types";

interface InsightsViewProps {
  lang?: StudioUiLang;
  clientSlug: string;
  isSuperAdmin: boolean;
  capabilities: StudioCapabilities;
  onNotify: (msg: string, tone?: "info" | "success" | "warn" | "danger") => void;
}

const VALID_WINDOWS = [7, 30, 90] as const;

function parseWindowDays(raw: string | null): 7 | 30 | 90 {
  const num = Number.parseInt(raw ?? "", 10);
  if (num === 7 || num === 30 || num === 90) return num;
  return 90;
}

export const InsightsView: React.FC<InsightsViewProps> = ({
  lang = "id",
  clientSlug,
  isSuperAdmin,
  capabilities,
  onNotify,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const [searchParams, setSearchParams] = useSearchParams();
  const windowDays = parseWindowDays(searchParams.get("days"));

  const setWindowDays = (nextDays: 7 | 30 | 90) => {
    const next = new URLSearchParams(searchParams);
    next.set("days", String(nextDays));
    setSearchParams(next, { replace: true });
  };

  const insightsQuery = useInsightsQuery(clientSlug, windowDays, Boolean(clientSlug));
  const gapsQuery = useCoverageGapsQuery(clientSlug, Boolean(clientSlug));
  const playbookQuery = useAgencyPlaybookQuery(windowDays, Boolean(clientSlug) && isSuperAdmin);
  const syncMutation = useSyncPerformanceMutation(clientSlug, windowDays);

  const insights = insightsQuery.data ?? null;
  const gaps = gapsQuery.data ?? null;
  const playbook = playbookQuery.data ?? null;

  const hookChartItems: InsightsBarDatum[] = useMemo(
    () =>
      (insights?.byHookPattern ?? []).map((p) => ({
        key: p.key,
        label: formatPatternLabel(p.key),
        avgRelativeScore: p.avgRelativeScore,
        sampleSize: p.sampleSize,
        winRatePct: p.winRatePct,
        confidence: p.confidence,
      })),
    [insights?.byHookPattern],
  );

  const formatAndVisualItems: InsightsBarDatum[] = useMemo(() => {
    const fmt = (insights?.byFormat ?? []).map((f) => ({
      key: `fmt-${f.key}`,
      label: `${formatPatternLabel(f.key)} (Format)`,
      avgRelativeScore: f.avgRelativeScore,
      sampleSize: f.sampleSize,
      winRatePct: f.winRatePct,
      confidence: f.confidence,
    }));
    const vis = (insights?.byVisualHook ?? []).map((v) => ({
      key: `vis-${v.key}`,
      label: `${formatPatternLabel(v.key)} (Visual)`,
      avgRelativeScore: v.avgRelativeScore,
      sampleSize: v.sampleSize,
      winRatePct: v.winRatePct,
      confidence: v.confidence,
    }));
    return [...fmt, ...vis].sort((a, b) => b.avgRelativeScore - a.avgRelativeScore);
  }, [insights?.byFormat, insights?.byVisualHook]);

  const hasLowSample = useMemo(() => {
    if (!insights) return false;
    return [...insights.byHookPattern, ...insights.byFormat, ...insights.byVisualHook].some(
      (item) => item.sampleSize < insights.sampleGuardrailThreshold,
    );
  }, [insights]);

  const handleSync = async () => {
    if (!clientSlug || !capabilities.canManageMediaLibrary) return;
    try {
      await syncMutation.mutateAsync();
      onNotify(
        t(`Performa ${windowDays} hari berhasil disinkronkan.`, `${windowDays}-day performance synced successfully.`),
        "success",
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? `${t("Sync performa gagal", "Performance sync failed")}: ${err.message}`
          : t("Sync performa gagal.", "Performance sync failed."),
        "danger",
      );
    }
  };

  const isLoading = insightsQuery.isLoading || gapsQuery.isLoading;
  const isError = insightsQuery.isError || gapsQuery.isError;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-lg font-bold tracking-tight text-text">
            {t("Creative Insights & Shot-List", "Creative Insights & Shot-List")}
          </h1>
          {insights ? (
            <Badge tone="neutral" className="tabular-nums">
              {insights.windowDays} {t("Hari", "Days")} | {insights.totalEvaluatedItems} {t("Konten", "Items")}
            </Badge>
          ) : null}
          {hasLowSample ? <Badge tone="warn">{t("Observasi Awal", "Early Observation")}</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t("Rentang waktu insights", "Insights time window")}
            className="inline-flex items-center rounded-md border border-border-strong bg-surface p-0.5"
          >
            {VALID_WINDOWS.map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={windowDays === d}
                onClick={() => setWindowDays(d)}
                className={cn(
                  "h-7 rounded px-2.5 text-xs font-semibold tabular-nums transition-colors cursor-pointer",
                  windowDays === d ? "bg-primary text-primary-fg" : "text-muted hover:text-text",
                )}
              >
                {d}d
              </button>
            ))}
          </div>
          {capabilities.canManageMediaLibrary ? (
            <Button variant="primary" size="md" onClick={() => void handleSync()} disabled={syncMutation.isPending || !clientSlug}>
              <RefreshCw size={13} aria-hidden="true" className={cn(syncMutation.isPending && "animate-spin")} />
              <span>
                {syncMutation.isPending
                  ? t("Menyinkronkan...", "Syncing...")
                  : t(`Sync Performa ${windowDays} Hari`, `Sync ${windowDays}-Day Performance`)}
              </span>
            </Button>
          ) : null}
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-72 w-full" />
          <Skeleton className="h-72 w-full" />
          <Skeleton className="h-44 w-full lg:col-span-2" />
        </div>
      ) : isError ? (
        <ErrorState
          message={t("Gagal memuat data insights atau coverage gaps.", "Failed to load insights or coverage gaps data.")}
          onRetry={() => {
            void insightsQuery.refetch();
            void gapsQuery.refetch();
            if (isSuperAdmin) void playbookQuery.refetch();
          }}
          retryLabel={t("Coba lagi", "Retry")}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="flex flex-col gap-3 p-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <TrendingUp size={15} className="text-primary" aria-hidden="true" />
              <h2 className="text-sm font-bold text-text">{t(`Pola Hook ${windowDays} Hari`, `${windowDays}-Day Hook Patterns`)}</h2>
            </div>
            {hookChartItems.length === 0 ? (
              <EmptyState title={t("Belum ada metrik pola hook untuk rentang waktu ini.", "No hook pattern metrics for this time window yet.")} />
            ) : (
              <>
                <InsightsBarChart
                  items={hookChartItems}
                  lang={lang}
                  ariaLabel={t("Grafik skor relatif pola hook terhadap baseline 1.0x", "Bar chart of hook pattern relative scores against 1.0x baseline")}
                />
                <InsightsPatternList items={hookChartItems} lang={lang} />
              </>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <BarChart3 size={15} className="text-primary" aria-hidden="true" />
              <h2 className="text-sm font-bold text-text">{t("Format & Visual Pembuka", "Formats & Opening Visuals")}</h2>
            </div>
            {formatAndVisualItems.length === 0 ? (
              <EmptyState title={t("Belum ada data perbandingan format atau visual.", "No format or visual comparison data yet.")} />
            ) : (
              <>
                <InsightsBarChart
                  items={formatAndVisualItems}
                  lang={lang}
                  ariaLabel={t("Grafik perbandingan skor relatif format dan visual pembuka terhadap baseline 1.0x", "Bar chart comparing format and opening visual relative scores against 1.0x baseline")}
                />
                <InsightsPatternList items={formatAndVisualItems} lang={lang} />
              </>
            )}
          </Card>

          <Card className="flex flex-col gap-3 p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
              <div className="flex items-center gap-2">
                <Camera size={15} className="text-primary" aria-hidden="true" />
                <h2 className="text-sm font-bold text-text">{t("Coverage Gaps & Shot-List Bulanan", "Coverage Gaps & Monthly Shot-List")}</h2>
              </div>
              {gaps ? (
                <Badge tone="neutral" className="tabular-nums">
                  {gaps.freshUnusedAssets} {t("Aset Fresh", "Fresh Assets")} / {gaps.indexedActiveAssets} {t("Aktif", "Active")}
                </Badge>
              ) : null}
            </div>
            {!gaps || gaps.gaps.length === 0 ? (
              <EmptyState title={t("Belum ada data inventaris footage.", "No footage inventory data yet.")} />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {gaps.gaps.map((g) => (
                  <div key={g.category} className="flex flex-col gap-1.5 rounded-md border border-border bg-surface-2 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-text">{g.label}</span>
                      <Badge tone={g.severity === "ok" ? "success" : g.severity === "critical" ? "danger" : "warn"} className="tabular-nums">
                        {g.freshAvailable}/{g.targetMonthly}
                      </Badge>
                    </div>
                    {g.deficit > 0 ? (
                      <div className="flex items-start gap-1.5 text-[11px] text-muted">
                        <AlertTriangle size={12} className={cn("mt-0.5 shrink-0", g.severity === "critical" ? "text-danger" : "text-warn")} aria-hidden="true" />
                        <span>{t("Kurang", "Short by")} {g.deficit}: {g.shotListAction}</span>
                      </div>
                    ) : (
                      <div className="text-[11px] font-medium text-success">
                        {t("Stok aset fresh memenuhi target bulanan.", "Fresh asset supply meets the monthly target.")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {isSuperAdmin ? (
            <Card className="flex flex-col gap-3 p-4 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                <div className="flex items-center gap-2">
                  <Lock size={15} className="text-primary" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-text">{t("Agency Playbook (Anonim Internal)", "Agency Playbook (Internal Anonymous)")}</h2>
                </div>
                {playbook ? (
                  <Badge tone="neutral" className="tabular-nums">
                    {playbook.totalSamples} {t("Sampel", "Samples")} | {playbook.contributingClients} {t("Klien", "Clients")}
                  </Badge>
                ) : null}
              </div>
              {playbookQuery.isLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : playbookQuery.isError ? (
                <ErrorState message={t("Gagal memuat Agency Playbook.", "Failed to load Agency Playbook.")} onRetry={() => void playbookQuery.refetch()} retryLabel={t("Coba lagi", "Retry")} />
              ) : !playbook || playbook.byHookPattern.length === 0 ? (
                <EmptyState title={t(`Belum ada pola lintas klien dalam ${windowDays} hari terakhir.`, `No cross-client patterns in the last ${windowDays} days.`)} />
              ) : (
                <div className="flex flex-col divide-y divide-border">
                  {playbook.byHookPattern.map((p) => (
                    <div key={p.pattern} className="flex items-center justify-between gap-2 py-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-semibold text-text">{formatPatternLabel(p.pattern)}</span>
                        <span className="ml-2 text-[11px] text-muted tabular-nums">
                          n={p.sampleSize} | {p.clientCount} {t("klien", "clients")} | Win {p.winRatePct}%
                        </span>
                      </div>
                      <Badge tone={confidenceTone(p.confidence)} className="tabular-nums">
                        {p.avgRelativeScore.toFixed(2)}x
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          ) : null}
        </div>
      )}
    </section>
  );
};
