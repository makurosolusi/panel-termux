[English](README.md) | Bahasa Indonesia

# HP Android ini adalah server

HP ini (Termux) bekerja sebagai **server** 24 jam. Website di dalamnya bisa diakses dari internet lewat Cloudflare Tunnel, jadi HP tidak perlu IP publik. HP ini disiapkan oleh **Panel Termux** (`panel init`); situs dikelola lewat web panel.

## Baca apa di mana

| File                            | Untuk    | Isi                                                         |
| ------------------------------- | -------- | ----------------------------------------------------------- |
| `~/README.md`                   | Manusia  | Gambaran umum, menjaga HP tetap hidup, akses                |
| `~/sites/README.md`             | Manusia  | Situs, deploy, database, backup, troubleshooting            |
| `~/CLAUDE.md` (= `~/AGENTS.md`) | AI agent | Aturan dan jebakan teknis saat bekerja di HP ini            |
| `panel docs`                    | Semua    | Panduan singkat: android, cloudflare, google, packages, pm2 |

## Cara kerjanya

```
Internet → Cloudflare → cloudflared (di HP) → app di ~/sites/*
```

Saat HP menyala, **Termux:Boot** menyalakan semua service: panel, ssh, database postgres, cloudflared, dan setiap website (masing-masing satu service runit `site-<nama>`). Service yang mati dinyalakan lagi. Sebagai cadangan, watchdog panel mengecek setiap 15 menit dan menyalakan runit lagi bila Android mematikannya.

Kalau ada yang rusak, jalankan `panel doctor` untuk melihat masalahnya, dan `panel init` untuk memperbaikinya. Keduanya aman: data dan konfigurasi yang sudah ada tidak ditimpa.

## Menjaga HP tetap hidup sebagai server

- Sambungkan HP ke **charger** dan **WiFi** yang stabil.
- **Jangan uninstall atau force-stop** Termux, Termux:Boot, atau Termux:API (juga Tailscale, bila dipakai untuk ssh).

Pengaturan berikut wajib. Periksa lagi setelah update sistem atau reset HP (detail: `panel docs android`):

1. Settings → About phone → ketuk **OS version** (atau Build number) 7× untuk membuka Developer options.
2. Developer options → **"Disable child process restrictions"** ON. Tanpa ini, Android membunuh proses server.
3. Untuk Termux, Termux:Boot, dan Termux:API: **Autostart** ON dan **Battery: No restrictions**.
4. Buka aplikasi **Termux:Boot** minimal sekali.

**Setelah HP restart:** buka kunci layar sekali; skrip boot baru berjalan setelah unlock pertama. Dalam ±1 menit semua service dan situs hidup lagi.

## Akses dari komputer

- Panel: alamat yang diberikan ke `panel init` (misalnya `https://panel.example.com`), login dengan Google.
- ssh (hanya bila disiapkan dengan `panel init --ssh-key`): `ssh -p 8022 <user>@<IP HP>`, hanya dengan key.

## Penting

- **Data hanya ada di HP ini** sampai backup menyalinnya ke tempat lain. Atur backup di panel (Settings → Backup) dan sesekali cek halaman Backups.
- File `.env` dan isi `~/.cloudflared/` berisi rahasia. Jangan ditampilkan atau dibagikan.
- Update paket dengan `pkg upgrade`, tapi baca `panel docs packages` dulu: `cloudflared` dan `postgresql` sengaja ditahan.
