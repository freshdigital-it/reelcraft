import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { studioFetch } from "../api-base";
import type {
  AgencyPlaybookSummary,
  CoverageGapSummary,
  CreativeInsightsSummary,
} from "../types";

export function useInsightsQuery(clientSlug: string, days: number, enabled = true) {
  return useQuery<CreativeInsightsSummary>({
    queryKey: ["insights", clientSlug, days],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async () => {
      const res = await studioFetch(
        `/api/insights/${encodeURIComponent(clientSlug)}?days=${encodeURIComponent(String(days))}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as CreativeInsightsSummary;
    },
    staleTime: 60_000,
  });
}

export function useCoverageGapsQuery(clientSlug: string, enabled = true) {
  return useQuery<CoverageGapSummary>({
    queryKey: ["coverage-gaps", clientSlug],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async () => {
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/coverage-gaps`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as CoverageGapSummary;
    },
    staleTime: 60_000,
  });
}

export function useAgencyPlaybookQuery(days: number, enabled = true) {
  return useQuery<AgencyPlaybookSummary>({
    queryKey: ["agency-playbook", days],
    enabled,
    queryFn: async () => {
      const res = await studioFetch(`/api/agency/playbook?days=${encodeURIComponent(String(days))}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as AgencyPlaybookSummary;
    },
    staleTime: 60_000,
  });
}

export function useSyncPerformanceMutation(clientSlug: string, days: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/sync-performance?days=${encodeURIComponent(String(days))}`,
        { method: "POST" },
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        reason?: string;
      };
      if (!res.ok) {
        throw new Error(data.reason || data.error || `HTTP ${res.status}`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["insights", clientSlug] });
      void qc.invalidateQueries({ queryKey: ["coverage-gaps", clientSlug] });
      void qc.invalidateQueries({ queryKey: ["agency-playbook"] });
    },
  });
}
