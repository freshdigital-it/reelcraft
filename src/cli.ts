import { resolve } from "node:path";
import { REPO_ROOT, runRenderPipeline } from "./pipeline.js";
import { searchAllStock, type StockMediaKind } from "./stock.js";
import { validateVideoSpec } from "./validator.js";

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

  const specArg = getArg("--spec");
  if (!specArg) {
    console.error(
      "Usage:\n  npm run render -- --spec <path/to/video-spec.json> [--validate-only] [--concurrency 2]\n  npm run render -- --stock-search \"car detailing\" [--kind video|photo]",
    );
    process.exit(1);
  }

  const specPath = resolve(process.cwd(), specArg);
  const validateOnly = process.argv.includes("--validate-only");
  const concurrency = Number.parseInt(getArg("--concurrency", "2") ?? "2", 10);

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

  const result = await runRenderPipeline(specPath, { concurrency });
  console.log(`QC Report: ${JSON.stringify(result.qcReport)}`);
  console.log(`DONE: ${result.finalMp4}\nContact Sheet: ${result.contactSheet}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
