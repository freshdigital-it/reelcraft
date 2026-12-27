# PARITY-MATRIX.md (ReelCraft Web Studio & 3D Workflow)

Kontrak eksekusi untuk perombakan Web Studio & Workflow 3D Motion. Setiap perubahan status hanya memakai bukti verifikasi nyata (`PASS`, `HOLD`, `FAIL`, `NOT_RUN`).

## Invarian Wajib (Tidak Boleh Rusak)

1. **Contract v1 (`contract/v1.json`):** Endpoint `/api/v1/*`, header `X-Studio-Auth-*`, webhook `render.approved`/`render.failed`, dan `ALLOW_PUBLIC_SIGNUP=false` tetap lulus seluruh test.
2. **Legacy Query Redirect:** `/studio?tenant=...&job=...&remixAd=...&returnTo=...` dan `/?view=...` otomatis redirect ke route kanonik `/w/:clientSlug/...`.
3. **Host Brand Tokens:** `<style id="studio-host-tokens">` (`--primary`, `--primary-hover`, `--accent`, `--font`) tetap meng-override tema saat di-embed.
4. **Audio/VO-First & 3D Hygiene:** Loudness akhir `-16.0 LUFS` / True Peak `<= -2.0 dBTP`, `verifyBlenderOutputHygiene`, dan contact sheet 2x2 512px tetap berjalan.
5. **Repo Separation:** Tidak ada file internal `jobs/` atau brand klien yang ikut masuk ke `reelcraft-public`.

## Matriks Slice Eksekusi

| ID | Slice | Pemilik Area | Kriteria Lulus (Bukti) | Status |
| :--- | :--- | :--- | :--- | :--- |
| S1 | Migrasi D1 `0004_gates_lexicon_presets.sql` + tipe schema | `migrations/`, `src/types.ts` | Migrasi valid, Zod schema VO Gate, 3D Gate, Lexicon, BlenderPreset + unit test | `PASS` |
| S2 | Integrasi `containers/blender/presets/` & contact sheet ke `src/blender.ts` | `containers/blender/presets/`, `src/blender.ts` | Preset ter-load deterministik, contact sheet generator terhubung, test lulus | `PASS` |
| S3 | Pecah `src/cloud/api.ts` per domain + endpoint baru (`/api/v1/*`) | `src/cloud/routes/*`, `src/cloud/api.ts` | `api.ts` 224 LOC, modul domain terpisah (termasuk `vo-generate.ts`, `contact-sheet-generate.ts`, `gate-artifact-helpers.ts`), unit & integration tests lulus | `PASS` |
| S4 | Design System (`oklch` + Tailwind v4) & `AppShell` | `web/src/design-system/`, `web/src/layout/` | Primitives dasar + theme sync host tokens + dark/light mode (`fd-check-ui-taste`: 0 error) | `PASS` |
| S5 | Routing (React Router, basename `/` & `/studio/`) + State (TanStack Query + Zustand Undo/Redo + dirty guard) | `web/src/router.tsx`, `web/src/stores/`, `web/src/queries/` | Back/Forward, legacy query forward (`returnTo`/`remixAd`/`theme`/`lang`), fail-closed auth UI, Undo/Redo & dirty guard | `PASS` |
| S6 | Golden Page: Projects & Gate Queue (`/w/:clientSlug/projects`) | `web/src/features/projects/` | Pipeline status, gate queue, filter, 5-state resilience (`?__state=`) | `PASS` |
| S7 | Project Studio Editor 4-Stage (`/w/:clientSlug/projects/:jobId`) | `web/src/features/editor/` | Stage VO, 3D & Contact Sheet, Timeline (`.workspace-grid` 3-col fixed), QC & Export | `PASS` |
| S8 | Library (Media + 3D Assets), Insights & Settings (Brand Kit + Lexicon + Presets) | `web/src/features/{library,insights,settings}/` | Katalog aset 3D, Auto-Draft, Attribution wrapper, CRUD Lexicon & Presets (split < 480 LOC) | `PASS` |
| S9 | Mobile Review & Quick-Edit Companion (`<= 900px`) | `web/src/features/mobile/` | 4 tab (`VO`, `3D`, `Scenes`, `QC & Export`), touch target `>= 44px`, quick text/reorder, render & approve | `PASS` |
| S10 | Verifikasi akhir (`verify:ui`, `verify:all`, CI D1 `0005`, `docs/INDEX.md`) + P0-3 Gate Generation | `scripts/verify-ui.mjs`, `scripts/verify-ui-fixtures.mjs`, `src/cloud/routes/{vo-generate,contact-sheet-generate,gate-artifact-helpers}.ts`, `web/src/features/editor/`, `.github/workflows/ci.yml`, `docs/INDEX.md` | `typecheck`, `vitest`, `studio:build`, `wrangler --dry-run`, `verify:ui` (15 PNG; `axe-core: NOT_RUN`), CI uji migrasi `0001..0005`, `fd-check-ui-taste` 0 error | `PASS` (parsial; `axe-core` `NOT_RUN`) |
