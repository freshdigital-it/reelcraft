function readMetaApiBase(): string | null {
  if (typeof document === "undefined") return null;
  const meta = document.querySelector('meta[name="studio-api-base"]')?.getAttribute("content")?.trim();
  return meta ? meta.replace(/\/+$/, "") : null;
}

export function isProxyMounted(): boolean {
  if (typeof window === "undefined") return false;
  return window.location.pathname === "/studio" || window.location.pathname.startsWith("/studio/");
}

export function getProxyApiBase(): string {
  return readMetaApiBase() || "/api/studio";
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  if (isProxyMounted()) {
    const base = getProxyApiBase();
    if (normalized.startsWith("/api/v1/")) {
      return `${base}/${normalized.slice("/api/v1/".length)}`;
    }
    if (normalized.startsWith("/api/")) {
      return `${base}/${normalized.slice("/api/".length)}`;
    }
    return `${base}${normalized}`;
  }
  return normalized;
}

/**
 * Wrapper around fetch() that supports both standalone deployment (`/`) and
 * host reverse-proxy mounts (`/studio/`), sends credentials for HttpOnly sessions,
 * and attaches CSRF headers on all state-changing requests.
 */
export function studioFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    headers.set("X-Studio-CSRF", "1");
  }
  return fetch(apiUrl(path), {
    credentials: "include",
    ...init,
    headers,
  });
}

export function mediaUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (isProxyMounted()) {
    const base = getProxyApiBase();
    if (path.startsWith("/media/")) return `${base}${path}`;
    if (path.startsWith("/jobs/")) return `${base}/job-files/${path.slice("/jobs/".length)}`;
    if (path.startsWith("/api/")) return `${base}/${path.slice("/api/".length)}`;
  }
  return path;
}
