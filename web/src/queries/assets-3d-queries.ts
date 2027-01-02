import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mediaUrl, studioFetch } from "../api-base";

export type Asset3dFormat = "glb" | "gltf" | "fbx" | "blend" | "obj";

export const ASSET_3D_FORMATS: readonly Asset3dFormat[] = ["glb", "gltf", "fbx", "blend", "obj"];

export interface Asset3dRecord {
  assetId: string;
  workspaceSlug: string;
  name: string;
  format: Asset3dFormat;
  r2Key: string;
  downloadUrl: string;
  thumbnailUrl: string | null;
  sizeBytes: number | null;
  tags: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UploadAsset3dInput {
  file: File;
  name?: string;
  tags?: string[];
  notes?: string;
  thumbnail?: File | null;
}

export interface UpdateAsset3dInput {
  assetId: string;
  name?: string;
  tags?: string[];
  notes?: string | null;
}

function rewriteAsset3dUrls(asset: Asset3dRecord): Asset3dRecord {
  return {
    ...asset,
    downloadUrl: mediaUrl(asset.downloadUrl) ?? asset.downloadUrl,
    thumbnailUrl: mediaUrl(asset.thumbnailUrl) ?? null,
  };
}

export function formatAssetBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mib = kb / 1024;
  return `${mib.toFixed(mib >= 10 ? 1 : 2)} MiB`;
}

export function useAssets3dQuery(
  clientSlug: string,
  filters: { format?: string; q?: string } = {},
  enabled = true,
) {
  const format = (filters.format ?? "").trim().toLowerCase();
  const q = (filters.q ?? "").trim();

  return useQuery<Asset3dRecord[]>({
    queryKey: ["assets-3d", clientSlug, format, q],
    enabled: enabled && Boolean(clientSlug),
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams();
      if (format) params.set("format", format);
      if (q) params.set("q", q);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/3d-assets${qs}`, {
        signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { assets?: Asset3dRecord[] };
      return (data.assets ?? []).map(rewriteAsset3dUrls);
    },
    staleTime: 20_000,
  });
}

export function useUploadAsset3dMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: UploadAsset3dInput) => {
      const form = new FormData();
      form.append("file", input.file);
      if (input.name?.trim()) form.append("name", input.name.trim());
      if (input.tags && input.tags.length > 0) form.append("tags", JSON.stringify(input.tags));
      if (input.notes?.trim()) form.append("notes", input.notes.trim());
      if (input.thumbnail) form.append("thumbnail", input.thumbnail);

      const res = await studioFetch(`/api/clients/${encodeURIComponent(clientSlug)}/3d-assets`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; asset?: Asset3dRecord };
      if (!res.ok || !data.asset) {
        throw new Error(data.error || `Upload failed (HTTP ${res.status})`);
      }
      return rewriteAsset3dUrls(data.asset);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets-3d", clientSlug] });
    },
  });
}

export function useUpdateAsset3dMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: UpdateAsset3dInput) => {
      const { assetId, ...patch } = input;
      const res = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/3d-assets/${encodeURIComponent(assetId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string; asset?: Asset3dRecord };
      if (!res.ok || !data.asset) {
        throw new Error(data.error || `Update failed (HTTP ${res.status})`);
      }
      return rewriteAsset3dUrls(data.asset);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets-3d", clientSlug] });
    },
  });
}

export function useDeleteAsset3dMutation(clientSlug: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (assetId: string) => {
      const res = await studioFetch(
        `/api/clients/${encodeURIComponent(clientSlug)}/3d-assets/${encodeURIComponent(assetId)}`,
        { method: "DELETE" },
      );
      const data = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean };
      if (!res.ok || data.ok === false) {
        throw new Error(data.error || `Delete failed (HTTP ${res.status})`);
      }
      return data;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["assets-3d", clientSlug] });
    },
  });
}
