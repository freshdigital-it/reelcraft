#!/usr/bin/env node
/**
 * Local CI Gate for engineering standards:
 * runs fd-check-data-hygiene, fd-check-frontend-hygiene, and fd-check-backend-hygiene.
 * Defaults to --changed-only on the current repository; pass --full to override.
 * Fail-closed: exits non-zero if any gate fails or its CLI is unavailable.
 */

import { spawnSync } from "node:child_process";

const extraArgs = process.argv.slice(2);
const hasModeFlag = extraArgs.some(
  (arg) => arg === "--full" || arg === "--changed-only",
);
const gateArgs = hasModeFlag ? [...extraArgs, "."] : ["--changed-only", ...extraArgs, "."];

const gates = [
  "fd-check-data-hygiene",
  "fd-check-frontend-hygiene",
  "fd-check-backend-hygiene",
];

const results = [];
let failed = false;

for (const cmd of gates) {
  console.log(`\n=== ${cmd} ${gateArgs.join(" ")} ===`);
  const res = spawnSync(cmd, gateArgs, {
    stdio: "inherit",
    shell: false,
  });

  if (res.error) {
    console.error(`[FAIL] ${cmd}: ${res.error.message}`);
    results.push({ cmd, status: "FAIL", code: 1 });
    failed = true;
    continue;
  }

  const code = typeof res.status === "number" ? res.status : 1;
  const status = code === 0 ? "PASS" : "FAIL";
  results.push({ cmd, status, code });
  if (code !== 0) {
    failed = true;
  }
}

console.log("\n=== Standards Gate Summary ===");
for (const r of results) {
  console.log(`- ${r.cmd}: ${r.status} (exit ${r.code})`);
}

if (failed) {
  process.exit(1);
}
