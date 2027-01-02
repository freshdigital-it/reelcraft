#!/usr/bin/env node
/**
 * Standalone headless Playwright UI verification gate for ReelCraft Web Studio.
 * Serves `web/dist` on a random loopback port with inline test-only loopback fixtures,
 * captures desktop (1280x800) and mobile (390x844) PNG screenshots, and checks
 * bounding-box geometry, image loading, console/page errors, HTTP 5xx, and basic a11y.
 *
 * Fail-closed: exits with code 2 when Playwright or a local browser binary is absent.
 * Set PLAYWRIGHT_SEARCH_ROOTS (comma/colon-separated) or NODE_PATH if Playwright is external.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildMockContactSheetPng,
  buildMockFixtures,
  MOCK_SVG_LOGO,
  resolveMockApiResponse,
} from "./verify-ui-fixtures.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(REPO_ROOT, "web", "dist");
const DEFAULT_OUT_DIR = process.env.VERIFY_UI_OUT_DIR || path.join(REPO_ROOT, ".tmp-verify-ui");

const BROWSER_CANDIDATES = [
  process.env.FD_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

function getPlaywrightSearchRoots() {
  const extra = (process.env.PLAYWRIGHT_SEARCH_ROOTS || "")
    .split(/[,:]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [REPO_ROOT, process.cwd(), ...extra];
}

function resolveLocalBrowserExecutable() {
  return BROWSER_CANDIDATES.find((candidate) => fs.existsSync(candidate));
}

async function loadPlaywrightFailClosed() {
  try {
    const mod = await import("playwright");
    const chromium = mod.chromium ?? mod.default?.chromium;
    if (chromium) return chromium;
  } catch {
    for (const root of getPlaywrightSearchRoots()) {
      const pkgJson = path.join(root, "package.json");
      if (!fs.existsSync(pkgJson)) continue;
      try {
        const req = createRequire(pkgJson);
        const resolved = req.resolve("playwright");
        const mod = await import(pathToFileURL(resolved).href);
        const chromium = mod.chromium ?? mod.default?.chromium;
        if (chromium) return chromium;
      } catch {
        // continue search
      }
    }
  }
  console.error(
    "FAIL [playwright-missing]: 'playwright' module not found. Install playwright, set NODE_PATH, or set PLAYWRIGHT_SEARCH_ROOTS.",
  );
  process.exit(2);
}

async function tryLoadAxeBuilder() {
  try {
    const mod = await import("@axe-core/playwright");
    return mod.default ?? mod.AxeBuilder ?? null;
  } catch {
    return null;
  }
}

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

function sendJson(res, payload, status = 200) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function buildMockDemoMp4() {
  const tmpMp4 = path.join(os.tmpdir(), `rc-verify-demo-${process.pid}.mp4`);
  try {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=#0f766e:s=360x640:d=2.0:r=12",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        tmpMp4,
      ],
      { stdio: "ignore", timeout: 10_000 },
    );
    return fs.readFileSync(tmpMp4);
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(tmpMp4);
    } catch {
      // ignore missing temp file
    }
  }
}

function serveBufferWithRange(req, res, buf, contentType) {
  const range = req.headers.range;
  if (range) {
    const match = range.match(/^bytes=(\d+)-(\d*)$/);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      const end = match[2] ? Math.min(Number.parseInt(match[2], 10), buf.length - 1) : buf.length - 1;
      if (start <= end && start < buf.length) {
        const slice = buf.subarray(start, end + 1);
        res.writeHead(206, {
          "Content-Type": contentType,
          "Content-Length": String(slice.length),
          "Content-Range": `bytes ${start}-${end}/${buf.length}`,
          "Accept-Ranges": "bytes",
        });
        res.end(slice);
        return;
      }
    }
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(buf.length),
    "Accept-Ranges": "bytes",
  });
  res.end(buf);
}

function startLoopbackServer() {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    console.error(`FAIL [dist-missing]: ${DIST_DIR}/index.html not found. Run 'npm run studio:build' first.`);
    process.exit(1);
  }
  const mockMp4 = buildMockDemoMp4();
  const fx = buildMockFixtures({ hasDemoMp4: Boolean(mockMp4) });
  const mockPng = buildMockContactSheetPng();
  const baseHtml = fs.readFileSync(path.join(DIST_DIR, "index.html"), "utf8");

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
    let pathname = reqUrl.pathname;
    try {
      pathname = decodeURIComponent(reqUrl.pathname);
    } catch {
      pathname = reqUrl.pathname;
    }

    if (pathname.startsWith("/api/studio/")) {
      pathname = `/api/${pathname.slice("/api/studio/".length)}`;
    }
    if (
      pathname === "/media/jobs/job-demo-01/contact-sheet.png" ||
      pathname === "/media/assets3d/demo-studio/a3d_demo_bottle_01-thumb.png"
    ) {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(mockPng);
      return;
    }
    if (pathname === "/media/jobs/job-demo-02/job-demo-02.mp4" && mockMp4) {
      serveBufferWithRange(req, res, mockMp4, "video/mp4");
      return;
    }
    if (pathname === "/media/brands/demo-studio/logo.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end(MOCK_SVG_LOGO);
      return;
    }
    if (pathname.startsWith("/api/")) {
      return sendJson(res, resolveMockApiResponse(pathname, fx, reqUrl.searchParams));
    }

    const staticCandidate = pathname.startsWith("/studio/assets/")
      ? path.join(DIST_DIR, pathname.slice("/studio".length))
      : path.join(DIST_DIR, pathname === "/" ? "index.html" : pathname);
    const resolved = path.resolve(staticCandidate);
    if (resolved.startsWith(DIST_DIR) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_MAP[ext] || "application/octet-stream" });
      fs.createReadStream(resolved).pipe(res);
      return;
    }

    let html = baseHtml;
    if (pathname === "/studio" || pathname.startsWith("/studio/")) {
      const hostCtx = JSON.stringify({
        theme: reqUrl.searchParams.get("theme") || "dark",
        lang: reqUrl.searchParams.get("lang") || "id",
        workspaceSlug: "demo-studio",
        workspaceName: "Demo Studio",
        returnUrl: "/demo-studio/content",
      }).replace(/'/g, "&#39;");
      const inject = [
        `<meta name="studio-api-base" content="/api/studio">`,
        `<meta name="studio-ui-context" content='${hostCtx}'>`,
        `<style id="studio-host-tokens">:root{--primary:#0f766e;--primary-hover:#115e59;--accent:#14b8a6;--font:"Inter",system-ui,sans-serif;}</style>`,
      ].join("\n");
      html = html.replace("</head>", `${inject}\n</head>`);
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });

  return new Promise((resolveStart) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolveStart({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function auditGeometryAndA11y(page, { checkMobileTouchTargets }) {
  return page.evaluate(({ checkMobile }) => {
    const issues = [];
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth > vw + 1) {
      issues.push({
        rule: "horizontal-overflow",
        detail: `scrollWidth=${document.documentElement.scrollWidth}px > viewport=${vw}px`,
      });
    }
    const isVisible = (el) => {
      if (!(el instanceof HTMLElement)) return false;
      const st = window.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const describeEl = (el) => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : "";
      const cls =
        typeof el.className === "string" && el.className.trim()
          ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
          : "";
      return `${tag}${id}${cls}`;
    };

    const containers = Array.from(
      document.querySelectorAll('[role="dialog"], [aria-modal="true"], .modal-card, .card'),
    ).filter(isVisible);
    const leafSelector = "h1,h2,h3,h4,label,input,select,textarea,button,p,table";
    for (const container of containers) {
      if (container.dataset.fullBleed === "true") continue;
      const cRect = container.getBoundingClientRect();
      if (cRect.width < 40 || cRect.height < 32) continue;
      const isDialog = container.matches('[role="dialog"], [aria-modal="true"], .modal-card');
      const minInset = isDialog ? 12 : 10;
      const children = Array.from(container.querySelectorAll(leafSelector)).filter((child) => {
        if (!isVisible(child) || child.closest("[data-full-bleed='true']")) return false;
        return child.closest('[role="dialog"], [aria-modal="true"], .modal-card, .card') === container;
      });
      for (const child of children) {
        const r = child.getBoundingClientRect();
        const left = Math.round((r.left - cRect.left) * 10) / 10;
        const right = Math.round((cRect.right - r.right) * 10) / 10;
        const top = Math.round((r.top - cRect.top) * 10) / 10;
        const bottom = Math.round((cRect.bottom - r.bottom) * 10) / 10;
        if (left < -1 || right < -1 || top < -1 || bottom < -1) {
          issues.push({ rule: "control-clipping", detail: `${describeEl(container)} > ${describeEl(child)}` });
        } else if (left < minInset || right < minInset || top < minInset || bottom < minInset) {
          issues.push({
            rule: "container-inset-padding",
            detail: `${describeEl(container)} >> ${describeEl(child)} inset<${minInset}px (l=${left}, r=${right}, t=${top}, b=${bottom})`,
          });
        }
      }
    }

    for (const img of Array.from(document.querySelectorAll("img")).filter(isVisible)) {
      if (!img.complete || img.naturalWidth === 0) {
        issues.push({ rule: "image-load-error", detail: `Broken image: ${img.getAttribute("src") || "(empty)"}` });
      }
    }

    if (!document.querySelector("main, [role='main'], header, nav")) {
      issues.push({ rule: "a11y-landmark", detail: "No main/header/nav landmark present" });
    }
    for (const btn of Array.from(document.querySelectorAll("button")).filter(isVisible)) {
      const label = (btn.getAttribute("aria-label") || btn.getAttribute("title") || btn.textContent || "").trim();
      if (!label) {
        issues.push({ rule: "a11y-button-label", detail: `Unlabeled visible button: ${describeEl(btn)}` });
      }
      if (checkMobile && btn.closest(".mobile-bottom-nav, .mobile-header, .mobile-action-bar")) {
        const r = btn.getBoundingClientRect();
        if (r.height < 43.5) {
          issues.push({ rule: "a11y-touch-target", detail: `${describeEl(btn)} height=${r.height.toFixed(1)}px < 44px` });
        }
      }
    }
    return issues;
  }, { checkMobile: checkMobileTouchTargets });
}

async function run() {
  const chromium = await loadPlaywrightFailClosed();
  const AxeBuilder = await tryLoadAxeBuilder();
  const executablePath = resolveLocalBrowserExecutable();
  if (!executablePath) {
    console.error("FAIL [browser-missing]: No local Chrome/Brave/Chromium binary found.");
    process.exit(2);
  }
  fs.mkdirSync(DEFAULT_OUT_DIR, { recursive: true });
  const { server, url } = await startLoopbackServer();
  const browser = await chromium.launch({ headless: true, executablePath });

  const captures = [
    { name: "desktop-projects-dark", path: "/w/demo-studio/projects?theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-projects-light", path: "/w/demo-studio/projects?theme=light", width: 1280, height: 800, theme: "light" },
    { name: "desktop-projects-loading", path: "/w/demo-studio/projects?__state=loading&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-projects-empty", path: "/w/demo-studio/projects?__state=empty&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-projects-error", path: "/w/demo-studio/projects?__state=error&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-editor-vo", path: "/w/demo-studio/projects/job-demo-01?stage=vo&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-editor-3d", path: "/w/demo-studio/projects/job-demo-01?stage=3d&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-editor-timeline", path: "/w/demo-studio/projects/job-demo-01?stage=timeline&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-editor-qc", path: "/w/demo-studio/projects/job-demo-02?stage=qc&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-library", path: "/w/demo-studio/library?theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-library-3d", path: "/w/demo-studio/library?tab=assets3d&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-insights", path: "/w/demo-studio/insights?days=90&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-settings", path: "/w/demo-studio/settings?theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-settings-brand", path: "/w/demo-studio/settings?tab=brand&theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "desktop-embed-studio", path: "/studio/w/demo-studio/projects?theme=dark", width: 1280, height: 800, theme: "dark" },
    { name: "mobile-projects", path: "/w/demo-studio/projects?theme=dark", width: 390, height: 844, theme: "dark", mobile: true },
    { name: "mobile-editor", path: "/w/demo-studio/projects/job-demo-01?stage=vo&theme=dark", width: 390, height: 844, theme: "dark", mobile: true },
  ];

  const failures = [];
  const screenshots = [];
  let axeStatus = AxeBuilder ? "PASS" : "NOT_RUN";

  try {
    for (const cap of captures) {
      const context = await browser.newContext({ viewport: { width: cap.width, height: cap.height } });
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push({ rule: "pageerror", detail: err.message }));
      page.on("console", (msg) => {
        if (msg.type() === "error") pageErrors.push({ rule: "console-error", detail: msg.text() });
      });
      page.on("response", (resp) => {
        if (resp.status() >= 500) pageErrors.push({ rule: "http-5xx", detail: `${resp.status()} ${resp.url()}` });
      });

      await page.goto(`${url}${cap.path}`, { waitUntil: "networkidle", timeout: 20000 });
      await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), cap.theme);
      if (cap.name === "desktop-editor-qc") {
        await page.waitForSelector("video", { timeout: 5000 });
        await page.evaluate(async () => {
          const video = document.querySelector("video");
          if (!video) throw new Error("Missing <video> on desktop-editor-qc");
          video.preload = "auto";
          if (video.error) {
            throw new Error(`Video failed to load: ${video.error.message || video.error.code}`);
          }
          if (video.readyState < 4 || !(video.duration > 0)) {
            await new Promise((resolve, reject) => {
              const timer = setTimeout(
                () =>
                  reject(
                    new Error(
                      `Video timeout (readyState=${video.readyState}, networkState=${video.networkState}, duration=${video.duration})`,
                    ),
                  ),
                5000,
              );
              const check = () => {
                if (video.readyState >= 3 && video.duration > 0) {
                  clearTimeout(timer);
                  video.removeEventListener("canplaythrough", check);
                  video.removeEventListener("loadeddata", check);
                  video.removeEventListener("durationchange", check);
                  resolve();
                }
              };
              video.addEventListener("canplaythrough", check);
              video.addEventListener("loadeddata", check);
              video.addEventListener("durationchange", check);
              video.addEventListener(
                "error",
                () => {
                  clearTimeout(timer);
                  reject(new Error(`Video error: ${video.error?.message || video.error?.code || "unknown"}`));
                },
                { once: true },
              );
              check();
            });
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        });
        await page.waitForTimeout(700);
      }
      if (cap.name === "desktop-insights") {
        await page.waitForSelector('div[role="img"] canvas', { timeout: 5000 });
        await page.waitForFunction(() => {
          const canvases = Array.from(document.querySelectorAll('div[role="img"] canvas'));
          return canvases.length >= 2 && canvases.every((c) => c.width > 0 && c.height > 0);
        }, { timeout: 5000 });
        await page.waitForTimeout(350);
      }
      await page.waitForTimeout(200);

      const issues = await auditGeometryAndA11y(page, { checkMobileTouchTargets: Boolean(cap.mobile) });
      for (const iss of [...pageErrors, ...issues]) {
        failures.push({ capture: cap.name, ...iss });
      }
      if (AxeBuilder) {
        const axeRes = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
        const serious = axeRes.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        if (serious.length > 0) {
          axeStatus = "FAIL";
          for (const v of serious) failures.push({ capture: cap.name, rule: `axe:${v.id}`, detail: v.help });
        }
      }
      const shotPath = path.join(DEFAULT_OUT_DIR, `${cap.name}.png`);
      await page.screenshot({ path: shotPath, fullPage: false });
      screenshots.push(shotPath);
      await context.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`Screenshots saved to: ${DEFAULT_OUT_DIR} (${screenshots.length} files)`);
  console.log(`axe-core: ${axeStatus}${axeStatus === "NOT_RUN" ? " (@axe-core/playwright not installed)" : ""}`);
  if (failures.length > 0) {
    for (const f of failures) console.error(`FAIL [${f.rule}] (${f.capture}): ${f.detail}`);
    console.error(`verify:ui FAIL (${failures.length} issues across ${screenshots.length} captures)`);
    process.exit(1);
  }
  console.log(`verify:ui PASS (${screenshots.length} captures, 0 geometry/image/runtime/a11y-basic issues)`);
}

run().catch((err) => {
  console.error("FAIL [verify-ui]:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
