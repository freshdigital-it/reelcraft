import { handleApiRequest } from "./api.js";
import { syncClientPerformance } from "./attribution.js";
import { BlenderRenderContainer, RemotionRenderContainer } from "./containers.js";
import type { CloudEnv } from "./env.js";
import { applySecurityHeaders } from "./security-headers.js";
import { SESSION_COOKIE_NAME, extractCookieValue } from "./standalone-auth.js";

export { BlenderRenderContainer, RemotionRenderContainer };

function withStudioAssetCaching(pathname: string, response: Response): Response {
  const headers = new Headers(response.headers);
  if (pathname.startsWith("/assets/")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else if (pathname === "/" || pathname === "/index.html" || !pathname.includes(".")) {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  // fd-be-allow: no-raw-http-without-timeout (Cloudflare Worker entrypoint handler signature, not an outbound fetch)
  async fetch(request: Request, env: CloudEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const noindex = env.STAGING_NOINDEX === "true";
    if (
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/jobs/") ||
      url.pathname.startsWith("/media/")
    ) {
      try {
        return await handleApiRequest(request, env, ctx);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(
          JSON.stringify({
            event: "api.unhandled_error",
            ts: new Date().toISOString(),
            path: url.pathname,
            error: msg,
          }),
        );
        return applySecurityHeaders(
          new Response(JSON.stringify({ error: "Internal server error" }), {
            status: 500,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          }),
          { isPrivate: true, noindex },
        );
      }
    }

    // Optional redirect for deployments that operate exclusively behind a host portal proxy.
    // Disabled by default so ReelCraft runs as a standalone web application.
    const redirectTarget = env.TRUSTED_PROXY_REDIRECT_URL?.trim();
    const hasAuthEvidence =
      request.headers.has("X-Studio-Auth-Context") ||
      request.headers.has("Cf-Access-Jwt-Assertion") ||
      Boolean(extractCookieValue(request.headers.get("Cookie"), SESSION_COOKIE_NAME));
    if (
      redirectTarget &&
      !hasAuthEvidence &&
      (url.pathname === "/" || url.pathname === "/index.html")
    ) {
      return applySecurityHeaders(Response.redirect(redirectTarget, 302), { isPrivate: true, noindex });
    }

    if (env.ASSETS) {
      const assetResp = await env.ASSETS.fetch(request);
      const resp = withStudioAssetCaching(url.pathname, assetResp);
      const contentType = (resp.headers.get("Content-Type") ?? "").toLowerCase();
      const basePathHeader = request.headers.get("X-Studio-Base-Path")?.trim();
      const isProxied =
        request.headers.has("X-Studio-Auth-Context") || Boolean(basePathHeader);
      if (isProxied && contentType.includes("text/html")) {
        const prefix = (basePathHeader || "/studio").replace(/\/+$/, "");
        const rawHtml = await resp.text();
        const rewritten = rawHtml
          .replace(/(src|href)="\/assets\//g, `$1="${prefix}/assets/`)
          .replace(/(src|href)="\.\/assets\//g, `$1="${prefix}/assets/`);
        const headers = new Headers(resp.headers);
        headers.delete("Content-Length");
        return applySecurityHeaders(
          new Response(rewritten, { status: resp.status, statusText: resp.statusText, headers }),
          { isHtml: true, noindex },
        );
      }
      return applySecurityHeaders(resp, { isHtml: contentType.includes("text/html"), noindex });
    }
    return applySecurityHeaders(new Response("ReelCraft Cloud Worker", { status: 200 }), {
      isHtml: false,
      noindex,
    });
  },

  async scheduled(_controller: ScheduledController, env: CloudEnv, _ctx: ExecutionContext): Promise<void> {
    const origin = (env.PUBLIC_ORIGIN || "").trim().replace(/\/+$/, "");
    const res = await env.REELCRAFT_DB.prepare(
      `SELECT slug, google_drive_folder_id FROM brand_kits ORDER BY slug ASC`,
    ).all<{ slug: string; google_drive_folder_id: string | null }>();

    for (const brand of res.results ?? []) {
      // 1. Daily incremental Google Drive media index (dispatched onto DO alarm)
      if (origin && brand.google_drive_folder_id && env.REMOTION_RENDERER) {
        try {
          const runId = `cron_sync_${brand.slug}_${Date.now()}`;
          const stub = env.REMOTION_RENDERER.get(env.REMOTION_RENDERER.idFromName(runId));
          await stub.enqueueDriveIndexWorkflow({
            clientSlug: brand.slug,
            origin,
            maxFiles: 25,
            force: false,
          });
        } catch (err) {
          console.error(
            JSON.stringify({
              event: "cron.drive_sync_error",
              clientSlug: brand.slug,
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }

      // 2. Optional daily rolling-90d creative performance pull (only if workspace configured a pull URL)
      try {
        await syncClientPerformance(env, brand.slug, 90);
      } catch (err) {
        console.error(
          JSON.stringify({
            event: "cron.perf_sync_error",
            clientSlug: brand.slug,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  },
} satisfies ExportedHandler<CloudEnv>;
