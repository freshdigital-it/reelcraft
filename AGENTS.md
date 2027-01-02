# AGENTS.md — reelcraft

Guardrail lokal untuk `reelcraft` (repo publik AGPL-3.0).

## Aturan Repo Publik, Auth & Deploy

- **Repo publik:** dilarang keras memasukkan data klien, aset privat, domain internal, secret, token, atau file sementara Wrangler ke commit, log, atau PR.
- **Auth:** jaga `ALLOW_PUBLIC_SIGNUP=false` tetap ditegakkan meskipun tabel `users` kosong; setiap perubahan auth wajib memiliki unit/regression test.
- **Kontrak Data & AI:** baca `DATA-CONTRACT.md` saat mengubah media indexer, Vectorize/ASR/Vision, Creative Attribution Engine, atau integrasi LLM.
- Gunakan branch deskriptif (`<type>/<area>-<ringkasan>`).
- **Pintu satu arah:** jangan push ke remote publik, merge, deploy produksi (`wrangler deploy`), atau hapus data tanpa izin eksplisit owner.

## Command Verifikasi

- Typecheck & test: `npm run typecheck && npm test`
- Build Studio UI: `npm run studio:build`
- Dry-run Worker deploy: `npm run cf:dry-run`
- Validasi spec render: `npm run validate`
