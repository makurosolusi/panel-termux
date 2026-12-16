# Docker / Portainer

Panel berjalan dalam satu container (Debian, dengan runit, PostgreSQL, dan cloudflared di dalamnya).
Image: `ghcr.io/makurosolusi/panel-termux` (amd64, arm64). Compose: `deploy/docker/panel-compose.yml`.

## Pasang dengan Portainer

1. Stacks > Add stack > Web editor. Beri nama `panel`.
2. Tempel isi `deploy/docker/panel-compose.yml`.
3. Di Environment variables, isi variabel di bawah.
4. Deploy stack. Start pertama makan beberapa menit (init menyiapkan PostgreSQL dan panel).

Docker CLI: taruh variabel di file `.env` di samping file compose, lalu `docker compose up -d`.

## Variabel

Wajib:

- APP_BASE_URL: alamat yang dibuka orang, mis. https://panel.example.com
- SUPER_ADMIN_EMAILS: email super admin, dipisah koma
- GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: OAuth client Google (`panel docs google`);
  redirect URI `<APP_BASE_URL>/api/auth/callback/google`

Opsional:

- PANEL_VERSION: tag image (bawaan `latest`)
- PANEL_LANG: `en` atau `id` (bawaan `en`)
- PANEL_INIT_ARGS: argumen tambahan `panel init`, mis. `--skip tunnel`
- PANEL_BIND: alamat host untuk port (bawaan `127.0.0.1`; `0.0.0.0` = LAN)
- PANEL_PORT: port host (bawaan `3200`)

## Jalan pertama

- Dengan domain Cloudflare: log container menulis "action needed". Buka container di Portainer
  (Containers > panel > Console > Connect), jalankan `panel init`, lalu buka link login Cloudflare
  yang dicetak. Pilih domainmu; init lalu membuat tunnel (`panel docs cloudflare`).
- Tanpa domain: isi `PANEL_INIT_ARGS=--skip tunnel`, dan `PANEL_BIND=0.0.0.0` agar bisa dibuka di
  `http://<host>:3200` dari jaringanmu (`APP_BASE_URL` harus alamat itu). Jangan buka port ke
  internet tanpa Cloudflare Access.

## Tanpa Cloudflare (nginx, frp, Tailscale, LAN)

Dengan `--skip tunnel`, doctor menandai pemeriksaan Cloudflare dilewati. Wizard buat situs
tanpa kolom domain: pilih port di `sites.port_range` (bawaan 3001-3999); kartu menampilkan
`127.0.0.1:<port>`. Compose hanya membuka 3200: publikasikan rentang kecil, mis.
`127.0.0.1:3001-3010:3001-3010` (0.0.0.0 = LAN), set `sites.port_range` sama; situs ke-11 gagal.
Tambah: lebarkan keduanya, deploy ulang. Aplikasi harus listen di `0.0.0.0`. Arahkan sendiri:
nginx `proxy_pass http://127.0.0.1:3001;` di `location /`, atau `tailscale serve --bg 3001`.
Nanti `cloudflared tunnel login` + `panel init` menjaga situs; "Add domain" menambah hostname.

## Upgrade dan rollback

Ganti `PANEL_VERSION` ke tag baru (atau tarik ulang `latest`) lalu update stack: volume data tetap
dan init memperbaiki yang berubah. Rollback: isi lagi tag sebelumnya.

## Log dan kesehatan

Logs di Portainer hanya menampilkan pesan entrypoint dan init. Untuk log panel dan situs, buka
console lalu jalankan `panel service logs -f` (atau `panel doctor`, `panel service status`).

## Backup

Semuanya ada di volume `panel-data` (di `/data`): database, situs, `.env`, login Cloudflare. Backup
dengan cara backup volume yang biasa kamu pakai, atau backup bawaan panel (Administrasi).
**Menghapus volume menghapus semuanya.** Portainer: Delete stack tidak menghapus volume
`<stack>_panel-data` (hapus di Volumes untuk membuang data); Stop dan Start menjaga data.

## Situs

Deploy binary Linux: `bun build --compile --target=bun-linux-x64` (`bun-linux-arm64` di arm64).
