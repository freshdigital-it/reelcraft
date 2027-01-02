export type {
  HookPattern,
  PatternInsightRow,
  ReportingCreativeMetricRow,
  ScoredCreativeMetric,
} from "./attribution/models.js";
export {
  classifyHookPattern,
  computeClientPerformanceTiers,
  extractCreativeDnaFromSpec,
} from "./attribution/rules.js";
export {
  recordJobUsageAndCreativeDna,
  upsertCreativeDna,
} from "./attribution/handler.js";
export {
  ingestClientPerformanceRows,
  syncClientPerformance,
} from "./attribution/sync.js";
export {
  getAgencyPlaybook,
  getClientCreativeInsights,
} from "./attribution/query.js";
