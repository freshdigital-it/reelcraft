# PRODUCT.md (ReelCraft)

Kontrak produk kanonik untuk **ReelCraft Web Studio & 3D Motion Workflow** (`CU-z8tj1jbwa3`).

## 1. Posisi Produk

ReelCraft adalah platform otomasi video hibrida (**FFmpeg + Remotion + Blender**) dengan **Cloud Media Library**, **Creative Attribution Engine**, dan **Web Studio Dashboard** (`@remotion/player`) yang berjalan di Cloudflare Workers + D1 + R2 + Vectorize + Containers.

- **Model Interaksi:** Hybrid AI-First Studio. Agent membuat draft (VO, storyboard JSON, scene Blender modular). Manusia memakai Web Studio untuk review Gate 1 (VO), Gate 2 (3D Contact Sheet), polish timeline/3D, lalu approve dan export.
- **Mode Deployment:**
  - **Standalone (`/`):** Autentikasi D1 (email/password, Google OAuth, 2FA TOTP), multi-workspace RBAC, API key (`rc_...`).
  - **Trusted-Proxy Embed (`/studio/`):** Di-proxy oleh host portal (`reporting-freshdigital` / `reksa-marketing`) dengan HMAC `X-Studio-Auth-*`, meta `studio-ui-context`, dan host theme tokens (`--primary`, `--accent`, `--font`).

## 2. Arsitektur Routing (React Router v7, basename-friendly `/` & `/studio/`)

| Route | Halaman | Tujuan Utama |
| :--- | :--- | :--- |
| `/` | Entry Redirector | Membaca workspace aktif atau legacy query (`?tenant=&job=&remixAd=&returnTo=`) dan mengarahkan ke route kanonik. |
| `/w/:clientSlug/projects` | Projects & Gate Queue | Landing default. Filter & antrean status: `Draft`, `VO Review`, `3D Contact Sheet`, `Rendering`, `QC Ready`, `Approved`. |
| `/w/:clientSlug/projects/:jobId` | Project Studio Editor | 4-Stage Guided Stepper (`?stage=vo|3d|timeline|qc`). |
| `/w/:clientSlug/library` | Media & 3D Library | Video/Foto Google Drive + Katalog Aset 3D (`.glb`, `.fbx`, `.blend`) + Auto-Draft. |
| `/w/:clientSlug/insights` | Creative Insights | Creative Attribution & Winning Patterns (`n >= 5`, client-relative). |
| `/w/:clientSlug/settings` | Workspace Settings | Brand Kit, Pronunciation Lexicon per klien, dan Blender Presets. |

## 3. 4-Stage Guided Stepper (Editor)

1. **Stage 1 (`vo`): Script & VO (Gate 1)** - Edit script/`voText`, kelola penerapan Pronunciation Lexicon, preview audio MP3 VO, dan Approve Gate 1.
2. **Stage 2 (`3d`): 3D & Contact Sheet (Gate 2)** - Konfigurasi scene `blender-3d` (preset JSON, aset `.glb`/`.blend`, `transparentBg`, `AgX`, engine/samples), generate & review 1x Contact Sheet 2x2 512px, dan Approve Gate 2.
3. **Stage 3 (`timeline`): Timeline & Polish** - Multi-track timeline, interactive stage `@remotion/player`, inspector properties + keyframe bezier, Undo/Redo, dan dirty-state guard.
4. **Stage 4 (`qc`): QC & Export** - Hasil `qc-report.json`, pilih render target (`auto`, `cloudflare`, `local-mac`, `cloud-gpu`), preview MP4, dan Approve + push webhook.

Navigasi antar stage bersifat *soft-gate*: pengguna tetap bebas melompat antar stage, namun UI menampilkan indikator jelas jika gate sebelumnya belum disetujui.

## 4. Kontrak Integrasi Host (`contract/v1.json`)

- Semua endpoint API wajib tetap berada di bawah `/api/v1/*` (alias `/api/*`).
- Header HMAC `X-Studio-Auth-*` dan webhook `render.approved` / `render.failed` tidak boleh mengalami breaking change.
- Legacy deep-link `/studio?tenant=...&job=...&remixAd=...&returnTo=...` wajib otomatis di-redirect ke route kanonik `/studio/w/:clientSlug/...`.
- Banner kembali ke task (`returnUrl`) tetap aktif setelah video disetujui.

## 5. UX Mobile (Review & Quick-Edit Companion)

Pada viewport mobile (`<= 900px`), ReelCraft berfokus pada alur review cepat:
- Projects & gate queue.
- Play & approve Gate 1 (VO) serta Gate 2 (Contact Sheet).
- Edit teks/headline cepat dan reorder scene.
- Trigger render standar dan Final Approve.
