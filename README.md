# ReelCraft

Open-source hybrid video automation platform (**FFmpeg + Remotion + Blender Containers**), **Cloud Media Library**, **Creative Attribution Engine**, and **Web Studio Dashboard** (`@remotion/player`) built on Cloudflare Workers.

## Key Capabilities

1. **Video Execution & Web Studio (`web/`, `src/remotion/`, `containers/`)**
   - JSON-driven composition (`SceneComposer`, `ReelsShowcase`, `ReelsBeforeAfter`, `ReelsListicle`), word-level dynamic subtitles, and multi-track audio mixing with automatic sidechain ducking (`-16.0 LUFS`, `<= -2.0 dBTP`).
   - Hybrid render routing across Cloudflare Containers (`Dockerfile.remotion`, `Dockerfile.blender`), local Mac runner daemon (`npm run runner:mac`), and optional RunPod Serverless GPU override.
2. **100% Cloud Media Library (`src/cloud/media-indexer.ts`)**
   - Incremental Google Drive crawl, 480p proxy transcoding, 1 fps contact sheets, Workers AI Vision + Whisper ASR + BGE-M3 embeddings indexed in Cloudflare Vectorize, plus curation & rights flags.
3. **Creative DNA & Attribution Engine (`src/cloud/attribution.ts`, `src/cloud/planning-tools.ts`)**
   - Rolling 90-day client-relative performance scoring (`n >= 5` winning pattern guardrail), coverage gap shot-list generator, and auto-draft storyboard builder.
4. **Dual-Mode Authentication (`src/cloud/auth.ts`, `src/cloud/standalone-auth.ts`)**
   - **`AUTH_MODE=standalone` (default):** Built-in Cloudflare D1 authentication with Email+Password (PBKDF2-SHA256), Google OAuth 2.0 (PKCE), RFC 6238 2FA TOTP with AES-GCM encrypted secrets and single-use recovery codes, multi-workspace RBAC, and scoped workspace API keys (`rc_...`).
   - **`AUTH_MODE=trusted_proxy` (optional):** Generic HMAC-SHA256 trusted-proxy authentication (`X-Studio-Auth-*`) and signed webhook / upload-ticket delivery (`contract/v1.json`) for embedding ReelCraft Studio inside an external portal.

## Quick Start

```bash
cp wrangler.example.jsonc wrangler.jsonc
cp .env.example .dev.vars
npm install
npm run typecheck
npm test
npm run studio:build
```

## Integration Contract

See [`contract/v1.json`](./contract/v1.json) for the versioned `Studio Integration Contract v1` covering trusted-proxy HMAC headers, outbound webhooks, upload-ticket MP4 delivery, and generic metrics/insights endpoints.

## License

Licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-or-later)**. See [`LICENSE`](./LICENSE).
