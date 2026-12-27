import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, BarChart3, Camera, Lock, RefreshCw, TrendingUp } from "lucide-react";
import { studioFetch } from "../api-base";
import { pickStudioText, type StudioUiLang } from "../host-context";
import type {
  AgencyPlaybookSummary,
  CoverageGapSummary,
  CreativeInsightsSummary,
  StudioCapabilities,
} from "../types";

interface InsightsViewProps {
  lang?: StudioUiLang;
  clientSlug: string;
  isSuperAdmin: boolean;
  capabilities: StudioCapabilities;
  onNotify: (msg: string) => void;
}

const PATTERN_LABELS: Record<string, string> = {
  numeric_proof: "Numeric Proof",
  before_after: "Before / After",
  asmr_direct: "ASMR Direct",
  problem_question: "Problem Question",
  myth_bust: "Myth Bust",
  general: "General",
  close_up_action: "Close-Up Action",
  wide_reveal: "Wide Reveal",
  split_comparison: "Split Comparison",
  text_card: "Text Card",
  car_hero: "Hero Product",
  photo_hero: "Photo Hero",
  reels: "Reels",
  meta_ad: "Meta Ads",
  carousel: "Carousel",
  feed: "Feed",
  story_video: "Story Video",
  story_graphic: "Story Graphic",
};

function formatPatternLabel(key: string): string {
  return PATTERN_LABELS[key] ?? key.replace(/_/g, " ");
}

function formatConfidenceLabel(conf: string, lang: StudioUiLang): string {
  if (conf === "winning_pattern") return "Winning Pattern";
  if (conf === "early_observation") return pickStudioText(lang, "Observasi Awal", "Early Observation");
  if (conf === "underperforming") return pickStudioText(lang, "Di Bawah Median", "Below Median");
  return "Baseline";
}

export const InsightsView: React.FC<InsightsViewProps> = ({
  lang = "id",
  clientSlug,
  isSuperAdmin,
  capabilities,
  onNotify,
}) => {
  const t = (idText: string, enText: string) => pickStudioText(lang, idText, enText);
  const [insights, setInsights] = useState<CreativeInsightsSummary | null>(null);
  const [gaps, setGaps] = useState<CoverageGapSummary | null>(null);
  const [playbook, setPlaybook] = useState<AgencyPlaybookSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const loadAll = useCallback(async () => {
    if (!clientSlug) return;
    setLoading(true);
    try {
      const [insRes, gapRes] = await Promise.all([
        studioFetch(`/api/insights/${encodeURIComponent(clientSlug)}?days=90`),
        studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/coverage-gaps`),
      ]);
      if (insRes.ok) setInsights((await insRes.json()) as CreativeInsightsSummary);
      if (gapRes.ok) setGaps((await gapRes.json()) as CoverageGapSummary);

      if (isSuperAdmin) {
        const pbRes = await studioFetch("/api/agency/playbook?days=90");
        if (pbRes.ok) setPlaybook((await pbRes.json()) as AgencyPlaybookSummary);
      }
    } finally {
      setLoading(false);
    }
  }, [clientSlug, isSuperAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const syncPerformance = async () => {
    if (!clientSlug || !capabilities.canManageMediaLibrary) return;
    setSyncing(true);
    try {
      const r = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/sync-performance?days=90`,
        { method: "POST" },
      );
      if (!r.ok) {
        onNotify(`Sync performa gagal (HTTP ${r.status})`);
      } else {
        onNotify("Performa 90 hari berhasil disinkronkan");
        void loadAll();
      }
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className="page-view">
      <div className="page-toolbar">
        <div className="toolbar-group">
          <h1 className="page-title">Creative Insights & Shot-List</h1>
          {insights ? (
            <span className="pill tabular">
              {insights.windowDays} {t("Hari", "Days")} · {insights.totalEvaluatedItems}{" "}
              {t("Konten", "Items")}
            </span>
          ) : null}
        </div>
        <div className="toolbar-group">
          {capabilities.canManageMediaLibrary ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={syncPerformance}
              disabled={syncing || !clientSlug}
            >
              <RefreshCw size={13} aria-hidden="true" />{" "}
              {syncing
                ? t("Menyinkronkan...", "Syncing...")
                : t("Sync Performa 90 Hari", "Sync 90-Day Performance")}
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="empty-state">
          {t("Memuat data atribusi kreatif...", "Loading creative attribution data...")}
        </div>
      ) : (
        <div className="insights-grid">
          <div className="insight-card">
            <div className="card-head">
              <TrendingUp size={15} style={{ color: "var(--primary)" }} aria-hidden="true" />
              <h2>{t("Pola Hook 90 Hari", "90-Day Hook Patterns")}</h2>
            </div>
            {!insights || insights.byHookPattern.length === 0 ? (
              <div className="muted-empty">
                {t(
                  "Belum ada metrik atribusi. Klik Sync Performa untuk menarik data dari Reporting.",
                  "No attribution metrics yet. Click Sync Performance to pull data from Reporting.",
                )}
              </div>
            ) : (
              <div className="metric-list">
                {insights.byHookPattern.map((p) => (
                  <div key={p.key} className="metric-row">
                    <div>
                      <div style={{ fontWeight: 700 }}>{formatPatternLabel(p.key)}</div>
                      <div className="tabular" style={{ fontSize: 11.5, color: "var(--muted)" }}>
                        n={p.sampleSize} · Win rate {p.winRatePct}%
                      </div>
                    </div>
                    <div className="toolbar-group">
                      <span className="tabular" style={{ fontWeight: 700 }}>
                        {p.avgRelativeScore}x
                      </span>
                      <span
                        className={`pill ${
                          p.confidence === "winning_pattern"
                            ? "pill-pass"
                            : p.confidence === "underperforming"
                              ? "pill-fail"
                              : "pill-hold"
                        }`}
                      >
                        {formatConfidenceLabel(p.confidence, lang)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="insight-card">
            <div className="card-head">
              <BarChart3 size={15} style={{ color: "var(--primary)" }} aria-hidden="true" />
              <h2>{t("Format & Visual Pembuka", "Formats & Opening Visuals")}</h2>
            </div>
            {!insights || (insights.byFormat.length === 0 && insights.byVisualHook.length === 0) ? (
              <div className="muted-empty">
                {t("Belum ada data perbandingan format.", "No format comparison data yet.")}
              </div>
            ) : (
              <div className="metric-list">
                {insights.byFormat.map((f) => (
                  <div key={`fmt-${f.key}`} className="metric-row">
                    <span style={{ fontWeight: 600 }}>{formatPatternLabel(f.key)}</span>
                    <span className="pill tabular">
                      {f.avgRelativeScore}x (n={f.sampleSize})
                    </span>
                  </div>
                ))}
                {insights.byVisualHook.map((v) => (
                  <div key={`vis-${v.key}`} className="metric-row">
                    <span>Visual: {formatPatternLabel(v.key)}</span>
                    <span className="pill tabular">
                      {v.avgRelativeScore}x (n={v.sampleSize})
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="insight-card span-2">
            <div className="card-head">
              <Camera size={15} style={{ color: "var(--primary)" }} aria-hidden="true" />
              <h2>{t("Coverage Gap & Shot-List Bulanan", "Coverage Gaps & Monthly Shot-List")}</h2>
              {gaps ? (
                <span className="pill tabular" style={{ marginLeft: "auto" }}>
                  {gaps.freshUnusedAssets} {t("Aset Fresh", "Fresh Assets")} / {gaps.indexedActiveAssets}{" "}
                  {t("Aktif", "Active")}
                </span>
              ) : null}
            </div>
            {!gaps ? (
              <div className="muted-empty">
                {t("Belum ada data inventaris footage.", "No footage inventory data yet.")}
              </div>
            ) : (
              <div className="gap-grid">
                {gaps.gaps.map((g) => (
                  <div key={g.category} className="gap-item">
                    <div className="toolbar-group" style={{ justifyContent: "space-between", width: "100%" }}>
                      <span style={{ fontWeight: 700 }}>{g.label}</span>
                      <span
                        className={`pill ${
                          g.severity === "ok"
                            ? "pill-pass"
                            : g.severity === "critical"
                              ? "pill-fail"
                              : "pill-hold"
                        }`}
                      >
                        {g.freshAvailable}/{g.targetMonthly}
                      </span>
                    </div>
                    {g.deficit > 0 ? (
                      <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                        <AlertTriangle
                          size={12}
                          color={g.severity === "critical" ? "var(--danger)" : "var(--warn)"}
                          style={{ verticalAlign: "-2px", marginRight: 4 }}
                          aria-hidden="true"
                        />
                        Kurang {g.deficit}: {g.shotListAction}
                      </div>
                    ) : (
                      <div style={{ fontSize: 12, color: "var(--success)", marginTop: 4 }}>
                        Stok aset fresh memenuhi target bulanan.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {isSuperAdmin && playbook ? (
            <div className="insight-card span-2">
              <div className="card-head">
                <Lock size={15} style={{ color: "var(--primary)" }} aria-hidden="true" />
                <h2>Agency Playbook (Anonim Internal)</h2>
                <span className="pill tabular" style={{ marginLeft: "auto" }}>
                  {playbook.totalSamples} Sampel · {playbook.contributingClients} Klien
                </span>
              </div>
              {playbook.byHookPattern.length === 0 ? (
                <div className="muted-empty">Belum ada pola lintas klien dalam 90 hari terakhir.</div>
              ) : (
                <div className="metric-list">
                  {playbook.byHookPattern.map((p) => (
                    <div key={p.pattern} className="metric-row">
                      <div>
                        <span style={{ fontWeight: 700 }}>{formatPatternLabel(p.pattern)}</span>
                        <span className="tabular" style={{ marginLeft: 8, fontSize: 11.5, color: "var(--muted)" }}>
                          n={p.sampleSize} · {p.clientCount} klien · Win {p.winRatePct}%
                        </span>
                      </div>
                      <span
                        className={`pill tabular ${
                          p.confidence === "winning_pattern"
                            ? "pill-pass"
                            : p.confidence === "underperforming"
                              ? "pill-fail"
                              : "pill-hold"
                        }`}
                      >
                        {p.avgRelativeScore}x
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
};
