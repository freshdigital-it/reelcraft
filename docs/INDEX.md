# docs/INDEX.md

Canonical documentation map for the `reelcraft` repository.

## Product, Design & Data Contracts

- [README.md](../README.md): overview, quickstart, and primary CLI commands.
- [AGENTS.md](../AGENTS.md): repository guidelines for contributors and automation agents.
- [PRODUCT.md](../PRODUCT.md): Web Studio product contract, Auth/Embed modes, and 4-stage workflow.
- [DESIGN.md](../DESIGN.md): `oklch` design tokens, host token compatibility, and UI standards.
- [GLOSSARY.md](../GLOSSARY.md): canonical domain definitions (Job, Gate 1 VO, Gate 2 Contact Sheet, TrustedProxy, Lexicon).
- [DATA-CONTRACT.md](../DATA-CONTRACT.md): multi-tenant schema invariants, daily attribution (`metric_date`), and `null != 0` contract.

## Execution & Verification

- [docs/execution/PARITY-MATRIX.md](./execution/PARITY-MATRIX.md): slice execution matrix and verification status.
- [contract/v1.json](../contract/v1.json): `/api/v1/*` contract, HMAC headers, and webhook events.
- [migrations/](../migrations/): sequential D1 migrations (`0001_init.sql` through `0005_tenant_scoped_daily_attribution.sql`).
- [scripts/verify-ui.mjs](../scripts/verify-ui.mjs): headless Playwright gate (`1280x800` & `390x844`, Light/Dark, `?__state=`, `/studio/` embed).
- [scripts/verify-ui-fixtures.mjs](../scripts/verify-ui-fixtures.mjs): inline loopback mock fixtures for `verify:ui`.
- [.github/workflows/ci.yml](../.github/workflows/ci.yml): CI workflow covering typecheck, Vitest, SPA build, local D1 SQLite `0001..0005` migration check, and Worker dry-run.

## Primary Code Areas

- `src/cloud/api.ts` & `src/cloud/routes/`: modular Cloudflare Worker API (`vo-generate.ts`, `contact-sheet-generate.ts`, `gate-artifact-helpers.ts`, `gates.ts`, `lexicon.ts`, `blender-presets.ts`).
- `src/vo-normalizer.ts` & `src/elevenlabs.ts`: dual-layer pronunciation normalizer & ASR verification gate.
- `src/blender.ts`, `src/blender-presets.ts`, & `containers/blender/`: 3D presets and 2x2 contact sheet (`512px`) rendering.
- `web/src/`: React + Vite + TanStack Query + Zustand Web Studio SPA.
- `tests/`: unit, contract, remediation, and loopback Digital Twin test suites.
