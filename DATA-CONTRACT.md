# DATA-CONTRACT.md (ReelCraft)

> **Standar Acuan:** `Shared/policies/data/DATA-STANDARD.md` v1.0.0 | **Data Tier:** `Tier BI/DS Penuh` (`bi_ds_full`) | **Template:** v2

Kontrak data kanonik untuk **ReelCraft** (Cloud Media Library, Creative Attribution Engine, dan Hybrid Video Automation di Cloudflare Workers + Vectorize + Containers). Seluruh perubahan indexer media, atribusi kreatif, embedding/ASR/Vision, dan analitik wajib mematuhi file ini beserta skill `fd-data-engineering` v2.0.0, `fd-data-viz` v2.0.0, dan `fd-data-science-ai` v2.0.0.

## 1. Sumber Data, Idempotensi & Sync Ledger (`sync_runs`)

| Pipeline / Sumber | Cakupan Data | Idempotency Key | Aturan Deduplikasi & Partial Failure |
| :--- | :--- | :--- | :--- |
| Cloud Media Indexer (`src/cloud/media-indexer.ts`) | Google Drive crawl, 480p proxy, contact sheet, Whisper ASR, Vision, BGE-M3 Vectorize | `(workspace_id, source_file_id, content_hash)` | Crawl inkremental & idempoten; file dengan hash tidak berubah tidak di-transcode atau di-embed ulang. Satu file rusak tidak menghentikan batch crawl dan tidak menimpa data lama menjadi `0`. |
| Creative Attribution Engine (`src/cloud/attribution.ts`) | Relasi aset kreatif -> kampanye/performa | `(workspace_id, creative_id, metric_date, channel)` | `UPSERT` deterministik; jendela atribusi terdokumentasi eksplisit; watermark diperbarui setelah commit; partial failure menampilkan badge `"Data tertunda / terakhir sync HH:MM WIB"`. |

- **Tabel `sync_runs` Wajib:** Setiap eksekusi indexer dan attribution sync mencatat `started_at`, `finished_at`, `watermark`, `rows_in`, `status`, dan `error_code` dalam ISO-8601 WIB `+07:00`.
- **Catatan Fase Migrasi:** Implementasi tabel `sync_runs` serta konversi penulisan timestamp UTC `Z` -> WIB `+07:00` di `src/cloud/attribution.ts`, `src/cloud/media-indexer.ts`, dan `src/cloud/routes/lexicon.ts` dijadwalkan sebagai target migrasi fase berikutnya (tidak mengubah skema D1 atau kontrak API pada fase compliance awal ini).

## 2. Semantic Layer, Metrik Kanonik & Null vs Zero & Partial Coverage (`Overview == Detail == Export`)

- **Metrik Kanonik:** Metrik atribusi kreatif (*hook retention*, CTR, ROAS/konversi per elemen Creative DNA) wajib dihitung dengan rasio agregat `SUM(num) / SUM(den)` (dilarang `AVG(ratio)`), menyertakan denominator & ukuran sampel (`n`), serta berasal dari 1 query kanonik untuk Overview, Detail, dan Export.
- **Presisi Uang:** Nilai biaya/pendapatan iklan disimpan sebagai integer minor-unit (Rp bulat / USD micro-cents) dan ditampilkan dengan `tabular-nums` di UI.
- **Null vs Zero & Partial Coverage:**
  - `0` hanya untuk nilai terukur nol yang valid setelah sync selesai.
  - `null` (ditampilkan `-` di UI) untuk aset yang belum memiliki data performa iklan, belum selesai di-index, atau pembagi `0`/`null` (termasuk `delta_pct = null` bila baseline `0`/`null`).
  - `partial` (badge eksplisit saat `coverage_pct < 100%`) ketika sebagian sumber atau rentang tanggal belum selesai tersinkronisasi; dilarang menyamarkan data parsial sebagai `0` atau penuh.

## 3. Batas Workspace & Timezone WIB (`+07:00`)

- **Isolasi Workspace & Hak Aset:** Seluruh query D1 dan pencarian semantik Cloudflare Vectorize wajib memfilter `workspace_id` (dan menghormati flag kurasi/hak pakai aset).
- **Timezone WIB `+07:00`:** Seluruh penulisan timestamp baru wajib memakai format ISO-8601 offset WIB (`+07:00`, mis. `2026-12-27T18:35:00+07:00`). Record legacy berformat `Z`/UTC dinormalkan ke `+07:00` di layer reader tanpa migrasi destruktif.
- **Boundary Periode & Compare Mode:** Preset rentang tanggal (`Hari ini`, `Kemarin`, `7d`, `14d`, `30d`, `90d`, `MTD`, `Bulan lalu`, `Custom from-to`) dihitung pada WIB (`+07:00`) atau `org.timezone`. Dashboard Insights memakai 1 Date Picker + Compare Mode (`none`, `previous_period`, `year_over_year`, `custom`).

## 4. Visualisasi Data & Interaksi BI (`fd-data-viz`)

- **Engine & Token:** Chart Web memakai Apache ECharts `6.x` tree-shaken dengan token CSS `--ds-chart-*` (0 raw hex, 0 radar, 0 false smooth, 0 hand-rolled SVG chart, 0 donut > 5 slice).
- **Katalog & Aksesibilitas:** Gunakan katalog chart baku, Overview maks 4-5 kartu KPI (`<= 5` detik scan), URL-synced filter state, dan fallback a11y (`aria-label`/`sr-only`).

## 5. Kontrak AI, Multimodal & ML (`fd-data-science-ai`)

- **Zero Fake-AI:** Skor Creative DNA, rekomendasi hook, atau pencarian semantik wajib berasal dari pipeline nyata (Workers AI Vision / Whisper / BGE-M3 / data atribusi aktual), bukan angka dummy.
- **Statistik Robust:** Outlier performa kreatif memakai Median + Tukey Fence (`Q3 + 1.5*IQR`) / MAD (dilarang `2x avg`) dengan badge `n < 10` saat ukuran sampel kecil.
- **Offline Eval & Budget:** Perubahan prompt, model vision/ASR, atau skema embedding wajib diuji pada set *golden* media/query, disertai pengukuran latency P95 dan estimasi biaya (Workers AI / RunPod GPU).
- **Structured Output & Fallback:** Output LLM untuk planning/JSON composition (`SceneComposer`) wajib divalidasi dengan schema ketat (`npm run validate`) dan punya fallback deterministik aman saat provider timeout.

## 6. Governance, Snapshot, Entity Registry & SLI Performa

- **RBAC & Keamanan:** Default-deny RBAC server-side (`owner` / `ops_editor` / `viewer`) + filter `workspace_id`; tabel analitik dan log bebas PII/secret mentah.
- **Manual Override & Safe Export:** Pisahkan `auto_*` dari `manual_*` + `updated_by` + `updated_at` (`+07:00`). Export CSV/PDF memakai 1 query kanonik + sanitasi formula-injection (`=`, `+`, `-`, `@`).
- **Revisi Historis & Entity Registry:** Kebijakan snapshot `recompute_versioned` (`formula_version`) mengikuti registry workspace (`repo_slug: reelcraft`, `work_type: core_product`, `data_tier: bi_ds_full`).
- **SLI Performa:** 0 `SELECT *` di endpoint analitik, indeks tanggal/`workspace_id` wajib, p95 dashboard `<= 500ms`, cursor pagination untuk detail/export.

## 7. Gerbang Verifikasi Wajib

1. Uji idempotensi **2x run** pada media indexer & attribution sync (jumlah baris & metrik identik 100%, `sync_runs` tercatat).
2. Uji validasi schema spec render (`npm run validate`), isolasi `workspace_id` di Vectorize, boundary WIB `+07:00`, `null` vs `0` vs `partial`, dan fallback saat AI provider gagal.
3. Lolos `fd-check-data-hygiene`, `fd-check-frontend-hygiene`, `fd-check-backend-hygiene`, dan **Data & Metrics Auditor Pass** (`fd-adversarial-review`) sebelum `in review`.
