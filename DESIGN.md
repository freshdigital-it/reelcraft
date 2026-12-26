# DESIGN.md (ReelCraft Web Studio)

Arah visual dan standar UI/UX untuk perombakan **ReelCraft Web Studio** (`CU-z8tj1jbwa3`).

## 1. Arah Estetika

- **Tema Utama:** Dark-first Pro-Studio (referensi rasa: Linear x NLE modern), dengan dukungan penuh **Light Mode** dan sinkronisasi tema/bahasa (`id` / `en`) dari host portal.
- **Stack Styling:** Tailwind CSS v4 dengan design tokens `oklch` dan komponen primitif lokal di `web/src/design-system/primitives/`. Menggantikan CSS monolitik `web/src/styles.css` (1.654 LOC).

## 2. Host Token Compatibility (`reporting-freshdigital` / `reksa-marketing`)

Saat di-embed lewat reverse proxy `/studio/`, host menyuntikkan `<style id="studio-host-tokens">` yang menimpa:
- `--primary`
- `--primary-hover`
- `--accent`
- `--font` (mis. `Barlow`)

Token Tailwind v4 wajib memetakan warna aksen dan font ke CSS variable tersebut (fallback ke nilai `oklch` bawaan ReelCraft untuk mode standalone).

## 3. Aturan Anti-Slop & Kepadatan Operasional

- Tidak ada eyebrow/kicker di atas judul halaman dan tidak ada kalimat pengisi di bawah judul.
- Tidak ada karakter em-dash di seluruh copy UI/subtitle.
- Semua angka waktu, durasi, frame, ukuran file, dan skor memakai `tabular-nums`.
- Kartu KPI klikabel penuh tanpa link footer pengisi dan maksimal 1 baris metadata.
- Kontras WCAG AA terjaga pada dark dan light mode.
- Modal memiliki padding lega, header/body/footer jelas, dan fokus keyboard terjaga (`focus-visible`).
- Brand/platform eksternal (Google Drive, WhatsApp, Meta, Blender, dll.) memakai logo resmi asli, bukan ikon generik Lucide.

## 4. 5-State Resilience Wajib

Setiap halaman dan panel data wajib menangani 5 state secara eksplisit:
1. `loading` (skeleton stabil, tanpa layout shift besar)
2. `empty` (tindakan berikutnya jelas, mis. Auto-Draft atau sync Drive)
3. `error` (pesan yang bisa ditindaklanjuti + tombol coba ulang)
4. `partial` (mis. data atribusi belum mencukupi `n < 5`, atau gate belum disetujui)
5. `ready` (tampilan operasional penuh)

## 5. Layout Shell

- **Desktop/Tablet (`> 900px`):** Topbar ringkas (back-to-host jika embed, switcher workspace, navigasi utama `Projects | Library | Insights | Settings`, runner status, theme/lang, account) + workspace area penuh. Di Editor: 4-Stage Guided Stepper tepat di bawah topbar.
- **Mobile (`<= 900px`):** Review & Quick-Edit Companion dengan bottom navigation bar ringan, target sentuh nyaman, dan tanpa duplikasi penuh JSX timeline desktop.
