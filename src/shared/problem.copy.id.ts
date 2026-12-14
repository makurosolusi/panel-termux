// Indonesian problem copy (PLAN/08 §5): the overlay of `tProblem` for the web pack and the `id` copy of the server's
// `problemCopy`. Only `import type` from problem.copy.en.ts, so English never lands in the pack through this file.
import { formatBytes, formatDuration, formatNumber, formatTemperature } from "./format.number";
import type { AlertErrorCode, ProblemParams } from "./monitor.types";
import type { ProblemCopy } from "./problem.copy.en";
import { num, str } from "./problem.copy.params";

const BACKUP_ITEM: Partial<Record<string, string>> = {
  globals: "role Postgres",
  panel: "database panel",
  sites: "file situs",
  cloudflared: "konfigurasi tunnel",
  secrets: "kunci rahasia",
};

// Masalah target Google Drive (PLAN/10 §5), per DriveErrorCode.
const DRIVE_TITLE: Partial<Record<string, string>> = {
  drive_api_off: "Google Drive API belum aktif",
  drive_scope_missing: "Google tidak memberi akses Drive",
  drive_no_refresh_token: "Google tidak memberi akses Drive jangka panjang",
  drive_testing_expired: "Google menghentikan akses Drive setelah 7 hari",
  drive_access_revoked: "Akses Google Drive dicabut",
  drive_quota_low: "Google Drive hampir penuh",
  drive_rate_limited: "Google Drive sedang sibuk",
  drive_unreachable: "Google Drive tidak bisa dihubungi",
};
const DRIVE_DETAIL: Partial<Record<string, string>> = {
  drive_api_off: "Aktifkan Google Drive API di project Google Cloud, tunggu satu menit, lalu tekan Uji.",
  drive_scope_missing: "Tekan Hubungkan lagi dan centang kotak Google Drive di layar Google.",
  drive_no_refresh_token: "Tekan Hubungkan lagi di Pengaturan → Cadangan.",
  drive_testing_expired: "Aplikasi Google-mu masih dalam mode Testing. Publikasikan, lalu tekan Hubungkan ulang.",
  drive_access_revoked: "Tekan Hubungkan ulang di Pengaturan → Cadangan.",
  drive_quota_low:
    "Satu item cadangan dilewati agar Gmail tetap jalan. Kosongkan ruang atau simpan cadangan lebih sedikit hari.",
  drive_rate_limited: "Cadangan berikutnya akan mencoba lagi.",
  drive_unreachable: "Tidak ada internet? Cadangan berikutnya akan mencoba lagi.",
};

function domainReason(_target: string, params: ProblemParams): string {
  const local = num(params.local);
  const port = num(params.port);
  if (num(params.status) === 530) return "Cloudflare tidak terhubung ke tunnel cloudflared di HP.";
  if (params.dns === true && local !== null && local < 500)
    return "HP tidak bisa mencari nama domain ini (DNS), padahal aplikasi menjawab di HP. Jika situs terbuka dari jaringan lain, yang gagal hanya DNS di HP. Coba Private DNS one.one.one.one di pengaturan Android.";
  if (local !== null) return `Aplikasi di HP menjawab ${local}, jadi masalahnya di tunnel.`;
  return port !== null ? `Aplikasi di port ${port} tidak menjawab.` : "Domain tidak menjawab dari internet.";
}

const ALERT_REASON: Partial<Record<AlertErrorCode, string>> = {
  telegram_token_invalid: "Token bot ditolak Telegram. Periksa token di Pengaturan.",
  telegram_chat_not_found: "Chat tujuan tidak ditemukan. Kirim pesan ke bot, lalu pilih chat lagi.",
  telegram_forbidden: "Bot diblokir atau dikeluarkan dari grup.",
  telegram_conflict: "Bot sedang dipakai aplikasi lain (webhook).",
};
const ALERT_REASON_OTHER = "Telegram tidak bisa dijangkau dari HP.";

const n0 = (v: unknown) => formatNumber(num(v) ?? 0, 0, "id");

/** Indonesian problem copy, same shape and arity as `tProblem`. */
export const idProblem: ProblemCopy = {
  codes: {
    service_down: {
      title: (target: string) => `Layanan ${target} mati`,
      detail: (_target: string, params: ProblemParams) => {
        const sec = num(params.downSec);
        return sec === null ? "Seharusnya berjalan." : `Seharusnya berjalan. Mati sejak ${formatDuration(sec, "id")}.`;
      },
    },
    service_crash_loop: {
      title: (target: string) => `Layanan ${target} terus dimulai ulang`,
      detail: (target: string) => `runit menyalakannya lagi tapi langsung berhenti. Lihat log ${target}.`,
    },
    service_unsupervised: {
      title: (target: string, params: ProblemParams) =>
        params.orphan ? `Layanan ${target} berjalan tanpa runit` : `runit tidak lagi mengawasi ${target}`,
      detail: () =>
        "Android menghentikan pengawasnya (runsv). Jangan nyalakan runit secara manual sekarang: nyalakan ulang HP. Sebelumnya, nyalakan Opsi pengembang → Disable child process restrictions dan atur baterai Termux, Termux:Boot, dan Termux:API ke Tanpa batasan dengan Autostart menyala.",
    },
    child_process_restrictions: {
      title: () => "Android diatur untuk mematikan proses latar belakang",
      detail: () =>
        "Opsi pengembang → Disable child process restrictions belum menyala, jadi Android bisa menghentikan sshd, runit, dan situs kapan saja. Nyalakan (langkah: Situs → Persiapan), lalu tekan Periksa lagi.",
    },
    apps_unavailable: {
      title: () => "Status situs tidak bisa dibaca",
      detail: () => "Panel tidak bisa membaca layanan situs, jadi tidak tahu apakah situs berjalan.",
    },
    app_crash_loop: {
      title: (target: string) => `Aplikasi ${target} terus dimulai ulang`,
      detail: (_target: string, params: ProblemParams) =>
        `${n0(params.restarts10m)}× dalam 10 mnt terakhir. Lihat log aplikasi.`,
    },
    site_hung: {
      title: (target: string) => `Situs ${target} berhenti menjawab`,
      detail: (_target: string, params: ProblemParams) =>
        params.restarted === true
          ? `Aplikasinya berjalan tetapi tidak menjawab ${n0(params.ticks)} pemeriksaan berturut-turut, jadi panel memulai ulang. Lihat log aplikasi bila terulang.`
          : `Aplikasinya berjalan tetapi tidak menjawab ${n0(params.ticks)} pemeriksaan berturut-turut. Panel memulai ulang sendiri paling banyak sekali per 30 mnt: mulai ulang atau lihat log aplikasi.`,
    },
    domain_unreachable: { title: (target: string) => `${target} tidak bisa dijangkau`, detail: domainReason },
    domain_http_error: {
      title: (target: string, params: ProblemParams) => `${target} menjawab HTTP ${str(params.status)}`,
      detail: domainReason,
    },
    internet_down: {
      title: () => "HP tidak terhubung ke internet",
      detail: () => "Semua domain tidak bisa dijangkau dari HP. Notifikasi terkirim setelah koneksi pulih.",
    },
    backup_not_configured: {
      title: () => "Cadangan belum diatur",
      detail: () => "Tanpa cadangan, data situs hilang bila HP rusak. Atur penyimpanan R2/S3.",
    },
    backup_failed: {
      title: () => "Cadangan terakhir gagal",
      detail: () => "Lihat detailnya di halaman Cadangan.",
    },
    backup_partial: {
      title: () => "Cadangan terakhir hanya sebagian berhasil",
      detail: () => "Lihat item yang gagal di halaman Cadangan.",
    },
    backup_stale: {
      title: (_target: string, params: ProblemParams) => `Tidak ada cadangan dalam ${n0(params.hours)} jam terakhir`,
      detail: () => "Cadangan harian mungkin tidak berjalan.",
    },
    backup_item_stale: {
      title: (_target: string, params: ProblemParams) => {
        const hours = num(params.hours);
        const name = BACKUP_ITEM[str(params.itemKind)] ?? str(params.name);
        return hours === null
          ? `Cadangan ${name} belum pernah berhasil`
          : `Cadangan ${name} sudah ${formatNumber(hours, 0, "id")} jam tidak berhasil`;
      },
      detail: () => "Item ini gagal di cadangan terakhir. Lihat halaman Cadangan.",
    },
    backup_status_error: {
      title: () => "Status cadangan tidak bisa dibaca",
      detail: () => "Buka Kesehatan sistem untuk melihat penyebabnya.",
    },
    backup_target_error: {
      title: (_target: string, params: ProblemParams) =>
        DRIVE_TITLE[str(params.code)] ?? "Cadangan Google Drive perlu dicek",
      detail: (_target: string, params: ProblemParams) =>
        DRIVE_DETAIL[str(params.code)] ?? "Buka Pengaturan → Cadangan lalu tekan Uji untuk melihat jawaban Google.",
    },
    backup_space_low: {
      title: () => "Google Drive mulai penuh",
      detail: (_target: string, params: ProblemParams) => {
        const days = num(params.days);
        return `Drive terisi ${n0(params.percent)}%. Cadangan memakai ${n0(params.backupPercent)}% darinya; sisanya data Google lain (Gmail, Foto). ${
          days === null
            ? "Kosongkan ruang sebelum mengganggu cadangan."
            : days === 0
              ? "Cadangan sudah mencapai batas sekarang. Kosongkan ruang atau simpan cadangan lebih sedikit hari."
              : `Dengan laju ini cadangan mencapai batas dalam sekitar ${n0(days)} hari. Kosongkan ruang atau simpan cadangan lebih sedikit hari.`
        }`;
      },
    },
    backup_secrets_included: {
      title: () => "Cadangan menyertakan rahasia",
      detail: () => "Token dan kunci ikut tersimpan di bucket. Jaga akses ke bucket, atau matikan di Pengaturan.",
    },
    key_mismatch: {
      title: () => "Kunci data tidak cocok",
      detail: () => "Pengaturan rahasia tidak bisa dibuka. Buka Kesehatan sistem → Kunci data.",
    },
    access_not_seen: {
      title: () => "Cloudflare Access tidak terlihat",
      detail: () => "Panel dibuka tanpa melewati Cloudflare Access. Periksa aturan Access.",
    },
    disk_low: {
      title: () => "Penyimpanan hampir penuh",
      detail: (_target: string, params: ProblemParams) =>
        `Tinggal ${formatNumber(num(params.freePct) ?? 0, 1, "id")}% (${formatBytes(num(params.freeBytes) ?? 0, "id")}) bebas.`,
    },
    battery_low: {
      title: (_target: string, params: ProblemParams) => `Baterai tinggal ${n0(params.percent)}% dan tidak mengisi`,
      detail: () => "Server ikut mati bila baterai habis. Colokkan charger.",
    },
    battery_hot: {
      title: (_target: string, params: ProblemParams) =>
        `Baterai panas (${formatTemperature(num(params.temperatureC), "id")})`,
      detail: () => "Pindahkan HP ke tempat sejuk atau lepas casingnya.",
    },
    battery_health_bad: {
      title: (_target: string, params: ProblemParams) => `Android melaporkan baterai ${str(params.health)}`,
      detail: () => "Cabut charger bila HP panas; baterai yang rusak perlu diganti.",
    },
    phone_rebooted: {
      title: (_target: string, params: ProblemParams) => `HP menyala ulang ${n0(params.uptimeMin)} menit lalu`,
      detail: () => "Situs dan layanan menyala lagi sendiri. Periksa semuanya sudah berjalan.",
    },
    domain_slow: {
      title: (target: string) => `${target} lambat menjawab`,
      detail: (_target: string, params: ProblemParams) =>
        `Biasanya ${n0(params.p50Ms)} ms (paling lambat ${n0(params.p95Ms)} ms); batasnya ${n0(params.thresholdMs)} ms.`,
    },
    alerts_failing: {
      title: () => "Notifikasi Telegram gagal terkirim",
      detail: (_target: string, params: ProblemParams) =>
        ALERT_REASON[str(params.reason) as AlertErrorCode] ?? ALERT_REASON_OTHER,
    },
    site_job_failed: {
      title: (target: string) => `Perubahan situs ${target} belum selesai`,
      detail: () => "Buka perubahan ini untuk membersihkan atau mengulang.",
    },
    host_rebooted: {
      title: () => "HP baru saja menyala ulang",
      detail: (_target: string, params: ProblemParams) =>
        `Aktif ${n0(params.uptimeMin)} mnt. Periksa apakah semua layanan sudah berjalan.`,
    },
    panel_restarted_unexpectedly: {
      title: () => "Panel sempat berhenti tak terduga",
      detail: () => "Panel tidak dimatikan dengan rapi (mungkin dihentikan Android).",
    },
  },
  recovered: (title: string, durationSec: number) => `${title} · berlangsung ${formatDuration(durationSec, "id")}`,
  internetRecovered: (durationSec: number) =>
    `HP sempat tidak terhubung internet selama ${formatDuration(durationSec, "id")}`,
  recoveredWhileOffline: (title: string, lastSeenAgoSec: number) =>
    `${title} · pulih saat panel tidak berjalan (terakhir terlihat ${formatDuration(lastSeenAgoSec, "id")} lalu)`,
};
