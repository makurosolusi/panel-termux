import type { Messages } from "@/shared/i18n";
import type { DataKeyResetInput } from "@/shared/security.types";
import type { SshKeyRemoveConfirm } from "@/shared/ssh.keys.types";
import type { tSecurity } from "./en.security";

/** Indonesian strings of the security cards on Administrasi → Kesehatan sistem (PLAN/04 §5.2–5.3). */
export const idSecurity: Messages<typeof tSecurity> = {
  errorCodes: {
    reauth_required: "Untuk aksi ini kamu perlu masuk ulang (sesi lebih dari 15 menit).",
    key_mismatch: "Kunci data tidak cocok, jadi kunci data tidak bisa diunduh. Perbaiki kuncinya dulu.",
    key_ok: "Semua pengaturan rahasia sudah terbaca, jadi tidak ada yang perlu dihapus. Muat ulang halaman.",
    confirm_mismatch: "Kata yang diketik tidak sama. Ketik persis seperti diminta.",
    no_key:
      "Tidak ada kunci publik. Tempel baris yang diawali ssh-ed25519, ssh-rsa atau ecdsa-sha2-, atau alamat https.",
    not_a_key:
      "Ada baris yang bukan kunci publik SSH. Baris yang diawali opsi seperti command= tidak diterima di sini.",
    private_key: "Itu kunci PRIVAT. Jangan pernah menempelnya di mana pun. Pakai file .pub.",
    not_https: "Hanya alamat https:// yang diterima.",
    redirect_not_https: "Alamat itu mengalihkan panel ke alamat yang bukan https, jadi kuncinya tidak dipakai.",
    source_too_large: "Teksnya terlalu banyak untuk daftar kunci.",
    fetch_failed: "Kunci gagal diunduh. Cek alamatnya dan internet HP.",
    bad_fingerprint: "Kunci itu tidak dikenali. Muat ulang halaman.",
    key_not_found: "Kunci itu sudah tidak ada di file. Muat ulang halaman.",
    last_key:
      "Ini kunci terakhir dan SSH hanya menerima kunci, jadi menghapusnya akan mengunci kamu dari SSH. Tambah kunci lain dulu.",
    last_usable_key:
      "Kunci lain tidak bisa membuka shell (dibatasi command=, from=, no-pty atau restrict) dan SSH hanya menerima kunci, jadi menghapus yang ini akan mengunci kamu. Tambah kunci lain dulu.",
    ssh_keys_symlink:
      "~/.ssh/authorized_keys adalah tautan ke file lain, jadi panel tidak mengubahnya. Pakai terminal.",
    ssh_keys_too_large: "~/.ssh/authorized_keys terlalu besar untuk panel. Pakai terminal.",
  },
  dataKey: {
    title: "Kunci data",
    help: "Kunci data (data/secret) mengunci pengaturan rahasia dan sesi. Tanpa file ini, pengaturan rahasia di cadangan panel tidak bisa dibaca. Simpan salinannya di luar HP.",
    state: "Status",
    ok: "Cocok",
    mismatch: "Tidak cocok",
    mismatchBody:
      "Pengaturan di bawah disimpan dengan kunci data lain, biasanya karena file kunci hilang atau diganti. Pengaturan rahasia tidak bisa disimpan sampai ini diperbaiki.",
    noTelegram: "Notifikasi Telegram tidak terkirim sampai kunci diperbaiki, karena tokennya ikut terkunci.",
    createdThisBoot: "File kunci data dibuat baru saat panel terakhir dimulai.",
    restoreFile: "Cara terbaik: kembalikan file kunci data lama, lalu mulai ulang panel.",
    restoreSteps: [
      "SVDIR=$PREFIX/var/service sv down panel",
      "cp <file-lama> ~/panel/data/secret && chmod 600 ~/panel/data/secret",
      "SVDIR=$PREFIX/var/service sv up panel",
    ],
    restoreStepsLabel: "Cara manual (untuk pengguna teknis)",
    orReset: "Bila file lama tidak ada lagi, hapus pengaturan rahasia lama lalu isi ulang di Pengaturan.",
    exportButton: "Unduh kunci data",
    exportTitle: "Unduh kunci data?",
    exportBody:
      "File ini membuka semua pengaturan rahasia panel. Setelah terunduh, pindahkan dari folder Unduhan ke pengelola kata sandi, lalu hapus dari Unduhan. Jangan simpan di HP ini atau di bucket cadangan.",
    exported: "Kunci data diunduh.",
    exportedAt: "Terakhir diunduh",
    never: "Belum pernah",
    resetButton: "Hapus pengaturan rahasia lama",
    resetTitle: "Hapus pengaturan rahasia yang tidak terbaca?",
    resetBody: (labels: string[]) =>
      `${labels.join(", ")} dihapus dan harus kamu isi ulang di Pengaturan. Tidak bisa dibatalkan. Bila kamu masih punya file kunci data lama, kembalikan file itu saja.`,
    resetDone: "Pengaturan rahasia lama dihapus. Isi ulang di Pengaturan.",
    resetWord: "hapus" satisfies DataKeyResetInput["confirm"],
  },
  reauth: {
    body: "Untuk aksi ini kamu perlu masuk ulang (sesi lebih dari 15 menit).",
    button: "Masuk ulang",
    freshNote:
      "Masuk ulang mencegah pemakaian cookie curian di perangkat lain, bukan akun Google yang diambil alih. Aktifkan verifikasi 2 langkah di akun Google-mu.",
  },
  access: {
    title: "Cloudflare Access",
    notHttps: "Tidak berlaku (alamat panel bukan https)",
    seen: "Terdeteksi",
    notSeen: "Belum terdeteksi. Path privat mungkin terbuka tanpa Access. Ikuti langkah 4 di README.",
  },
  sessions: {
    revokeUser: "Keluarkan dari semua perangkat",
    revokeUserTitle: (name: string) => `Keluarkan ${name} dari semua perangkat?`,
    revokeUserBody: "Ia harus masuk lagi. Perannya tidak berubah.",
    title: "Sesi",
    summary: (s: number, u: number) =>
      `${s} sesi aktif dari ${u} pengguna. Sesi berakhir paling lama 30 hari setelah masuk.`,
    revokeAll: "Keluarkan semua pengguna",
    revokeAllTitle: "Keluarkan semua pengguna?",
    revokeAllBody: "Semua orang, termasuk kamu di perangkat lain, harus masuk lagi. Sesi di perangkat ini tetap.",
    revokedAll: (n: number) => `${n} sesi diakhiri.`,
  },
  sshKeys: {
    title: "Kunci SSH",
    description:
      "Komputer yang punya salah satu kunci ini bisa masuk ke HP ini lewat SSH (file ~/.ssh/authorized_keys). Simpan hanya kunci milikmu.",
    loading: "Memuat kunci SSH…",
    loadFailed: "Kunci SSH gagal dimuat.",
    keyOnly: "Hanya kunci",
    keyOnlyHelp: "Masuk dengan kata sandi mati, jadi SSH hanya bisa dengan salah satu kunci ini.",
    passwordOn: "Kata sandi aktif",
    passwordOnHelp: "SSH juga menerima kata sandi akun (Termux atau pengguna Linux).",
    empty: "Belum ada kunci SSH.",
    symlink: "~/.ssh/authorized_keys adalah tautan ke file lain, jadi panel hanya menampilkan dan tidak mengubahnya.",
    tooLarge: "~/.ssh/authorized_keys terlalu besar untuk ditampilkan panel. Pakai terminal.",
    noName: "(tanpa nama)",
    options: "dengan opsi",
    duplicate: (n: number) => `ada ${n} kali di file`,
    otherLines: (n: number) => `${n} baris lain di file bukan kunci; panel membiarkannya apa adanya.`,
    maintainer: "Kunci ini dipasang oleh server-termux 0.2.2 dan yang lebih lama. Hapus hanya bila bukan milikmu.",
    markMine: "Ini kunci saya",
    markedMine: "Ditandai sebagai milikmu.",
    remove: "Hapus",
    removeTitle: "Hapus kunci SSH ini?",
    removeBody: (name: string, fp: string) =>
      `${name} (${fp}) tidak bisa lagi masuk lewat SSH. Bila ini kuncimu sendiri, pastikan kamu punya jalan masuk lain dulu.`,
    removeLastBody: (name: string, fp: string) =>
      `${name} (${fp}) adalah kunci terakhir. Setelah dihapus, SSH hanya menerima kata sandi akun (Termux atau pengguna Linux).`,
    lastKeyBlocked: "Ini kunci terakhir dan SSH hanya menerima kunci, jadi tidak bisa dihapus. Tambah kunci lain dulu.",
    lastUsableBlocked:
      "Ini satu-satunya kunci yang bisa membuka shell (kunci lain dibatasi command=, from=, no-pty atau restrict), dan SSH hanya menerima kunci, jadi tidak bisa dihapus. Tambah kunci lain dulu.",
    notUsable:
      "Kunci terbatas: tidak bisa membuka shell biasa dari mana saja, jadi tidak dihitung sebagai jalan masuk.",
    removeWord: "hapus" satisfies SshKeyRemoveConfirm,
    removed: "Kunci SSH dihapus.",
    addLabel: "Tambah kunci",
    addPlaceholder: "ssh-ed25519 AAAA… kamu@laptop\natau https://github.com/<nama>.keys",
    addHelp:
      "Tempel kunci publikmu (file .pub, satu kunci per baris), atau alamat https yang berisi daftar kunci seperti https://github.com/<nama>.keys.",
    add: "Tambah kunci",
    adding: "Menambah…",
    added: (n: number) => `${n} kunci SSH ditambahkan.`,
    nothingAdded: "Kunci ini sudah ada di file.",
    backupNote: "Sebelum setiap perubahan panel menyimpan salinan file lama di ~/.ssh.",
  },
  adminTrust:
    "Admin punya kendali penuh atas HP ini. Admin bisa deploy program yang berjalan dengan akses yang sama seperti panel, sehingga bisa membaca semua file, database, dan kunci data, lalu menjadikan dirinya Super Admin. Program situs yang kamu deploy juga punya akses yang sama. Berikan peran Admin hanya ke orang yang kamu percayai seperti pemilik HP.",
} as const;
