[English](README.md) | Bahasa Indonesia

# Situs di HP ini

Setiap website adalah **satu folder** di `~/sites/` dan **satu entri** di `~/sites/apps.json`, dan berjalan sebagai **service runit** sendiri `site-<nama>`. Situs dibuat dan dikelola di **Panel Termux**.

```
Internet → Cloudflare → cloudflared (di HP) → http://localhost:<PORT> → app
runit (Termux:Boot) ─┬─ panel, postgres, cloudflared, sshd
                     └─ site-<nama> ── satu service per app di ~/sites
```

## Daftar situs

| Situs         | Domain | Port | Database |
| ------------- | ------ | ---- | -------- |
| _(belum ada)_ |        |      |          |

> Opsional: perbarui tabel ini untuk siapa pun yang bekerja di HP berikutnya. Sumber kebenarannya halaman Sites di panel.

## Isi folder situs

```
~/sites/<situs>/
├── app     binary aplikasi (Bun single binary)
├── .env    konfigurasi + rahasia (chmod 600, JANGAN di-cat atau dibagikan)
└── data/   data milik aplikasi
```

| Apa            | Di mana                                                               |
| -------------- | --------------------------------------------------------------------- |
| Daftar situs   | `~/sites/apps.json` (chmod 600, dikelola panel: jangan diedit tangan) |
| Log situs      | `$PREFIX/var/log/sv/site-<nama>/current`                              |
| Service situs  | `$PREFIX/var/service/site-<nama>/`                                    |
| Routing domain | `~/.cloudflared/config.yml`                                           |
| Data Postgres  | `$PREFIX/var/lib/postgresql`                                          |

## Menambah situs

Di panel: **Sites → Create site**. Isi nama, satu atau beberapa domain, port (disarankan otomatis) dan, bila perlu, database. Panel membuat folder, database dan `.env`, entri `apps.json` dan service, route domain beserta record DNS-nya.

Lalu build aplikasi di komputer (`bun build --compile --target=bun-linux-arm64-android`, atau `--target=bun-linux-arm64` untuk binary glibc) dan unggah di panel: buka situs → **Deploy**.

Binary glibc dijalankan lewat `grun`, yang butuh paket `glibc-runner` sekali per HP:

```sh
pkg install glibc-repo && apt update && pkg install glibc-runner
```

## Memperbarui aplikasi

Buka situs di panel → **Deploy** → unggah binary baru. Panel menyimpan yang lama sebagai `app.prev` dan kembali ke sana sendiri bila yang baru tidak sehat.

## Perintah sehari-hari

```sh
panel service status site-<nama>                            # status satu situs
panel service restart site-<nama>                            # restart (misalnya setelah mengubah .env)
panel service logs site-<nama>                # log
```

Start, stop, dan hapus situs di panel, supaya `apps.json`, service, dan domain tetap sinkron.

## Backup database

Backup diatur di panel (Settings → Backup). Dump manual cepat:

```sh
mkdir -p ~/backups
pg_dump -U postgres -Fc <db> > ~/backups/<db>-$(date +%F).dump
# pulihkan: pg_restore -U postgres -d <db> --clean ~/backups/<file>.dump
```

> Backup yang hanya ada di HP ikut hilang bersama HP. Salin ke tempat lain.

## Troubleshooting

| Gejala                                                   | Cek                                                                                                                   |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Domain menampilkan 502/1033                              | `panel service status`, lalu `panel service logs site-<nama>` dan `panel service logs cloudflared`                    |
| Aplikasi terus restart                                   | `panel service logs site-<nama>` (`EADDRINUSE` = port bentrok)                                                        |
| `panel service status` bilang tidak ada yang disupervisi | runit tidak jalan: `~/panel/panel-watchdog`, atau tunggu watchdog (`$PREFIX/var/log/panel-watchdog/log`)              |
| Tidak jalan setelah reboot                               | Buka kunci layar sekali, cari baris `boot:` di `$PREFIX/var/log/panel-boot.log`, lalu cek pengaturan di `~/README.md` |
| Lainnya                                                  | `panel doctor`, lalu `panel init` (aman diulang)                                                                      |
