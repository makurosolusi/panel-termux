# Login Google: membuat OAuth client

Panel Termux memakai login Google. Kamu butuh satu OAuth client dari Google Cloud.
`panel init` menanyakan Client ID dan Client secret, lalu menyimpannya di `~/panel/.env`.
Buat client-nya dulu (boleh dari browser HP), lalu tempel saat ditanya.

## Langkah

1. Buka console.cloud.google.com, pilih atau buat project.
2. Buka APIs & Services → OAuth consent screen. Isi nama aplikasi dan email kamu.
   Publish app mati sampai Branding lengkap: nama app, email dukungan, beranda (`APP_BASE_URL`),
   privasi (`APP_BASE_URL/privacy`), ketentuan (`APP_BASE_URL/terms`), domain resmi (mis.
   `example.com`), email kontak. Kartu Drive menampilkannya dengan tombol salin.
   Lalu buka Audience dan tekan **Publish app** (konfirmasi). Aplikasi hanya meminta izin dasar,
   jadi Google tidak memeriksanya. Ini juga membuat siapa pun dengan akun Google bisa login
   (akun baru tetap berperan `user`). Test users opsional selama kamu hanya mencoba panel.
   Aplikasi yang tetap berstatus Testing membuat cadangan Google Drive berhenti setelah 7 hari.
3. Buka APIs & Services → Credentials → Create credentials → OAuth client ID.
4. Application type: Web application. Nama bebas, mis. Panel Termux.
5. Di Authorized redirect URIs, tambahkan alamat ini (persis, tanpa garis miring di akhir):

```
<APP_BASE_URL>/api/auth/callback/google
```

Contoh: `https://panel.example.com/api/auth/callback/google`
Untuk mencoba di HP tanpa domain: `http://localhost:3200/api/auth/callback/google`
(ganti 3200 bila `PORT` kamu berbeda).

6. Tekan Create. Salin Client ID dan Client secret, lalu tempel saat `panel init` bertanya.
   Secret tidak tampil saat diketik; init hanya mencetak panjangnya.
7. Tanpa init (atau untuk mengganti nilai): isi sendiri `~/panel/.env`:

```
APP_BASE_URL=https://panel.example.com
GOOGLE_CLIENT_ID=<Client ID>
GOOGLE_CLIENT_SECRET=<Client secret>
SUPER_ADMIN_EMAILS=kamu@example.com
```

8. Mulai ulang panel: `panel service restart`.

## Cadangan Google Drive (opsional)

Cadangan bisa dikirim ke Google Drive milikmu sendiri. Di project yang sama, aktifkan
Google Drive API (`https://console.cloud.google.com/flows/enableapi?apiid=drive.googleapis.com`),
pastikan aplikasi sudah diterbitkan (langkah 2), lalu tekan Hubungkan Google Drive di panel
pada Pengaturan → Cadangan.

## Penting

- `APP_BASE_URL` harus sama persis dengan awal redirect URI: http/https, domain, dan port.
- Google hanya menerima domain https publik atau `localhost`. IP LAN atau Tailscale ditolak.
- Client secret itu rahasia. Jangan dibagikan atau ditempel di chat.
- Email di `SUPER_ADMIN_EMAILS` menjadi Super Admin saat login pertama. Pisahkan dengan koma.

## Bila login gagal

- `redirect_uri_mismatch`: redirect URI di Google berbeda dengan `APP_BASE_URL`.
  Samakan, simpan, tunggu beberapa menit, lalu coba lagi.
- `access_denied` saat status Testing: email belum ada di Test users.
  Terbitkan aplikasi (langkah 2) untuk menghapus batas ini.
- `email_does_not_match`: kamu memilih akun Google lain. Hubungkan lagi dengan akun yang sama.
- Cadangan Drive berhenti setelah sekitar 7 hari ("masih Testing"): terbitkan aplikasi,
  lalu tekan Hubungkan ulang di Pengaturan → Cadangan.
- Template `.env` kosong: `panel env > .env.new`. Pemeriksaan isi `.env`: `panel doctor`.
