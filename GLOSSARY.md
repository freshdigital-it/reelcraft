# GLOSSARY.md (ReelCraft)

Kamus istilah domain kanonik agar UI, API, D1, dan skill agent memakai satu bahasa yang sama.

| Istilah | Definisi |
| :--- | :--- |
| **Workspace** (`clientSlug`) | Ruang kerja terisolasi milik satu klien/brand. Memiliki Brand Kit, Pronunciation Lexicon, katalog media/3D, dan daftar project sendiri. |
| **Project / Job** (`jobId`) | Satu unit produksi video (Reels, Story Video, atau Meta Ad) yang memiliki `video-spec.json`, aset, status gate, hasil render, dan laporan QC. |
| **Scene** (`SceneSpec`) | Satu segmen timeline (mis. `footage`, `motion-card`, `kinetic-text`, `image-pan`, `split-screen`, `before-after`, `blender-3d`). |
| **OverlayLayer** | Lapisan di atas scene (`lower-third`, `badge`, `pip-image`, `pip-3d`, `callout`) dengan timing dan transform sendiri. |
| **BlenderPreset** | Template konfigurasi render 3D JSON (`explainer-9x16`, `packshot-studio`, `cad-turntable`, `custom`) dengan default `AgX`, pencahayaan, kamera, dan parameter QA contact sheet. |
| **PronunciationLexicon** | Kamus pelafalan istilah brand/Inggris/medis per workspace (`term -> spoken`) yang diterapkan sebelum generate VO (Gate 1). |
| **Gate 1 (VO Approval)** | Persetujuan audio VO final sebelum durasi dan cut scene 3D/Remotion dikunci. |
| **Gate 2 (Contact Sheet Approval)** | Persetujuan grid 2x2 512px (keyframe 0%, 33%, 66%, 100%) per scene 3D sebelum render final 1080x1920. |
| **RenderTarget** | Tujuan eksekusi render: `auto`, `cloudflare` (Containers), `local-mac` (Metal runner daemon), atau `cloud-gpu` (RunPod Serverless). |
| **Asset3D** | Aset model/scene 3D siap pakai (`.glb`, `.fbx`, `.blend`) di Library untuk pendekatan *asset-first*. |
| **TrustedProxy** | Mode embed di mana host portal (`reporting-freshdigital`) mem-proxy `/studio/*` dan `/api/studio/*` dengan tanda tangan HMAC `X-Studio-Auth-*`. |
| **UploadTicket** | Tiket single-use dari host portal untuk mengunggah MP4 final langsung ke R2 host saat tombol Approve ditekan. |
