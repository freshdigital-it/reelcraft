# DATA-CONTRACT.md (ReelCraft)

Canonical data contract for **ReelCraft** (Cloud Media Library, Creative Attribution Engine, and Hybrid Video Automation on Cloudflare Workers + Vectorize + Containers). Any change to media indexing, attribution queries, embedding/ASR/Vision pipelines, or AI planning must follow this contract along with `fd-data-engineering`, `fd-data-viz`, and `fd-data-science-ai`.

## 1. Ingestion, Idempotency & Indexing

| Pipeline / Source | Scope | Idempotency Key | Integrity & Backfill Rules |
| :--- | :--- | :--- | :--- |
| Cloud Media Indexer (`src/cloud/media-indexer.ts`) | Incremental media crawl, 480p proxy, contact sheets, Whisper ASR, Vision, BGE-M3 Vectorize | `(workspace_id, source_file_id, content_hash)` | Incremental and 2x-run idempotent; unchanged `content_hash` skips re-transcode/re-embed. A single corrupt file must not abort the batch. |
| Creative Attribution Engine (`src/cloud/attribution.ts`) | Creative asset to campaign performance joins | `(workspace_id, creative_id, metric_date, channel)` | Deterministic `UPSERT`; attribution window must be explicitly documented. |

## 2. Workspace Isolation, Timezone & `null` vs `0`

- **Workspace & Rights Isolation:** Every DB query and Cloudflare Vectorize semantic search must filter by `workspace_id` and respect curation/rights flags.
- **UTC & `null` Integrity:** Store timestamps in **UTC**. Unindexed assets or creatives without ad performance data must remain `null` (not synthetic `0`).

## 3. Canonical Metrics (`Overview == Detail`)

- Creative attribution metrics (hook retention, CTR, conversion/ROAS by Creative DNA element) must be computed from a single canonical query (`SUM(numerator) / SUM(denominator)`) and include sample size (`n`).

## 4. Multimodal, ML & AI Contract (`fd-data-science-ai`)

- **Zero Fake-AI:** Creative DNA scores, hook insights, and semantic search results must come from real pipelines (Workers AI Vision / Whisper / BGE-M3 / actual attribution data), never hardcoded or dummy values.
- **Offline Evals & Cost Budget:** Changes to prompts, vision/ASR models, or embedding schemas require a golden evaluation set with measured latency and cost estimates (Workers AI / GPU runner).
- **Structured Output & Fallback:** LLM-generated composition specs (`SceneComposer`) must pass strict schema validation (`npm run validate`) with a safe deterministic fallback on provider timeout or invalid output.

## 5. Verification Gates

1. Run-twice idempotency tests on media indexing and attribution sync.
2. Schema validation (`npm run validate`), `workspace_id` isolation tests on Vectorize, and provider-failure fallback tests.
3. Pass the **Data & Metrics Auditor Pass** (`fd-adversarial-review`) before review.
