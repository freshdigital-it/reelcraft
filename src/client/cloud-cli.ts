import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "../pipeline.js";
import { BrandKitSchema, RenderTargetSchema, VideoSpecSchema } from "../types.js";
import { loadBrandKit } from "../validator.js";
import { ReelCraftCloudClient } from "./cloud-client.js";

function getFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : undefined;
}

function getClient(): ReelCraftCloudClient {
  const baseUrl = getFlag("--url") || process.env.REELCRAFT_CLOUD_URL;
  const apiToken = getFlag("--token") || process.env.REELCRAFT_API_TOKEN;
  if (!baseUrl || !apiToken) {
    console.error("Set REELCRAFT_CLOUD_URL and REELCRAFT_API_TOKEN (or pass --url / --token).");
    process.exit(1);
  }
  return new ReelCraftCloudClient({ baseUrl, apiToken });
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (!cmd || cmd === "--help" || cmd === "-h") {
    console.log(
      [
        "ReelCraft Cloud CLI (Agent Parity)",
        "Commands:",
        "  health",
        "  clients",
        "  sync-brand --client <slug> [--file <path/to/brand-kit.json>]",
        "  migrate-brands [--drive-folder <slug=folderId>]",
        "  list-assets --client <slug> [--folder <folderId>]",
        "  inspect-asset --client <slug> --file-id <id> [--out <sheet.png>] [--force]",
        "  sync-drive --client <slug> [--max-files 25] [--force]",
        "  search-assets --client <slug> [--q <query>] [--kind video|photo] [--unused] [--ads] [--outro]",
        "  view-asset --client <slug> --file-id <id>",
        "  curate-asset --client <slug> --file-id <id> [--ads true|false] [--status active|favorite|rejected|archived] [--outro true|false]",
        "  coverage-gaps --client <slug>",
        "  insights --client <slug> [--days 90] [--sync]",
        "  playbook [--days 90]",
        "  auto-draft --client <slug> --brief <text> [--for-ads] [--save]",
        "  upsert-spec --spec <path/to/video-spec.json>",
        "  render --job <jobId> [--target auto|cloudflare|local-mac|cloud-gpu]",
        "  batch-render --jobs <id1,id2,...> [--target auto|cloudflare|local-mac|cloud-gpu]",
        "  override-gpu --job <jobId>",
        "  pull-qc --job <jobId> [--out-dir ./tmp-qc]",
        "  approve --job <jobId> [--note <text>] [--no-push-reporting]",
      ].join("\n"),
    );
    return;
  }

  const client = getClient();

  if (cmd === "health") {
    console.log(JSON.stringify(await client.health(), null, 2));
    return;
  }

  if (cmd === "clients") {
    console.log(JSON.stringify(await client.listClients(), null, 2));
    return;
  }

  if (cmd === "sync-brand") {
    const fileFlag = getFlag("--file");
    const slugFlag = getFlag("--client");
    if (!fileFlag && !slugFlag) {
      throw new Error("Pass --client <slug> or --file <path/to/brand-kit.json>");
    }
    const brand = fileFlag
      ? BrandKitSchema.parse(JSON.parse(readFileSync(resolve(process.cwd(), fileFlag), "utf8")))
      : loadBrandKit(slugFlag!, REPO_ROOT);
    if (!brand.logoSrc.startsWith("http") && !brand.logoSrc.startsWith("r2:") && existsSync(brand.logoSrc)) {
      const up = await client.uploadBrandLogo(brand.slug, brand.logoSrc);
      brand.logoSrc = up.r2Ref;
    }
    const res = await client.upsertBrand(brand);
    console.log(JSON.stringify({ ok: true, brand: res.brand }, null, 2));
    return;
  }

  if (cmd === "migrate-brands") {
    const driveMapArg = getFlag("--drive-folder");
    const folderOverrides = new Map<string, string>();
    if (driveMapArg) {
      for (const pair of driveMapArg.split(",")) {
        const [slug, fid] = pair.split("=");
        if (slug && fid) folderOverrides.set(slug.trim(), fid.trim());
      }
    }
    const clientsDir = resolve(REPO_ROOT, "clients");
    const files = readdirSync(clientsDir).filter((f) => f.endsWith(".brand.json"));
    const migrated = [];
    for (const file of files) {
      const brand = BrandKitSchema.parse(JSON.parse(readFileSync(resolve(clientsDir, file), "utf8")));
      const logoLocal = resolve(REPO_ROOT, brand.logoSrc);
      if (!brand.logoSrc.startsWith("http") && !brand.logoSrc.startsWith("r2:") && existsSync(logoLocal)) {
        const up = await client.uploadBrandLogo(brand.slug, logoLocal);
        brand.logoSrc = up.r2Ref;
      }
      if (folderOverrides.has(brand.slug)) {
        brand.googleDriveFolderId = folderOverrides.get(brand.slug);
      }
      const res = await client.upsertBrand(brand);
      migrated.push(res.brand);
    }
    console.log(JSON.stringify({ ok: true, count: migrated.length, brands: migrated }, null, 2));
    return;
  }

  if (cmd === "list-assets") {
    const slug = getFlag("--client");
    if (!slug) throw new Error("--client is required");
    const res = await client.listClientAssets(slug, getFlag("--folder"));
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "inspect-asset") {
    const slug = getFlag("--client");
    const fileId = getFlag("--file-id");
    if (!slug || !fileId) throw new Error("--client and --file-id are required");
    const res = await client.inspectAsset(
      slug,
      fileId,
      getFlag("--out"),
      process.argv.includes("--force"),
    );
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === "sync-drive") {
    const slug = getFlag("--client");
    if (!slug) throw new Error("--client is required");
    const maxFiles = getFlag("--max-files") ? Number.parseInt(getFlag("--max-files")!, 10) : undefined;
    console.log(
      JSON.stringify(
        await client.syncDrive(slug, { maxFiles, force: process.argv.includes("--force") }),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "search-assets") {
    const slug = getFlag("--client");
    if (!slug) throw new Error("--client is required");
    const kind = getFlag("--kind") as "video" | "photo" | "audio" | undefined;
    console.log(
      JSON.stringify(
        await client.searchCatalog(slug, {
          q: getFlag("--q"),
          mediaKind: kind,
          unusedOnly: process.argv.includes("--unused"),
          approvedForAds: process.argv.includes("--ads"),
          usableForOutro: process.argv.includes("--outro"),
        }),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "view-asset") {
    const slug = getFlag("--client");
    const fileId = getFlag("--file-id");
    if (!slug || !fileId) throw new Error("--client and --file-id are required");
    console.log(JSON.stringify(await client.getCatalogAsset(slug, fileId), null, 2));
    return;
  }

  if (cmd === "curate-asset") {
    const slug = getFlag("--client");
    const fileId = getFlag("--file-id");
    if (!slug || !fileId) throw new Error("--client and --file-id are required");
    const adsFlag = getFlag("--ads");
    const outroFlag = getFlag("--outro");
    const statusFlag = getFlag("--status") as "active" | "favorite" | "rejected" | "archived" | undefined;
    console.log(
      JSON.stringify(
        await client.curateAsset(slug, fileId, {
          ...(adsFlag !== undefined ? { approvedForAds: adsFlag === "true" } : {}),
          ...(outroFlag !== undefined ? { usableForOutro: outroFlag === "true" } : {}),
          ...(statusFlag ? { curationStatus: statusFlag } : {}),
        }),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "coverage-gaps") {
    const slug = getFlag("--client");
    if (!slug) throw new Error("--client is required");
    console.log(JSON.stringify(await client.getCoverageGaps(slug), null, 2));
    return;
  }

  if (cmd === "insights") {
    const slug = getFlag("--client");
    if (!slug) throw new Error("--client is required");
    const days = Number.parseInt(getFlag("--days") ?? "90", 10) || 90;
    if (process.argv.includes("--sync")) {
      await client.syncPerformance(slug, days);
    }
    console.log(JSON.stringify(await client.getCreativeInsights(slug, days), null, 2));
    return;
  }

  if (cmd === "playbook") {
    const days = Number.parseInt(getFlag("--days") ?? "90", 10) || 90;
    console.log(JSON.stringify(await client.getAgencyPlaybook(days), null, 2));
    return;
  }

  if (cmd === "auto-draft") {
    const slug = getFlag("--client");
    const brief = getFlag("--brief");
    if (!slug || !brief) throw new Error("--client and --brief are required");
    console.log(
      JSON.stringify(
        await client.autoDraftStoryboard({
          client: slug,
          brief,
          pillar: getFlag("--pillar") || "edukasi",
          format: (getFlag("--format") as "reels" | "story_video" | "meta_ad") || "reels",
          targetDurationSec: Number.parseInt(getFlag("--duration") ?? "24", 10) || 24,
          preferUnused: !process.argv.includes("--allow-used"),
          forAds: process.argv.includes("--for-ads"),
          excludeDefects: ["dark_intro", "blur", "has_ac_unit"],
          save: process.argv.includes("--save"),
        }),
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === "upsert-spec") {
    const specPath = getFlag("--spec");
    if (!specPath) throw new Error("--spec is required");
    const spec = VideoSpecSchema.parse(JSON.parse(readFileSync(resolve(process.cwd(), specPath), "utf8")));
    const res = await client.upsertSpec(spec);
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }

  if (cmd === "render") {
    const jobId = getFlag("--job");
    if (!jobId) throw new Error("--job is required");
    const rawTarget = getFlag("--target");
    const target = rawTarget ? RenderTargetSchema.parse(rawTarget) : undefined;
    console.log(JSON.stringify(await client.renderJob(jobId, target), null, 2));
    return;
  }

  if (cmd === "batch-render") {
    const jobsArg = getFlag("--jobs");
    if (!jobsArg) throw new Error("--jobs <id1,id2,...> is required");
    const jobIds = jobsArg.split(",").map((s) => s.trim()).filter(Boolean);
    const rawTarget = getFlag("--target");
    const target = rawTarget ? RenderTargetSchema.parse(rawTarget) : undefined;
    console.log(JSON.stringify(await client.batchRender(jobIds, target), null, 2));
    return;
  }

  if (cmd === "override-gpu") {
    const jobId = getFlag("--job");
    if (!jobId) throw new Error("--job is required");
    console.log(JSON.stringify(await client.overrideGpu(jobId), null, 2));
    return;
  }

  if (cmd === "pull-qc") {
    const jobId = getFlag("--job");
    if (!jobId) throw new Error("--job is required");
    const outDir = getFlag("--out-dir") || resolve(process.cwd(), ".reelcraft-qc");
    console.log(JSON.stringify(await client.pullQc(jobId, outDir), null, 2));
    return;
  }

  if (cmd === "approve") {
    const jobId = getFlag("--job");
    if (!jobId) throw new Error("--job is required");
    const note = getFlag("--note");
    const pushToReporting = !process.argv.includes("--no-push-reporting");
    console.log(JSON.stringify(await client.approveJob(jobId, { note, pushToReporting }), null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
