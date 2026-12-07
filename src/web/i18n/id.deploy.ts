import type { DeployKind } from "@/shared/deploy.types";
import type { Messages } from "@/shared/i18n";
import type { SiteRuntime } from "@/shared/site.types";
import type { tDeploy } from "./en.deploy";
import { idAndroid } from "./id.android";
import { idSiteSetup } from "./id.site.setup";

/** Why chunk 0 is not a runnable binary (`invalid_binary.reason`). */
type InvalidReason = "not_elf" | "not_64le" | "not_aarch64" | "interp" | "truncated";

/** Indonesian strings of the site #deploy section: upload, resume, rollback and deploy history (PLAN/03 §5.8). */
export const idDeploy: Messages<typeof tDeploy> = {
  title: "Deploy",
  adoptedNote:
    "Situs ini diadopsi: entri apps.json-nya ditulis manual. Panel hanya mengganti binary lalu memulai ulang aplikasi; runtime (native/grun) tidak diubah.",
  live: {
    title: "Versi berjalan",
    none: "Belum ada binary. Unggah binary pertama untuk menjalankan situs ini.",
    untracked: "Versi tanpa catatan",
    untrackedHelp: "Binary ini diganti di luar panel (mis. disalin langsung ke HP), jadi tidak ada catatan deploy-nya.",
    sha: "Versi",
    file: "Nama file",
    size: "Ukuran",
    runtime: "Runtime",
    modified: "Dipasang",
  },
  runtimes: { native: "Android native", grun: "glibc lewat grun" } satisfies Record<SiteRuntime, string>,
  upload: {
    title: "Unggah binary baru",
    restartNote: "Setelah unggahan selesai, aplikasi dimulai ulang dan situs terputus beberapa detik.",
    help: "Build dengan salah satu target ini:",
    targets: [
      {
        cmd: "bun build --compile --target=bun-linux-arm64-android ./index.ts --outfile app",
        note: "Disarankan di Termux. Jalan langsung (Android native).",
      },
      {
        cmd: "bun build --compile --target=bun-linux-arm64 ./index.ts --outfile app",
        note: "Binary glibc. Di server Linux pakai --target=bun-linux-arm64 atau bun-linux-x64 (jalan langsung). Di Termux dijalankan lewat grun (glibc-runner harus terpasang).",
      },
    ],
    pick: "Pilih file binary",
    dropHint: "Bisa juga seret dan lepas file ke sini.",
    dropHere: "Lepas binary di sini",
    dropLabel: "Area unggah binary",
    dropNone: "Lepas satu file. Tidak ada yang dilepas.",
    dropMany: "Lepas hanya satu file sekali waktu.",
    dropFolder: "Folder tidak bisa diunggah. Lepas file binary hasil compile.",
    pickSame: "Pilih file yang sama",
    tooLarge: (max: string) => `File lebih besar dari batas ${max}. Pilih binary yang lebih kecil.`,
    empty: "File ini kosong (0 byte). Pilih ulang binary hasil compile.",
    hashFailed:
      "Checksum tidak bisa dihitung karena browser butuh koneksi HTTPS. Buka panel lewat alamat https, lalu coba lagi.",
    preparing: "Menyiapkan unggahan…",
    hashing: (n: number, total: number) => `Menghitung checksum potongan ${n} dari ${total}…`,
    progress: (pct: number, sent: string, total: string) => `${pct}% · ${sent} dari ${total}`,
    speed: (perSec: string) => `${perSec}/dtk`,
    progressLabel: "Progres unggahan",
    completing: "Menyelesaikan unggahan…",
    waitingBusy: "Menunggu perubahan lain selesai…",
    retrying: (sec: number, n: number, max: number) =>
      `Koneksi terputus. Mencoba lagi dalam ${sec} dtk (percobaan ${n} dari ${max})…`,
    paused: "Unggahan terhenti karena koneksi terputus. Potongan yang sudah terkirim aman.",
    resumeButton: "Lanjutkan unggahan",
    retry: "Coba lagi",
    cancel: "Batalkan unggahan",
    cancelled: "Unggahan dibatalkan.",
    pending: (file: string, size: string, done: number, total: number) =>
      `Unggahan belum selesai: ${file} · ${size} · ${done} dari ${total} potongan`,
    expiresAt: (at: string) => `kedaluwarsa ${at}`,
    pendingHelp: "Pilih file yang sama untuk melanjutkan; potongan yang sudah terkirim tidak diunggah ulang.",
    differentTitle: "File ini berbeda dari unggahan sebelumnya. Mulai unggahan baru?",
    differentBody: (oldFile: string) =>
      `Unggahan ${oldFile} yang belum selesai dibuang, lalu file ini diunggah dari awal.`,
    differentConfirm: "Mulai unggahan baru",
    expired:
      "Unggahan ini sudah tidak ada di server (lebih dari 1 jam tanpa potongan baru, atau admin lain memulai unggahan baru). Unggah ulang file-nya.",
    failed: "Unggahan tidak berhasil.",
  },
  invalidBinary: {
    not_elf: "File ini bukan binary Linux. Pilih file hasil `bun build --compile`, bukan arsip atau skrip.",
    not_64le: "Binary ini bukan 64-bit. Build ulang dengan target arm64 di bawah.",
    not_aarch64: "Binary ini untuk prosesor lain (bukan arm64). Build ulang dengan target arm64 di bawah.",
    interp: "Binary ini memakai loader yang tidak dikenali. Build ulang dengan salah satu target di bawah.",
    truncated: "Binary ini terpotong. Build ulang, lalu unggah lagi.",
  } satisfies Record<InvalidReason, string>,
  runtimeMismatch: (got: string, expected: string) =>
    `Binary ini untuk ${got}, tetapi situs ini berjalan sebagai ${expected}. Build ulang dengan target yang sesuai, lalu unggah lagi.`,
  noSpace: (need: string, free: string) =>
    `Penyimpanan HP tidak cukup: butuh ${need}, tersisa ${free}. Kosongkan ruang, lalu coba lagi.`,
  /** 409 no_folder / deploy blocker: a database site's folder held its only DATABASE_URL; an adopted one is the owner's. */
  noFolder: {
    database: "Folder situs ini hilang. Hapus situs lalu buat ulang, atau pulihkan dari cadangan.",
    adopted:
      "Folder aplikasi situs ini hilang dari HP. Situs adopsi bukan buatan panel, jadi panel tidak membuat foldernya. Pulihkan dari cadangan, atau hapus situs ini dari panel.",
  },
  errorCodes: {
    too_large: "File melebihi batas ukuran di server. Pilih binary yang lebih kecil.",
    invalid_size: "Ukuran file tidak valid. Pilih ulang file-nya.",
    invalid_file_name: "Nama file tidak valid. Ganti nama file (huruf, angka, titik, minus), lalu coba lagi.",
    incomplete: "Sebagian file tidak sampai ke server. Pilih file yang sama untuk melanjutkan.",
    upload_expired:
      "Unggahan ini sudah tidak ada di server (lebih dari 1 jam tanpa potongan baru, atau admin lain memulai unggahan baru). Unggah ulang file-nya.",
    chunk_sha_mismatch: "Potongan rusak di jalan. Lanjutkan unggahan untuk mengirim ulang.",
    no_folder:
      "Folder situs ini tidak ada lagi di HP, jadi binary tidak bisa dipasang. Hapus situs ini lalu buat ulang dengan nama yang sama.",
    child_process_restrictions_required: idAndroid.errorCodes.child_process_restrictions_required,
    integration_required: "Panel belum siap menjalankan situs. Selesaikan persiapan di halaman Situs.",
    ...idSiteSetup.refused,
    no_previous: "Belum ada versi sebelumnya. Rollback bisa dipakai setelah deploy kedua.",
    no_current: "Tidak ada binary yang berjalan, jadi tidak ada yang bisa dikembalikan.",
    invalid_binary: "Binary versi sebelumnya tidak bisa dijalankan di HP ini.",
    runtime_mismatch: "Runtime binary tidak cocok dengan cara situs ini berjalan.",
    no_space: "Penyimpanan HP tidak cukup. Kosongkan ruang, lalu coba lagi.",
  },
  rollback: {
    button: "Kembalikan versi sebelumnya",
    title: (site: string) => `Kembalikan ${site} ke versi sebelumnya?`,
    from: "Dari",
    to: "Ke",
    untracked: (size: string, at: string) => `versi tanpa catatan · ${size} · diubah ${at}`,
    carries: "Ikut dikembalikan",
    carriesList: ["binary aplikasi", "cara menjalankannya (native/grun) untuk situs buatan panel"],
    notCarried: "Tidak ikut dikembalikan",
    notCarriedList: ["variabel lingkungan (.env)", "isi dan struktur database", "file di data/", "domain"],
    note: "Bila versi baru sudah mengubah struktur database, versi lama bisa gagal berjalan. Situs terputus beberapa detik.",
    none: "Belum ada versi sebelumnya.",
    started: "Rollback dimulai.",
  },
  history: {
    title: "Riwayat deploy",
    label: "Riwayat deploy situs",
    columns: {
      at: "Waktu",
      kind: "Jenis",
      version: "Versi",
      size: "Ukuran",
      runtime: "Runtime",
      actor: "Oleh",
      duration: "Durasi",
      status: "Status",
    },
    active: "Aktif",
    view: "Lihat perubahan",
    unknownActor: "pengguna terhapus",
    empty: "Belum ada deploy. Unggah binary pertama untuk menjalankan situs ini.",
    kinds: { deploy: "Deploy", rollback: "Rollback" } satisfies Record<DeployKind, string>,
  },
} as const;
