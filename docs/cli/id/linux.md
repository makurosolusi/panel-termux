# Linux biasa (Debian / Ubuntu)

Panel juga berjalan di server Linux biasa, di samping mode Termux.
Panel dan `panel init` yang sama.

## Kebutuhan

- Debian 12+ atau Ubuntu 22.04+, arm64 atau x64, dengan systemd.
- Pengguna biasa (bukan root) yang bisa memakai `sudo`. `panel init` memakai sudo hanya untuk
  apt, systemd, dan PostgreSQL.
- OAuth client Google dan domain untuk Cloudflare Tunnel: `panel docs google`,
  `panel docs cloudflare`.

Tidak didukung: LXC, distribusi non-Debian, dan sistem tanpa systemd (misalnya proot-distro di HP:
pakai mode Termux di sana). Docker punya panduan sendiri: `panel docs docker`.

## Pasang

Pilih `arm64` atau `x64` (`uname -m`: `aarch64` = arm64, `x86_64` = x64):

    cd && curl -fLo panel \
      https://github.com/makurosolusi/panel-termux/releases/latest/download/panel-linux-<arch> \
      && chmod +x panel && ./panel init

Coba dulu `./panel init --dry-run` untuk melihat rencana tanpa mengubah apa pun.

## Yang dilakukan init

1. Memasang binary ke ~/panel/panel.
2. Memasang lewat apt: runit, util-linux, postgresql, dan cloudflared.
3. Membuat ~/panel/.env dan menanyakan yang masih kosong (alamat, email admin, client Google).
4. Menyiapkan runit di ~/panel/var (layanan panel dan cloudflared, satu per situs).
5. Memasang unit systemd panel-termux.service (menjalankan runit saat boot), lalu menyalakan
   panel.

Jalankan lagi kapan saja: memperbarui atau memperbaiki, tidak menimpa yang sudah ada.

## Restart

Semuanya (runit dan semua layanan):

    sudo systemctl restart panel-termux

Hanya panel:

    panel service restart

Status: `panel service status`, `panel doctor` atau `systemctl status panel-termux`.
Log: `panel service logs [nama] [-f]`. Juga `panel service start|stop <nama>`; `panel service --help`.

## Hapus

    sudo systemctl disable --now panel-termux
    sudo rm /etc/systemd/system/panel-termux.service

Data tetap ada di ~/panel dan PostgreSQL; hapus sendiri bila tidak diperlukan lagi.
