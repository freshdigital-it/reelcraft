export type StudioUiTheme = "light" | "dark";
export type StudioUiLang = "id" | "en";

export interface StudioHostContext {
  theme: StudioUiTheme;
  lang: StudioUiLang;
  returnUrl: string | null;
  workspaceSlug: string | null;
  workspaceName: string | null;
  jobId: string | null;
  remixAd: string | null;
  isHosted: boolean;
}

const SAFE_JOB_RE = /^[A-Za-z0-9_-]{1,96}$/;
const SAFE_SLUG_RE = /^[A-Za-z0-9-]+$/;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function sanitizeReturnUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed.includes("\\") || hasControlChar(trimmed)) return null;
  if (/^\/(?:api\/)?studio(?:[/?#]|$)/i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readMetaJson(doc: Document | null | undefined): Record<string, unknown> | null {
  if (!doc) return null;
  const raw = doc.querySelector('meta[name="studio-ui-context"]')?.getAttribute("content")?.trim();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function readStudioHostContext(
  doc: Document | null | undefined = typeof document !== "undefined" ? document : null,
  searchStr: string = typeof window !== "undefined" ? window.location.search : "",
): StudioHostContext {
  const meta = readMetaJson(doc);
  const params = new URLSearchParams(searchStr);

  const rawTheme = (params.get("theme") || (typeof meta?.theme === "string" ? meta.theme : "") || "")
    .trim()
    .toLowerCase();
  const docTheme = doc?.documentElement?.getAttribute?.("data-theme")?.toLowerCase();
  const theme: StudioUiTheme =
    rawTheme === "dark" || rawTheme === "light"
      ? rawTheme
      : docTheme === "dark"
        ? "dark"
        : "light";

  const rawLang = (params.get("lang") || (typeof meta?.lang === "string" ? meta.lang : "") || "")
    .trim()
    .toLowerCase();
  const docLang = doc?.documentElement?.lang?.toLowerCase();
  const lang: StudioUiLang =
    rawLang === "en" || rawLang === "id" ? rawLang : docLang === "en" ? "en" : "id";

  const returnUrl =
    sanitizeReturnUrl(params.get("returnTo")) ??
    sanitizeReturnUrl(typeof meta?.returnUrl === "string" ? meta.returnUrl : null);

  const rawSlug = (
    params.get("tenant") ||
    params.get("workspace") ||
    (typeof meta?.workspaceSlug === "string" ? meta.workspaceSlug : "")
  ).trim();
  const workspaceSlug = SAFE_SLUG_RE.test(rawSlug) ? rawSlug : null;

  const rawName = typeof meta?.workspaceName === "string" ? meta.workspaceName.trim() : "";
  const workspaceName = rawName || workspaceSlug;

  const rawJob = (params.get("job") || (typeof meta?.jobId === "string" ? meta.jobId : "")).trim();
  const jobId = SAFE_JOB_RE.test(rawJob) ? rawJob : null;

  const rawRemix = (
    params.get("remixAd") || (typeof meta?.remixAd === "string" ? meta.remixAd : "")
  ).trim();
  const remixAd = rawRemix && !hasControlChar(rawRemix) ? rawRemix.slice(0, 140) : null;

  return {
    theme,
    lang,
    returnUrl,
    workspaceSlug,
    workspaceName,
    jobId,
    remixAd,
    isHosted: Boolean(meta || returnUrl),
  };
}

export function applyStudioThemeAndLang(
  theme: StudioUiTheme,
  lang: StudioUiLang,
  doc: Document | null | undefined = typeof document !== "undefined" ? document : null,
): void {
  if (!doc?.documentElement) return;
  doc.documentElement.setAttribute("data-theme", theme);
  doc.documentElement.lang = lang;
}

export function pickStudioText(lang: StudioUiLang, idText: string, enText: string): string {
  return lang === "en" ? enText : idText;
}
