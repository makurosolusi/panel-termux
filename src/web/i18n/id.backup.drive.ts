import type { Messages } from "@/shared/i18n";
import type { tBackupDrive } from "./en.backup.drive";

/** Indonesian strings of the Google Drive backup card and restore (PLAN/10; merged into `id.backup.drive`). */
export const idBackupDrive: Messages<typeof tBackupDrive> = {
  card: {
    title: "Cadangan Google Drive (disarankan)",
    description: "Cadangkan ke Google Drive milikmu sendiri. Gratis, tanpa kartu kredit, tanpa akun penyimpanan lain.",
    loading: "Memeriksa Google Drive…",
    loadFailed: "Status Google Drive tidak bisa dibaca. Muat ulang halaman, lalu coba lagi.",
    superAdminOnly: "Hanya Super Admin yang bisa menghubungkan Google Drive.",
    inUse: "Dipakai",
    notInUse: "Tidak dipakai",
  },
  steps: {
    intro: "Lakukan dua hal ini sekali saja di Google Cloud. Tiap tombol membuka halaman yang tepat.",
    one: {
      title: "1. Aktifkan Google Drive API",
      body: "Tekan tombolnya, lalu tekan Enable (Aktifkan) di halaman Google.",
      open: "Buka Google Cloud",
      check: "Periksa",
      done: "Google Drive API sudah aktif.",
      connectFirst: "Tekan Hubungkan Google Drive di bawah dulu. Panel akan memeriksa langkah ini untukmu setelahnya.",
    },
    two: {
      title: "2. Terbitkan aplikasi Google-mu",
      body: "Tekan Publish app (Terbitkan aplikasi) dan konfirmasi. Aplikasimu hanya memakai izin dasar, jadi Google tidak memeriksanya. Tanpa ini, Google menghentikan cadangan setelah 7 hari.",
      brandingTitle:
        "Google menonaktifkan tombol Publish app (Terbitkan aplikasi) sampai Branding (Merek) lengkap. Isi dulu:",
      branding: {
        open: "Buka Branding",
        appName: "Nama aplikasi",
        home: "Halaman beranda aplikasi",
        privacy: "Tautan kebijakan privasi",
        terms: "Tautan ketentuan layanan",
        domain: "Domain resmi",
        emails: "Email dukungan pengguna dan email kontak developer: alamat emailmu sendiri.",
        copy: (field: string) => `Salin ${field}`,
      },
      open: "Buka Google Cloud",
      ack: "Sudah saya lakukan",
      acked: "Ditandai selesai.",
      undo: "Batalkan",
    },
  },
  connect: {
    button: "Hubungkan Google Drive",
    reconnect: "Hubungkan ulang",
    connecting: "Menghubungkan…",
    working: "Menyelesaikan koneksi…",
    connected: "Google Drive terhubung.",
    connectedBanner: "Google Drive terhubung. Cadangan sekarang dikirim ke Drive-mu.",
    linkErrors: {
      email_does_not_match:
        "Kamu memilih akun Google yang berbeda dari akun untuk masuk ke panel. Tekan Hubungkan lagi dan pilih akun Google yang sama. Tips: pakai jendela penyamaran (incognito) supaya Google tidak memilihkan akun lain.",
      access_denied: "Akses Google tidak diizinkan. Tekan Hubungkan lagi dan izinkan.",
      generic: "Google tidak bisa menghubungkan akun. Tekan Hubungkan lagi.",
    },
    note: "Google akan meminta izin agar Panel Termux hanya memakai file yang dibuatnya sendiri di Drive-mu.",
    reauth: "Demi keamanan, masuk ulang dulu (sesi lebih dari 15 menit). Lalu tekan Hubungkan lagi.",
    startFailed: "Halaman Google tidak bisa dibuka. Periksa koneksi internet, lalu coba lagi.",
  },
  connected: {
    summary: (email: string, name: string, date: string) =>
      `Terhubung ke Google Drive milik ${email} (oleh ${name}, ${date}).`,
    summaryNoName: (email: string, date: string) => `Terhubung ke Google Drive milik ${email} (${date}).`,
    folder: "Cadangan disimpan di folder Drive",
    storage: (used: string, limit: string, panel: string) =>
      `Penyimpanan Drive: terpakai ${used} dari ${limit} (Panel Termux: ${panel}).`,
    storageUnlimited: (used: string, panel: string) => `Penyimpanan Drive: terpakai ${used} (Panel Termux: ${panel}).`,
    forecastSteady: (size: string) => `Cadangan akan stabil di sekitar ${size}.`,
    forecastNow: "Drive sudah mencapai 90%.",
    forecastFull: (days: number) => `Drive mencapai 90% dalam ~${days} hari.`,
    test: "Tes",
    testing: "Mengetes…",
    openFolder: "Buka folder di Drive",
    disconnect: "Putuskan",
    disconnectTitle: "Putuskan Google Drive?",
    disconnectBody:
      "Panel berhenti mencadangkan dan melupakan koneksi ini. File yang sudah ada di Drive-mu tetap di sana. Untuk mencabut izinnya juga, buka akun Google → Keamanan → Akses pihak ketiga.",
    disconnectButton: "Putuskan",
    disconnected: "Google Drive diputuskan.",
    testOk: (ms: number) => `Google Drive berfungsi (${ms} ms).`,
    detail: "Detail teknis",
  },
  errors: {
    drive_not_connected: "Google Drive belum terhubung. Tekan Hubungkan Google Drive.",
    drive_api_off: "Google Drive API mati di proyek Google Cloud-mu. Aktifkan, tunggu satu menit, lalu tekan Tes.",
    drive_scope_missing:
      "Google tidak memberi akses ke Drive. Tekan Hubungkan lagi dan centang kotak 'Lihat, ubah, buat, dan hapus hanya file Google Drive tertentu yang Anda gunakan dengan aplikasi ini'.",
    drive_no_refresh_token: "Google tidak memberi akses jangka panjang. Tekan Hubungkan lagi.",
    drive_testing_expired:
      "Google menghentikan akses setelah 7 hari karena aplikasi Google-mu masih berstatus Testing. Terbitkan aplikasinya, lalu tekan Hubungkan ulang.",
    drive_access_revoked:
      "Akses Google Drive dicabut (di pengaturan akun Google, atau akunnya dilepas). Tekan Hubungkan ulang.",
    drive_quota_low:
      "Google Drive hampir penuh. Cadangan yang akan membuatnya penuh dilewati supaya Gmail tetap jalan. Kosongkan ruang di Drive atau kurangi Lama menyimpan cadangan (hari).",
    drive_rate_limited: "Google Drive sedang sibuk. Pencadangan berikutnya akan mencoba lagi.",
    drive_unreachable:
      "Google Drive tidak terjangkau (internet mati?). Bagian yang sudah terunggah disimpan seminggu; pencadangan berikutnya melanjutkan.",
    drive_error: "Google Drive menolak permintaan ini. Lihat detail teknis di bawah.",
  },
  paused: "Cadangan terjadwal dijeda sampai ini diperbaiki. Cadangkan sekarang bisa dipakai lagi setelah itu.",
  quotaLow: (used: string, limit: string) =>
    `Google Drive hampir penuh: terpakai ${used} dari ${limit}. Cadangan yang akan membuatnya penuh dilewati supaya Gmail tetap jalan. Kosongkan ruang di Drive atau kurangi Lama menyimpan cadangan (hari).`,
  actions: {
    enableApi: "Buka Google Cloud",
    audience: "Buka halaman Terbitkan",
    storage: "Buka penyimpanan Drive",
    backupNow: "Cadangkan sekarang",
  },
  advanced: {
    title: "Lanjutan: penyimpanan kompatibel S3 (R2, Backblaze B2, …)",
    help: "Butuh akun penyimpanan dan sebuah bucket. Cloudflare R2 meminta metode pembayaran; Backblaze B2 tidak.",
    useS3: "Pakai S3 untuk cadangan",
    useDrive: "Pakai Google Drive untuk cadangan",
    switched: "Tujuan cadangan diganti.",
    inUse: "Dipakai",
  },
  header: {
    drive: (email: string, used: string, limit: string) =>
      `Cadangan masuk ke Google Drive (${email}) · terpakai ${used} dari ${limit}`,
    driveUnlimited: (email: string, used: string) => `Cadangan masuk ke Google Drive (${email}) · terpakai ${used}`,
    driveNoEmail: "Cadangan masuk ke Google Drive.",
    s3: (bucket: string) => `Cadangan masuk ke bucket S3 ${bucket}`,
    s3NoBucket: "Cadangan masuk ke penyimpanan S3.",
    notConnected: "Google Drive belum terhubung.",
    connectLink: "Buka pengaturan Google Drive",
  },
  item: {
    driveHint: (file: string, folder: string) => `Unduh ${file} dari folder Drive ${folder}, lalu jalankan:`,
    quotaLow: "Dilewati karena Google Drive hampir penuh.",
  },
  panelRestore: {
    button: "Pulihkan panel.db",
    title: "Pulihkan database panel dari cadangan ini?",
    body: (when: string) =>
      `Panel mengganti database miliknya sendiri (pengguna, pengaturan, riwayat) dengan database dari cadangan ${when}, lalu memulai ulang sendiri. Salinan database yang sekarang disimpan dulu di HP. Situs, aplikasi, dan database lain tidak disentuh.`,
    signedOut:
      "Semua orang, termasuk kamu, biasanya akan keluar dari akun: database cadangan tidak punya sesi masuk yang sekarang. Masuk lagi dengan Google setelahnya.",
    otherDrive:
      "Kalau cadangan ditulis ke Google Drive milik orang lain dan Drive sudah dihubungkan ulang, mengunduh cadangan itu dari panel gagal. Unduh dari Drive itu secara manual.",
    keyWarning:
      "Cadangan harus dibuat dengan kunci data HP ini (file `data/secret`). Kalau tidak, rahasia tersimpan di cadangan tidak bisa dibaca dan kamu perlu mengisinya lagi.",
    confirm: "Pulihkan panel.db",
    started: "Pemulihan dimulai. Panel akan memulai ulang sebentar lagi.",
    keyMismatchTitle: "Kunci data berbeda",
    keyMismatchBody: (list: string) =>
      `Cadangan ini dibuat dengan kunci data yang berbeda (data/secret). Setelah dipulihkan, pengaturan ini tidak bisa dibaca: ${list}. Kamu bisa memulihkan file kunci data yang lama dulu (Pengaturan → Keamanan → kunci data), atau lanjut dan isi ulang pengaturan itu (Administrasi → Kesehatan sistem).`,
    driveReconnect: "Google Drive perlu dihubungkan lagi setelah pemulihan ini.",
    continueAnyway: "Tetap pulihkan",
    done: (when: string) => `Database panel dipulihkan (${when}). Database sebelumnya disimpan sebagai salinan di HP.`,
    doneKeyWarning: (list: string) => `Pengaturan ini tidak bisa dibaca dan perlu diisi ulang: ${list}.`,
    doneReconnect: "Hubungkan ulang Google Drive di Pengaturan → Cadangan.",
    errors: {
      confirm_mismatch: "Yang kamu ketik tidak sama dengan alamat panel. Ketik ulang persis.",
      forbidden: "Hanya Super Admin yang bisa memulihkan database panel.",
      key_mismatch: "Cadangan ini dibuat dengan kunci data yang berbeda.",
      integrity_failed: "File cadangan rusak, jadi tidak ada yang diubah.",
      checksum_mismatch: "Isi file cadangan berbeda dari saat dibuat. Jangan pakai cadangan ini.",
      download_failed: "File cadangan tidak bisa diunduh dari penyimpanan.",
    },
  },
};
