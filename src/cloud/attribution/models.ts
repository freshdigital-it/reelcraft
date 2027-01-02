export type HookPattern =
  | "problem_question"
  | "numeric_proof"
  | "before_after"
  | "myth_bust"
  | "asmr_direct"
  | "general";

export interface ReportingCreativeMetricRow {
  creativeId?: string;
  contentTaskId?: string | null;
  channel: "instagram_organic" | "facebook_organic" | "meta_ads";
  metricDate?: string | null;
  contentFormat?: string;
  publishedAt?: string | null;
  caption?: string | null;
  views?: number | null;
  reach?: number | null;
  saves?: number | null;
  shares?: number | null;
  comments?: number | null;
  engagementRate?: number | null;
  ctr?: number | null;
  hookRate3s?: number | null;
  spendIdr?: number | null;
  leads?: number | null;
  cplIdr?: number | null;
  roas?: number | null;
}

export interface ScoredCreativeMetric extends ReportingCreativeMetricRow {
  resolvedCreativeId: string;
  rawScore: number | null;
  relativeScore: number | null;
  tier: "winning" | "average" | "weak" | "insufficient_data";
}

export interface PatternInsightRow {
  key: string;
  sampleSize: number;
  winCount: number;
  winRatePct: number;
  avgRelativeScore: number;
  confidence: "winning_pattern" | "baseline" | "underperforming" | "early_observation";
}
