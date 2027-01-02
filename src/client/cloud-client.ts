import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import type {
  AssetCurationPatch,
  AutoDraftRequest,
  BrandKit,
  CreativeDna,
  RenderTarget,
  VideoSpec,
} from "../types.js";

export interface ReelCraftCloudClientConfig {
  baseUrl: string;
  apiToken: string;
}

export class ReelCraftCloudClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;

  constructor(cfg: ReelCraftCloudClientConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
    this.apiToken = cfg.apiToken;
  }

  private async requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
    const resp = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(30_000),
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        ...(init.body && typeof init.body === "string"
          ? { "Content-Type": "application/json" }
          : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await resp.text();
    const parsed = text ? JSON.parse(text) : {};
    if (!resp.ok) {
      throw new Error(
        `ReelCraft Cloud ${init.method ?? "GET"} ${path} failed (${resp.status}): ${JSON.stringify(parsed)}`,
      );
    }
    return parsed as T;
  }

  async downloadToFile(urlPath: string, outPath: string): Promise<string> {
    const fullUrl = urlPath.startsWith("http") ? urlPath : `${this.baseUrl}${urlPath}`;
    const headers: Record<string, string> = {};
    try {
      if (new URL(fullUrl).origin === new URL(this.baseUrl).origin) {
        headers.Authorization = `Bearer ${this.apiToken}`;
      }
    } catch {
      // Do not attach Authorization on malformed URL
    }
    const resp = await fetch(fullUrl, { headers, signal: AbortSignal.timeout(120_000) });
    if (!resp.ok) {
      throw new Error(`Download failed (${resp.status}): ${fullUrl}`);
    }
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, Buffer.from(await resp.arrayBuffer()));
    return outPath;
  }

  health() {
    return this.requestJson<{ ok: boolean; service: string; runners: Record<string, unknown> }>(
      "/api/health",
    );
  }

  listClients() {
    return this.requestJson<{ brands: BrandKit[] }>("/api/clients");
  }

  async uploadBrandLogo(slug: string, logoFilePath: string): Promise<{ r2Ref: string; r2Key: string }> {
    const ext = extname(logoFilePath).replace(/^\./, "") || "png";
    const buf = readFileSync(logoFilePath);
    const resp = await fetch(
      `${this.baseUrl}/api/clients/${encodeURIComponent(slug)}/logo?ext=${encodeURIComponent(ext)}`,
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          "Content-Type": ext === "svg" ? "image/svg+xml" : `image/${ext === "jpg" ? "jpeg" : ext}`,
          "Content-Length": String(buf.byteLength),
        },
        body: buf,
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!resp.ok) {
      throw new Error(`Upload brand logo failed (${resp.status}): ${await resp.text()}`);
    }
    return (await resp.json()) as { r2Ref: string; r2Key: string };
  }

  upsertBrand(brand: BrandKit) {
    return this.requestJson<{ ok: boolean; brand: BrandKit }>(
      `/api/clients/${encodeURIComponent(brand.slug)}`,
      {
        method: "PUT",
        body: JSON.stringify(brand),
      },
    );
  }

  listClientAssets(clientSlug: string, folderId?: string) {
    const qs = new URLSearchParams({ client: clientSlug });
    if (folderId) qs.set("folderId", folderId);
    return this.requestJson<{
      dir: string;
      source: string;
      rootAvailable: boolean;
      items: Array<{
        id: string;
        name: string;
        mimeType: string;
        isDir: boolean;
        isMedia: boolean;
        path: string;
      }>;
    }>(`/api/drive/assets?${qs.toString()}`);
  }

  async inspectAsset(clientSlug: string, fileId: string, outSheetPath?: string, force = false) {
    const res = await this.requestJson<{
      ok: boolean;
      cached: boolean;
      ref: string;
      r2Key: string;
      mediaUrl: string;
      durationSec: number;
      width: number;
      height: number;
      contactSheetUrl: string | null;
    }>("/api/assets/inspect", {
      method: "POST",
      body: JSON.stringify({ client: clientSlug, fileId, force }),
    });
    let savedSheetPath: string | null = null;
    if (outSheetPath && res.contactSheetUrl) {
      savedSheetPath = await this.downloadToFile(res.contactSheetUrl, resolve(outSheetPath));
    }
    return { ...res, savedSheetPath };
  }

  upsertSpec(spec: VideoSpec) {
    return this.requestJson<{
      ok: boolean;
      errors: string[];
      spec: VideoSpec;
      workload: Record<string, unknown>;
    }>(`/api/jobs/${encodeURIComponent(spec.jobId)}/spec`, {
      method: "PUT",
      body: JSON.stringify(spec),
    });
  }

  renderJob(jobId: string, target?: RenderTarget) {
    return this.requestJson<Record<string, unknown>>(
      `/api/jobs/${encodeURIComponent(jobId)}/render`,
      {
        method: "POST",
        body: JSON.stringify(target ? { target } : {}),
      },
    );
  }

  batchRender(jobIds: string[], target?: RenderTarget) {
    return this.requestJson<{
      ok: boolean;
      count: number;
      results: Array<{ jobId: string; status: number; result: unknown }>;
    }>("/api/jobs/batch-render", {
      method: "POST",
      body: JSON.stringify({ jobIds, ...(target ? { target } : {}) }),
    });
  }

  overrideGpu(jobId: string) {
    return this.requestJson<Record<string, unknown>>(
      `/api/jobs/${encodeURIComponent(jobId)}/override-gpu`,
      { method: "POST" },
    );
  }

  getJob(jobId: string) {
    return this.requestJson<{
      jobId: string;
      qcReport: Record<string, unknown> | null;
      approved: boolean;
      reportingMediaId?: string | null;
      mp4Url: string | null;
      contactSheetUrl: string | null;
      renderState: Record<string, unknown>;
    }>(`/api/jobs/${encodeURIComponent(jobId)}`);
  }

  async pullQc(jobId: string, outDir: string) {
    const job = await this.getJob(jobId);
    const dir = resolve(outDir);
    mkdirSync(dir, { recursive: true });
    let qcPath: string | null = null;
    if (job.qcReport) {
      qcPath = resolve(dir, `${jobId}-qc-report.json`);
      writeFileSync(qcPath, JSON.stringify(job.qcReport, null, 2));
    }
    let contactSheetPath: string | null = null;
    if (job.contactSheetUrl) {
      contactSheetPath = await this.downloadToFile(
        job.contactSheetUrl,
        resolve(dir, `${jobId}-contact-sheet.png`),
      );
    }
    return {
      jobId,
      renderState: job.renderState,
      qcReport: job.qcReport,
      qcPath,
      contactSheetPath,
      mp4Url: job.mp4Url,
    };
  }

  approveJob(jobId: string, opts: { note?: string; pushToReporting?: boolean } = {}) {
    return this.requestJson<{ ok: boolean; approved: boolean; reporting: unknown }>(
      `/api/jobs/${encodeURIComponent(jobId)}/approve`,
      {
        method: "POST",
        body: JSON.stringify(opts),
      },
    );
  }

  // --- Phase 2: Media Intelligence, Usage, Curation, Attribution, Planning ---

  getMe() {
    return this.requestJson<{
      authenticated: boolean;
      kind: string;
      identity: string;
      tenantSlug: string | null;
      isSuperAdmin: boolean;
      capabilities: {
        canUseReelcraftStudio: boolean;
        canManageMediaLibrary: boolean;
        canOverrideCloudGpu: boolean;
        canApproveMedia: boolean;
      };
    }>("/api/me");
  }

  syncDrive(clientSlug: string, opts: { maxFiles?: number; force?: boolean; sync?: boolean } = {}) {
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/sync-drive`,
      {
        method: "POST",
        body: JSON.stringify(opts),
      },
    );
  }

  searchCatalog(
    clientSlug: string,
    opts: {
      q?: string;
      mediaKind?: "video" | "photo" | "audio";
      unusedOnly?: boolean;
      approvedForAds?: boolean;
      usableForOutro?: boolean;
      excludeDefects?: boolean;
      curationStatus?: string;
      projectCluster?: string;
      limit?: number;
    } = {},
  ) {
    const qs = new URLSearchParams();
    if (opts.q) qs.set("q", opts.q);
    if (opts.mediaKind) qs.set("mediaKind", opts.mediaKind);
    if (opts.unusedOnly) qs.set("unusedOnly", "1");
    if (opts.approvedForAds) qs.set("approvedForAds", "1");
    if (opts.usableForOutro) qs.set("usableForOutro", "1");
    if (opts.excludeDefects) qs.set("excludeDefects", "1");
    if (opts.curationStatus) qs.set("curationStatus", opts.curationStatus);
    if (opts.projectCluster) qs.set("projectCluster", opts.projectCluster);
    if (opts.limit) qs.set("limit", String(opts.limit));
    const queryStr = qs.toString();
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/catalog${queryStr ? `?${queryStr}` : ""}`,
    );
  }

  getCatalogAsset(clientSlug: string, fileId: string) {
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/catalog/${encodeURIComponent(fileId)}`,
    );
  }

  curateAsset(clientSlug: string, fileId: string, patch: AssetCurationPatch) {
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/catalog/${encodeURIComponent(fileId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
  }

  upsertCreativeDna(dna: CreativeDna) {
    return this.requestJson<Record<string, unknown>>(
      `/api/creatives/${encodeURIComponent(dna.creativeId)}`,
      {
        method: "PUT",
        body: JSON.stringify(dna),
      },
    );
  }

  syncPerformance(clientSlug: string, days = 90) {
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/sync-performance?days=${days}`,
      { method: "POST" },
    );
  }

  getCreativeInsights(clientSlug: string, days = 90) {
    return this.requestJson<Record<string, unknown>>(
      `/api/insights/${encodeURIComponent(clientSlug)}?days=${days}`,
    );
  }

  getAgencyPlaybook(days = 90) {
    return this.requestJson<Record<string, unknown>>(`/api/agency/playbook?days=${days}`);
  }

  getCoverageGaps(clientSlug: string) {
    return this.requestJson<Record<string, unknown>>(
      `/api/clients/${encodeURIComponent(clientSlug)}/coverage-gaps`,
    );
  }

  autoDraftStoryboard(req: AutoDraftRequest & { save?: boolean }) {
    return this.requestJson<Record<string, unknown>>("/api/jobs/auto-draft", {
      method: "POST",
      body: JSON.stringify(req),
    });
  }
}
