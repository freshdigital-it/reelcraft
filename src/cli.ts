import { existsSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { renderBlenderAsset } from "./blender.js";
import { REPO_ROOT, runRenderPipeline } from "./pipeline.js";
import { verifyFinalOutput } from "./qc.js";
import { searchAllStock, type StockMediaKind } from "./stock.js";
import { BlenderSpecSchema } from "./types.js";
import { loadBrandKit, resolveAssetPath, validateStaticDesignSpec, validateVideoSpec } from "./validator.js";

function getArg(flag: string, fallback?: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

async function main(): Promise<void> {
  const stockQuery = getArg("--stock-search");
  if (stockQuery) {
    const kind = (getArg("--kind", "video") ?? "video") as StockMediaKind;
    const res = await searchAllStock(stockQuery, kind);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const blenderStillArg = getArg("--blender-still");
  if (blenderStillArg) {
    const bSpecPath = resolve(process.cwd(), blenderStillArg);
    const outArg = getArg("--out", "./blender-still.png")!;
    const outPngPath = resolve(process.cwd(), outArg);
    const clientSlug = getArg("--client");
    const brand = clientSlug ? loadBrandKit(clientSlug, REPO_ROOT) : undefined;
    const rawBSpec = JSON.parse(readFileSync(bSpecPath, "utf8"));
    const bSpec = BlenderSpecSchema.parse({ ...rawBSpec, outputKind: "png" });
    const bBaseDir = dirname(bSpecPath);
    mkdirSync(dirname(outPngPath), { recursive: true });
    const workTmp = dirname(outPngPath);
    const baseNoExt = outPngPath.replace(/\.png$/i, "");
    const res = renderBlenderAsset({
      sceneId: "still-3d",
      blender: bSpec,
      workDir: workTmp,
      outPathBase: baseNoExt,
      resolvedSceneBlendPath: bSpec.sceneSrc ? resolveAssetPath(bSpec.sceneSrc, bBaseDir) : undefined,
      resolvedModelPath: bSpec.modelSrc ? resolveAssetPath(bSpec.modelSrc, bBaseDir) : undefined,
      resolvedScriptPath: bSpec.scriptSrc ? resolveAssetPath(bSpec.scriptSrc, bBaseDir) : undefined,
      accentHex: brand?.primaryColor,
    });
    if (resolve(res.outputPath) !== resolve(outPngPath)) {
      copyFileSync(res.outputPath, outPngPath);
    }
    console.log(JSON.stringify({ ok: true, outputPath: outPngPath, format: res.format }, null, 2));
    return;
  }

  const staticSpecArg = getArg("--static-spec");
  if (staticSpecArg) {
    const staticPath = resolve(process.cwd(), staticSpecArg);
    const { spec, brand, errors } = validateStaticDesignSpec(staticPath, REPO_ROOT);
    if (errors.length > 0) {
      console.error("Static design validation failed:");
      for (const err of errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(
      `Validated static design spec: jobId=${spec.jobId}, client=${brand.slug}, format=${spec.format}, slides=${spec.slides.length}`,
    );
    return;
  }

  const specArg = getArg("--spec");
  if (!specArg) {
    console.error(
      [
        "Usage:",
        "  npm run render -- --spec <path/to/video-spec.json> [--validate-only] [--concurrency 2] [--vision-attestation <path.json>]",
        "  npm run validate -- --static-spec <path/to/static-spec.json>",
        "  npm run render -- --blender-still <path/to/blender-spec.json> --out <out.png> [--client <slug>]",
        '  npm run render -- --stock-search "car detailing" [--kind video|photo]',
      ].join("\n"),
    );
    process.exit(1);
  }

  const specPath = resolve(process.cwd(), specArg);
  const validateOnly = process.argv.includes("--validate-only");
  const qcOnly = process.argv.includes("--qc-only");
  const concurrency = Number.parseInt(getArg("--concurrency", "2") ?? "2", 10);
  const visionAttestationPath = getArg("--vision-attestation")
    ? resolve(process.cwd(), getArg("--vision-attestation")!)
    : undefined;

  if (validateOnly) {
    const { spec, brand, scenes, errors } = validateVideoSpec(specPath, REPO_ROOT);
    if (errors.length > 0) {
      console.error("Validation failed:");
      for (const err of errors) console.error(`  - ${err}`);
      process.exit(1);
    }
    console.log(
      `Validated spec: jobId=${spec.jobId}, client=${brand.slug}, template=${spec.template}, scenes=${scenes.length}`,
    );
    return;
  }

  if (qcOnly) {
    const { spec, brand, scenes, errors } = validateVideoSpec(specPath, REPO_ROOT);
    if (errors.length > 0) {
      throw new Error(`Validation failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
    }
    const jobDir = resolve(REPO_ROOT, "jobs", spec.jobId);
    const finalMp4 = resolve(jobDir, `${spec.jobId}.mp4`);
    const contactSheet = resolve(jobDir, `${spec.jobId}-contact-sheet.png`);
    const metaPath = resolve(jobDir, "vo-meta.json");
    const prevReportPath = resolve(jobDir, "qc-report.json");
    const voMeta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : {};
    const prevQc = existsSync(prevReportPath) ? JSON.parse(readFileSync(prevReportPath, "utf8")) : {};
    const qcReport = await verifyFinalOutput(finalMp4, {
      contactSheetPath: contactSheet,
      brand,
      spec,
      scenes,
      baseDurSec: prevQc.baseDurSec,
      voSpokenEndSec: prevQc.voSpokenEndSec,
      voAsrReport: voMeta.asrReport,
      visionAttestationPath,
    });
    writeFileSync(prevReportPath, JSON.stringify({ ...qcReport, contactSheet }, null, 2));
    if (!qcReport.passed) {
      throw new Error(`QC failed: ${qcReport.reasons.join("; ")}`);
    }
    console.log(`QC Report: ${JSON.stringify(qcReport)}`);
    return;
  }

  const result = await runRenderPipeline(specPath, { concurrency, visionAttestationPath });
  console.log(`QC Report: ${JSON.stringify(result.qcReport)}`);
  console.log(`DONE: ${result.finalMp4}\nContact Sheet: ${result.contactSheet}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
