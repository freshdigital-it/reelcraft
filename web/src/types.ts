import type { BrandKit, RenderTarget, SceneSpec, SubtitleChunk, VideoSpec } from "../../src/types";

export interface RenderState {
  status: "idle" | "queued" | "rendering" | "waiting_for_runner" | "done" | "error";
  provider?: "cloudflare" | "local-mac" | "runpod" | null;
  tier?: "light" | "heavy" | null;
  holdReason?: string | null;
  logs: string[];
  error?: string;
  updatedAt: string;
}

export interface RunnerAvailability {
  localMacOnline: boolean;
  localMacRunnerId?: string;
  localMacLastHeartbeatAt?: string;
  runpodConfigured: boolean;
}

export interface QcReport {
  file: string;
  durationSec: number;
  sizeMiB: number;
  integratedLufs: number;
  truePeakDb: number;
  passed: boolean;
  reasons: string[];
}

export interface JobSummary {
  jobId: string;
  spec: VideoSpec | null;
  qcReport: QcReport | null;
  approved: boolean;
  reportingMediaId?: string | null;
  hasMp4: boolean;
  hasContactSheet: boolean;
  renderState: RenderState;
}

export interface JobDetail {
  jobId: string;
  spec: VideoSpec;
  brand: BrandKit;
  scenes: SceneSpec[];
  chunks: SubtitleChunk[];
  sceneMediaMap: Record<string, { primary?: string; secondary?: string }>;
  overlayMediaMap: Record<string, string>;
  logoSrc: string;
  outroBgSrc: string;
  voAudioSrc?: string;
  qcReport: QcReport | null;
  approved: boolean;
  reportingMediaId?: string | null;
  mp4Url: string | null;
  contactSheetUrl: string | null;
  runnerAvailability?: RunnerAvailability;
  workload?: {
    tier: "light" | "heavy";
    requiresBlender: boolean;
    reasons: string[];
  };
  renderState: RenderState;
}

export type { RenderTarget };

export interface StockResult {
  id: string;
  provider: "pexels" | "pixabay";
  kind: "photo" | "video" | "audio";
  title: string;
  previewUrl: string;
  downloadUrl: string;
  durationSec?: number;
  license: string;
}

export interface LocalMediaItem {
  name: string;
  isDir: boolean;
  isMedia: boolean;
  path: string;
  relPath: string;
}

export interface StudioCapabilities {
  canUseReelcraftStudio: boolean;
  canManageMediaLibrary: boolean;
  canOverrideCloudGpu: boolean;
  canApproveMedia: boolean;
}

export interface StudioSessionMe {
  authenticated: boolean;
  kind: string;
  identity: string;
  userId?: string | null;
  displayName?: string | null;
  tenantSlug: string | null;
  workspaceSlug?: string | null;
  isSuperAdmin: boolean;
  isPlatformAdmin?: boolean;
  requires2fa?: boolean;
  totpEnabled?: boolean;
  workspaces?: Array<{ slug: string; role: string }>;
  capabilities: StudioCapabilities;
}

export interface StudioAuthConfig {
  standaloneEnabled: boolean;
  trustedProxyEnabled: boolean;
  googleOAuthEnabled: boolean;
  totpSupported: boolean;
  publicSignupEnabled?: boolean;
}

export interface CatalogAssetItem {
  assetId: string;
  clientSlug: string;
  fileId: string;
  folderPath: string;
  projectCluster: string;
  fileName: string;
  mediaKind: "video" | "photo" | "audio";
  mimeType: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  orientation: string | null;
  audioType: string | null;
  summary: string | null;
  tags: string[];
  defects: string[];
  usableForOutro: boolean;
  usableForFormats: string[];
  proxyUrl: string | null;
  contactSheetUrl: string | null;
  approvedForAds: boolean;
  sensitiveFlag: string | null;
  embargoUntil: string | null;
  curationStatus: "active" | "favorite" | "rejected" | "archived";
  indexStatus: string;
  usedCount: number;
  lastUsedAt: string | null;
  semanticScore?: number;
}

export interface AssetSegmentItem {
  segmentId: string;
  startSec: number;
  endSec: number;
  shotType: string | null;
  description: string;
  qualityScore: number;
  defects: string[];
  usable: boolean;
  usedCount: number;
}

export interface AssetUsageItem {
  usageId: string;
  jobId: string | null;
  contentTaskId: string | null;
  contentFormat: string;
  clipStartSec: number | null;
  clipEndSec: number | null;
  usedAt: string;
}

export interface PatternInsightItem {
  key: string;
  sampleSize: number;
  winCount: number;
  winRatePct: number;
  avgRelativeScore: number;
  confidence: "winning_pattern" | "baseline" | "underperforming" | "early_observation";
}

export interface CreativeInsightsSummary {
  clientSlug: string;
  windowDays: number;
  totalEvaluatedItems: number;
  sampleGuardrailThreshold: number;
  byHookPattern: PatternInsightItem[];
  byVisualHook: PatternInsightItem[];
  byAudioStyle: PatternInsightItem[];
  byFormat: PatternInsightItem[];
  recommendations: string[];
  freshAdsAssets: Array<{
    assetId: string;
    fileId: string;
    fileName: string;
    mediaKind: string;
    projectCluster: string;
    summary: string | null;
    usedCount: number;
    proxyUrl: string | null;
  }>;
}

export interface CoverageGapSummary {
  clientSlug: string;
  indexedActiveAssets: number;
  freshUnusedAssets: number;
  gaps: Array<{
    category: string;
    label: string;
    targetMonthly: number;
    freshAvailable: number;
    totalAvailable: number;
    deficit: number;
    severity: "ok" | "warning" | "critical";
    shotListAction: string;
  }>;
  shotList: Array<{
    category: string;
    label: string;
    needCount: number;
    severity: "ok" | "warning" | "critical";
    action: string;
  }>;
}

export interface AgencyPlaybookSummary {
  scope: string;
  windowDays: number;
  totalSamples: number;
  contributingClients: number;
  byHookPattern: Array<{
    pattern: string;
    sampleSize: number;
    clientCount: number;
    winRatePct: number;
    avgRelativeScore: number;
    confidence: string;
  }>;
  byContentFormat: Array<{
    pattern: string;
    sampleSize: number;
    clientCount: number;
    winRatePct: number;
    avgRelativeScore: number;
    confidence: string;
  }>;
}
