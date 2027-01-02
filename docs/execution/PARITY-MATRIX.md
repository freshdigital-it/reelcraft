# PARITY-MATRIX.md (ReelCraft Web Studio & 3D Workflow)

Kontrak eksekusi anti-compaction untuk `reelcraft`. Setiap kontributor wajib membaca file ini sebelum mulai dan memperbarui status hanya dengan bukti verifikasi nyata menggunakan status jujur **`DONE_VERIFIED` | `PARTIAL_HIDDEN` | `NOT_STARTED`**.

## Invarian Wajib (Tidak Boleh Rusak)

1. **Contract v1 (`contract/v1.json`):** Endpoint `/api/v1/*`, header `X-Studio-Auth-*`, webhook `render.approved`/`render.failed`, dan `ALLOW_PUBLIC_SIGNUP=false` tetap lulus seluruh test.
2. **Legacy Query Redirect:** `/studio?tenant=...&job=...&remixAd=...&returnTo=...` dan `/?view=...` otomatis redirect ke route kanonik `/w/:clientSlug/...`.
3. **Host Brand Tokens:** `<style id="studio-host-tokens">` (`--primary`, `--primary-hover`, `--accent`, `--font`) tetap meng-override tema saat di-embed.
4. **Audio/VO-First & 3D Hygiene:** Loudness akhir `-16.0 LUFS` / True Peak `<= -2.0 dBTP`, `verifyBlenderOutputHygiene`, dan contact sheet 2x2 512px tetap berjalan.
5. **Repo Separation:** Tidak ada file internal `jobs/` atau brand klien yang ikut masuk ke repo publik `reelcraft`.
6. **Staging Isolation:** `wrangler.staging.jsonc` memiliki `0` overlap binding D1/R2/Vectorize/name dengan `wrangler.jsonc` dan memancarkan `X-Robots-Tag: noindex, nofollow` pada seluruh jalur respons saat `STAGING_NOINDEX="true"`.

## Matriks Slice Eksekusi

| ID | Slice | Pemilik Area | Kriteria Lulus (Bukti) | Status |
| :--- | :--- | :--- | :--- | :--- |
| S1 | Migrasi D1 `0004_gates_lexicon_presets.sql` + tipe schema | `migrations/`, `src/types.ts` | Migrasi valid, Zod schema VO Gate, 3D Gate, Lexicon, BlenderPreset + unit test lulus | `DONE_VERIFIED` |
| S2 | Integrasi `containers/blender/presets/` & contact sheet ke `src/blender.ts` | `containers/blender/presets/`, `src/blender.ts` | Preset ter-load deterministik, contact sheet generator terhubung, unit test lulus | `DONE_VERIFIED` |
| S3 | Pecah `src/cloud/api.ts` per domain + endpoint baru (`/api/v1/*`) | `src/cloud/routes/*`, `src/cloud/api.ts` | `api.ts` ringkas (< 250 LOC), modul domain terpisah (`vo-generate.ts`, `contact-sheet-generate.ts`, `gate-artifact-helpers.ts`), unit & integration tests lulus | `DONE_VERIFIED` |
| S4 | Design System (`oklch` + Tailwind v4) & `AppShell` | `web/src/design-system/`, `web/src/layout/` | Primitives dasar + theme sync host tokens + dark/light mode (`fd-check-ui-taste`: 0 error) | `DONE_VERIFIED` |
| S5 | Routing (React Router, basename `/` & `/studio/`) + State (TanStack Query + Zustand Undo/Redo + dirty guard) | `web/src/router.tsx`, `web/src/stores/`, `web/src/queries/` | Back/Forward, legacy query forward (`returnTo`/`remixAd`/`theme`/`lang`), fail-closed auth UI, Undo/Redo & dirty guard teruji | `DONE_VERIFIED` |
| S6 | Golden Page: Projects & Gate Queue (`/w/:clientSlug/projects`) | `web/src/features/projects/` | Pipeline status, gate queue, filter, 5-state resilience (`?__state=`) terverifikasi | `DONE_VERIFIED` |
| S7 | Project Studio Editor 4-Stage (`/w/:clientSlug/projects/:jobId`) | `web/src/features/editor/` | Stage VO, 3D & Contact Sheet, Timeline (`.workspace-grid` 3-col fixed), QC & Export terverifikasi | `DONE_VERIFIED` |
| S8 | Library (Media + 3D Assets), Insights (Apache ECharts) & Settings (Brand Kit + Lexicon + Presets) | `web/src/features/{library,insights,settings}/` | Katalog aset 3D, Auto-Draft, Attribution wrapper + ECharts InsightsView, CRUD Brand Kit/Lexicon/Presets (split < 480 LOC) | `DONE_VERIFIED` |
| S9 | Mobile Review & Quick-Edit Companion (`<= 900px`) | `web/src/features/mobile/` | 4 tab (`VO`, `3D`, `Scenes`, `QC & Export`), touch target `>= 44px`, quick text/reorder, render & approve | `DONE_VERIFIED` |
| S10 | Verifikasi akhir (`verify:ui`, `verify:all`, CI D1 `0005`, & `docs/INDEX.md`) + P0-3 Gate Generation | `scripts/verify-ui.mjs`, `src/cloud/routes/vo-generate.ts`, `src/cloud/routes/contact-sheet-generate.ts`, `src/cloud/routes/gate-artifact-helpers.ts`, `web/src/features/editor/`, `.github/workflows/ci.yml`, `docs/INDEX.md` | P0-3 VO & Contact Sheet endpoint + UI teruji Digital Twin loopback, CI uji migrasi `0001..0005`, `verify:ui` PNG PASS; `axe-core` masih `NOT_RUN` | `PARTIAL_HIDDEN` |
| S11 | Sync bersih ke repo publik `reelcraft` & deploy/migrasi remote | `reelcraft`, Cloudflare D1/Worker | Membutuhkan persetujuan owner + scrub aset klien dan dokumen internal | `PARTIAL_HIDDEN` |
| S12 | Wave 3-5: `Permissions-Policy`, katalog `workspace_3d_assets` E2E, guard `409` queued/active `render_runs`, ErrorBoundary, & Standards Hygiene 0/0/0 | `src/cloud/security-headers.ts`, `src/cloud/routes/assets-3d.ts`, `web/src/features/{library,editor}/`, `scripts/verify-standards.mjs`, `docs/DATA-CONTRACT.md` | Seluruh unit/security/negative tests lulus, `verify:standards --full` 0/0/0 error, `fd-check-eng-hygiene` 0 error/0 warn; `axe-core` & live provider smoke `NOT_RUN` | `PARTIAL_HIDDEN` |
| S13 | Staging Readiness: `wrangler.staging.jsonc` (0 prod overlap), `X-Robots-Tag: noindex, nofollow`, & `.githooks/pre-push` | `wrangler.staging.jsonc`, `package.json`, `src/cloud/{env,security-headers,worker,api}.ts`, `.githooks/pre-push`, `docs/execution/PARITY-MATRIX.md`, `tests/staging-readiness.test.ts` | Config staging terisolasi + `cf:staging:dry-run` PASS + unit test `X-Robots-Tag` & 0-overlap PASS + `.githooks/pre-push` exit 0; remote D1/R2/Vectorize staging provisioning & live smoke masih `NOT_RUN` (pintu satu arah) | `PARTIAL_HIDDEN` |
| S14 | ElevenLabs Real-Time Usage & Cost Hook | `src/ledger-hook.ts`, `src/elevenlabs.ts`, `src/cloud/env.ts`, `src/cloud/routes/vo-generate.ts`, `.env.example`, `tests/elevenlabs-ledger-hook.test.ts` | Header parser (`character-cost`/`xi-character-cost`/`request-id`), payload Zod 14-field ketat, SSRF guard, fail-open `<= 3s`, cache-hit skip, & loopback Digital Twin test PASS | `DONE_VERIFIED` |
