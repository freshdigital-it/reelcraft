import React from "react";
import { Badge } from "../../design-system/primitives";
import { pickStudioText, type StudioUiLang } from "../../host-context";
import type { InsightsBarDatum } from "./InsightsBarChart";

export const PATTERN_LABELS: Record<string, string> = {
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

export function formatPatternLabel(key: string): string {
  return PATTERN_LABELS[key] ?? key.replace(/_/g, " ");
}

export function confidenceTone(conf: string): "success" | "danger" | "warn" | "neutral" {
  if (conf === "winning_pattern") return "success";
  if (conf === "underperforming") return "danger";
  if (conf === "early_observation") return "warn";
  return "neutral";
}

export function formatConfidenceLabel(conf: string, lang: StudioUiLang): string {
  if (conf === "winning_pattern") return "Winning Pattern";
  if (conf === "early_observation") return pickStudioText(lang, "Observasi Awal", "Early Observation");
  if (conf === "underperforming") return pickStudioText(lang, "Di Bawah Median", "Below Median");
  return "Baseline";
}

export const InsightsPatternList: React.FC<{
  items: InsightsBarDatum[];
  lang: StudioUiLang;
}> = ({ items, lang }) => (
  <div className="flex flex-col divide-y divide-border border-t border-border">
    {items.map((item) => (
      <div key={item.key} className="flex items-center justify-between gap-2 py-2 text-xs">
        <div className="min-w-0">
          <div className="truncate font-semibold text-text">{item.label}</div>
          <div className="text-[11px] text-muted tabular-nums">
            n={item.sampleSize} | Win {item.winRatePct}%
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-bold text-text tabular-nums">
            {item.avgRelativeScore.toFixed(2)}x
          </span>
          <Badge tone={confidenceTone(item.confidence)}>
            {formatConfidenceLabel(item.confidence, lang)}
          </Badge>
        </div>
      </div>
    ))}
  </div>
);
