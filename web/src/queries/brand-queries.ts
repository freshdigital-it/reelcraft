import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BrandKit } from "../../../src/types";
import { studioFetch } from "../api-base";

export interface WorkspaceIntegrationRecord {
  workspaceSlug: string;
  webhookUrl: string | null;
  metricsPullUrl: string | null;
  hasWebhookSecret: boolean;
  hasMetricsToken: boolean;
  updatedAt: string | null;
}

export interface WorkspaceIntegrationPatch {
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  metricsPullUrl?: string | null;
  metricsPullToken?: string | null;
}

export interface UploadLogoResult {
  ok: boolean;
  r2Ref: string;
  r2Key: string;
  contentType: string;
  sizeBytes: number;
}

export function useClientsQuery(enabled = true) {
  return useQuery<BrandKit[]>({
    queryKey: ["clients"],
    enabled,
    queryFn: async () => {
      const res = await studioFetch("/api/clients");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { brands?: BrandKit[] };
      return data.brands ?? [];
    },
    staleTime: 60_000,
  });
}

export function useUpdateBrandKitMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (brand: BrandKit) => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...brand, slug: clientSlug }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        brand?: BrandKit;
        error?: string;
        reason?: string;
      };
      if (!res.ok) {
        throw new Error(data.reason || data.error || `HTTP ${res.status}`);
      }
      return data.brand ?? brand;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["clients"] });
    },
  });
}

export function useUploadBrandLogoMutation(clientSlug: string) {
  return useMutation({
    mutationFn: async (file: File) => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/logo`, {
        method: "PUT",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
        },
        body: file,
      });
      const data = (await res.json().catch(() => ({}))) as Partial<UploadLogoResult> & {
        error?: string;
        reason?: string;
      };
      if (!res.ok || !data.r2Ref) {
        throw new Error(data.reason || data.error || `HTTP ${res.status}`);
      }
      return data as UploadLogoResult;
    },
  });
}

interface RawIntegrationRow {
  workspace_slug?: string;
  webhook_url?: string | null;
  metrics_pull_url?: string | null;
  updated_at?: string | null;
  has_webhook_secret?: number | boolean;
  has_metrics_token?: number | boolean;
}

export function useWorkspaceIntegrationQuery(clientSlug: string, enabled = true) {
  return useQuery<WorkspaceIntegrationRecord | null>({
    queryKey: ["workspace-integration", clientSlug],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async () => {
      const res = await studioFetch(`/api/workspaces/${encodeURIComponent(clientSlug)}/integration`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { integration?: RawIntegrationRow | null };
      const row = data.integration;
      if (!row) return null;
      return {
        workspaceSlug: row.workspace_slug || clientSlug,
        webhookUrl: row.webhook_url ?? null,
        metricsPullUrl: row.metrics_pull_url ?? null,
        hasWebhookSecret: Boolean(row.has_webhook_secret),
        hasMetricsToken: Boolean(row.has_metrics_token),
        updatedAt: row.updated_at ?? null,
      };
    },
    staleTime: 30_000,
  });
}

export function useUpdateWorkspaceIntegrationMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: async (patch: WorkspaceIntegrationPatch) => {
      const res = await studioFetch(`/api/workspaces/${encodeURIComponent(clientSlug)}/integration`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        reason?: string;
        updatedAt?: string;
      };
      if (!res.ok) {
        throw new Error(data.reason || data.error || `HTTP ${res.status}`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspace-integration", clientSlug] });
    },
  });
}
