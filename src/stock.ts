export type StockMediaKind = "photo" | "video" | "audio";

export interface StockResult {
  id: string;
  provider: "pexels" | "pixabay";
  kind: StockMediaKind;
  title: string;
  previewUrl: string;
  downloadUrl: string;
  durationSec?: number;
  width?: number;
  height?: number;
  license: string;
}

export interface StockApiKeys {
  pexelsApiKey?: string;
  pixabayApiKey?: string;
}

function readNodeEnv(name: string): string | undefined {
  return typeof process !== "undefined" && process.env ? process.env[name] : undefined;
}

export async function searchPexels(
  query: string,
  kind: "photo" | "video",
  perPage = 12,
  apiKeyOverride?: string,
): Promise<StockResult[]> {
  const apiKey = apiKeyOverride ?? readNodeEnv("PEXELS_API_KEY");
  if (!apiKey) return [];

  const url =
    kind === "video"
      ? `https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=${perPage}&orientation=portrait`
      : `https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${perPage}&orientation=portrait`;

  const res = await fetch(url, {
    headers: { Authorization: apiKey },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Pexels API error (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as Record<string, unknown>;

  if (kind === "video") {
    const videos = (json.videos as Array<Record<string, unknown>>) ?? [];
    return videos
      .map((v): StockResult | null => {
        const files = (v.video_files as Array<{ link: string; width: number; height: number; quality: string }>) ?? [];
        const best =
          files.find((f) => f.quality === "hd" && f.height >= 1080) ??
          files.find((f) => f.quality === "hd") ??
          files[0];
        if (!best) return null;
        return {
          id: `pexels-v-${v.id}`,
          provider: "pexels",
          kind: "video",
          title: `Pexels Video #${v.id}`,
          previewUrl: String(v.image ?? ""),
          downloadUrl: best.link,
          durationSec: Number(v.duration ?? 0),
          width: best.width,
          height: best.height,
          license: "Pexels Free Commercial License (No attribution required)",
        };
      })
      .filter((x): x is StockResult => x !== null);
  }

  const photos = (json.photos as Array<Record<string, unknown>>) ?? [];
  return photos.map((p) => {
    const src = (p.src as Record<string, string>) ?? {};
    return {
      id: `pexels-p-${p.id}`,
      provider: "pexels",
      kind: "photo",
      title: String(p.alt || `Pexels Photo #${p.id}`),
      previewUrl: src.medium || src.small || src.original || "",
      downloadUrl: src.large2x || src.original || "",
      width: Number(p.width ?? 0),
      height: Number(p.height ?? 0),
      license: "Pexels Free Commercial License (No attribution required)",
    };
  });
}

export async function searchPixabay(
  query: string,
  kind: StockMediaKind,
  perPage = 12,
  apiKeyOverride?: string,
): Promise<StockResult[]> {
  const apiKey = apiKeyOverride ?? readNodeEnv("PIXABAY_API_KEY");
  if (!apiKey) return [];

  if (kind === "video") {
    const url = `https://pixabay.com/api/videos/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&per_page=${perPage}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Pixabay video API error (${res.status})`);
    const json = (await res.json()) as { hits?: Array<Record<string, unknown>> };
    return (json.hits ?? [])
      .map((h): StockResult | null => {
        const videos = (h.videos as Record<string, { url: string; width: number; height: number }>) ?? {};
        const pick = videos.large ?? videos.medium ?? videos.small;
        if (!pick?.url) return null;
        return {
          id: `pixabay-v-${h.id}`,
          provider: "pixabay",
          kind: "video",
          title: String(h.tags || `Pixabay Video #${h.id}`),
          previewUrl: `https://i.vimeocdn.com/video/${h.picture_id}_640x360.jpg`,
          downloadUrl: pick.url,
          durationSec: Number(h.duration ?? 0),
          width: pick.width,
          height: pick.height,
          license: "Pixabay Content License (Free Commercial)",
        };
      })
      .filter((x): x is StockResult => x !== null);
  }

  if (kind === "photo") {
    const url = `https://pixabay.com/api/?key=${encodeURIComponent(apiKey)}&q=${encodeURIComponent(query)}&image_type=photo&per_page=${perPage}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Pixabay photo API error (${res.status})`);
    const json = (await res.json()) as { hits?: Array<Record<string, unknown>> };
    return (json.hits ?? []).map((h) => ({
      id: `pixabay-p-${h.id}`,
      provider: "pixabay",
      kind: "photo",
      title: String(h.tags || `Pixabay Photo #${h.id}`),
      previewUrl: String(h.webformatURL ?? h.previewURL ?? ""),
      downloadUrl: String(h.largeImageURL ?? h.webformatURL ?? ""),
      width: Number(h.imageWidth ?? 0),
      height: Number(h.imageHeight ?? 0),
      license: "Pixabay Content License (Free Commercial)",
    }));
  }

  return [];
}

export async function searchAllStock(
  query: string,
  kind: StockMediaKind,
  keys: StockApiKeys = {},
): Promise<{ results: StockResult[]; configuredProviders: string[] }> {
  const pexelsKey = keys.pexelsApiKey ?? readNodeEnv("PEXELS_API_KEY");
  const pixabayKey = keys.pixabayApiKey ?? readNodeEnv("PIXABAY_API_KEY");
  const configuredProviders: string[] = [];
  if (pexelsKey) configuredProviders.push("pexels");
  if (pixabayKey) configuredProviders.push("pixabay");

  const tasks: Array<Promise<StockResult[]>> = [];
  if (kind !== "audio" && pexelsKey) {
    tasks.push(searchPexels(query, kind, 12, pexelsKey));
  }
  if (pixabayKey) {
    tasks.push(searchPixabay(query, kind, 12, pixabayKey));
  }

  const settled = await Promise.allSettled(tasks);
  const results = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  return { results, configuredProviders };
}
