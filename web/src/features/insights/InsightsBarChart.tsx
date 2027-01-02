import React, { useEffect, useRef, useState } from "react";
import { BarChart } from "echarts/charts";
import { GridComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { init, use, type ECharts, type EChartsCoreOption } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { pickStudioText, type StudioUiLang } from "../../host-context";

use([BarChart, GridComponent, TooltipComponent, MarkLineComponent, CanvasRenderer]);

export interface InsightsBarDatum {
  key: string;
  label: string;
  avgRelativeScore: number;
  sampleSize: number;
  winRatePct: number;
  confidence: string;
}

export interface InsightsBarChartProps {
  items: InsightsBarDatum[];
  ariaLabel: string;
  lang: StudioUiLang;
}

interface ChartThemeTokens {
  primary: string;
  text: string;
  muted: string;
  border: string;
  success: string;
  warn: string;
  danger: string;
  surface: string;
}

function resolveCssColorToRgb(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || typeof document === "undefined") return trimmed;
  const probe = document.createElement("span");
  probe.style.color = trimmed;
  probe.style.position = "absolute";
  probe.style.pointerEvents = "none";
  probe.style.opacity = "0";
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color.trim();
  document.body.removeChild(probe);
  return resolved || trimmed;
}

function readThemeTokens(): ChartThemeTokens {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string) => resolveCssColorToRgb(styles.getPropertyValue(name));
  return {
    primary: read("--primary"),
    text: read("--text"),
    muted: read("--muted"),
    border: read("--border"),
    success: read("--success"),
    warn: read("--warn"),
    danger: read("--danger"),
    surface: read("--surface"),
  };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function confidenceLabel(confidence: string, lang: StudioUiLang): string {
  if (confidence === "winning_pattern") return "Winning Pattern";
  if (confidence === "early_observation") return pickStudioText(lang, "Observasi Awal", "Early Observation");
  if (confidence === "underperforming") return pickStudioText(lang, "Di Bawah Median", "Below Median");
  return "Baseline";
}

function barColor(confidence: string, tokens: ChartThemeTokens): string {
  if (confidence === "winning_pattern") return tokens.success;
  if (confidence === "underperforming") return tokens.danger;
  if (confidence === "early_observation") return tokens.warn;
  return tokens.primary;
}

export const InsightsBarChart: React.FC<InsightsBarChartProps> = ({
  items,
  ariaLabel,
  lang,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ECharts | null>(null);
  const [themeRevision, setThemeRevision] = useState(0);

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setThemeRevision((rev) => rev + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = init(el, undefined, { renderer: "canvas" });
    chartRef.current = chart;

    const resizeObserver = new ResizeObserver(() => {
      chart.resize();
    });
    resizeObserver.observe(el);

    return () => {
      resizeObserver.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const tokens = readThemeTokens();
    const ordered = [...items].reverse();
    const maxScore = ordered.reduce((acc, item) => Math.max(acc, item.avgRelativeScore), 1);
    const xMax = Math.max(1.5, Math.ceil((maxScore + 0.25) * 4) / 4);

    const option: EChartsCoreOption = {
      animationDuration: 240,
      grid: {
        top: 22,
        right: 28,
        bottom: 26,
        left: 12,
        containLabel: true,
      },
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: tokens.surface,
        borderColor: tokens.border,
        borderWidth: 1,
        textStyle: {
          color: tokens.text,
          fontSize: 12,
        },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const first = list[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const row = ordered[idx];
          if (!row) return "";
          const winLbl = escapeHtml(pickStudioText(lang, "Win rate", "Win rate"));
          const sampleLbl = escapeHtml(pickStudioText(lang, "Sampel", "Samples"));
          const scoreText = Number.isFinite(row.avgRelativeScore)
            ? `${row.avgRelativeScore.toFixed(2)}x`
            : "-";
          const sampleText = escapeHtml(String(row.sampleSize));
          const winText = escapeHtml(String(row.winRatePct));
          return [
            `<div style="font-variant-numeric:tabular-nums;">`,
            `<div style="font-weight:700;margin-bottom:4px;">${escapeHtml(row.label)}</div>`,
            `<div>Score: <strong>${escapeHtml(scoreText)}</strong></div>`,
            `<div>${sampleLbl}: <strong>n=${sampleText}</strong> | ${winLbl}: <strong>${winText}%</strong></div>`,
            `<div style="opacity:0.8;margin-top:2px;">${escapeHtml(confidenceLabel(row.confidence, lang))}</div>`,
            `</div>`,
          ].join("");
        },
      },
      xAxis: {
        type: "value",
        min: 0,
        max: xMax,
        axisLine: { lineStyle: { color: tokens.border } },
        splitLine: { lineStyle: { color: tokens.border, type: "dotted" } },
        axisLabel: {
          color: tokens.muted,
          fontSize: 11,
          formatter: (val: number) => `${val.toFixed(1)}x`,
        },
      },
      yAxis: {
        type: "category",
        data: ordered.map((item) => item.label),
        axisLine: { lineStyle: { color: tokens.border } },
        axisTick: { show: false },
        axisLabel: {
          color: tokens.text,
          fontSize: 11,
          width: 148,
          overflow: "truncate",
        },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 20,
          data: ordered.map((item) => ({
            value: item.avgRelativeScore,
            itemStyle: {
              color: barColor(item.confidence, tokens),
              borderRadius: [0, 4, 4, 0],
            },
          })),
          label: {
            show: true,
            position: "right",
            color: tokens.text,
            fontSize: 11,
            fontWeight: 600,
            formatter: (param: { value?: unknown }) =>
              typeof param.value === "number" ? `${param.value.toFixed(2)}x` : "-",
          },
          markLine: {
            symbol: "none",
            silent: true,
            lineStyle: {
              color: tokens.muted,
              type: "dashed",
              width: 1.25,
            },
            label: {
              show: true,
              position: "end",
              formatter: "1.0x",
              color: tokens.muted,
              fontSize: 10,
            },
            data: [{ xAxis: 1 }],
          },
        },
      ],
    };

    chart.setOption(option, true);
  }, [items, lang, themeRevision]);

  const heightClass = items.length >= 6 ? "h-72" : items.length >= 4 ? "h-60" : "h-48";

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      className={`w-full ${heightClass}`}
    />
  );
};
