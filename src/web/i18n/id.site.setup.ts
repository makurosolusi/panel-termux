import type { FixBlockReason, FixErrorCode, FixFile } from "@/shared/fix.types";
import type { Messages } from "@/shared/i18n";
import type { IntegrationCheckKey, JobParams, SiteRefusedReason } from "@/shared/site.types";
import type { tSiteSetup } from "./en.site.setup";

/** Copy that may interpolate server params (`{path}`, `{count}` …). */
type Copy = string | ((p: JobParams) => string);
type CheckCopy = { ok: Copy; warning?: Copy; error?: Copy };
const s = (v: JobParams[string] | undefined) => String(v ?? "");

/** Word of `joinNames`; also overlaid onto `tSiteSetup.names` for the English helper. */
const names = { and: "dan" };

/** "blog", "blog dan shop", "blog, shop, dan api" (local copy: id.* may not import en.* at runtime). */
function joinNames(list: readonly string[]): string {
  if (list.length <= 1) return list.join("");
  if (list.length === 2) return `${list[0]} ${names.and} ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, ${names.and} ${list.at(-1)}`;
}

/** Indonesian strings of the Persiapan card on /panel/sites (PLAN/03 §5.1, PLAN/06 §4.2); part of `idSite.setup`. */
export const idSiteSetup: Messages<typeof tSiteSetup> = {
  names,
  title: "Persiapan",
  description:
    "Panel menjalankan tiap situs sebagai layanan runit sendiri, jadi setiap situs hidup lagi otomatis dan ikut menyala setelah HP dinyalakan ulang.",
  checklist: "Hasil pemeriksaan",
  recheck: "Periksa lagi",
  checking: "Memeriksa…",
  checkedAt: (ago: string) => `Diperiksa ${ago}`,
  readyLine: "Panel siap menjalankan situsmu.",
  stillFailing: (n: number) => `Masih ada ${n} hal yang perlu diperbaiki.`,
  allOk: "Pemeriksaan wajib lolos. Panel siap menjalankan situsmu.",
  tokenLink: "Isi token di Pengaturan",
  adoptTitle: "Situs yang sudah berjalan",
  adoptBody: (n: number) =>
    `${n} domain sudah diarahkan ke aplikasi di HP ini tetapi belum tercatat. Adopsi agar bisa di-deploy dari panel.`,
  adoptLink: "Lihat yang belum dikelola",
  checks: {
    sites_dir: {
      ok: "Folder situs ada",
      error: (p) =>
        `Folder ${s(p.path)} belum ada. Tekan Perbaiki agar panel membuatnya, atau ubah folder situs di Pengaturan.`,
    },
    apps_json: {
      ok: "apps.json terbaca",
      error: (p) =>
        p.reason === "invalid"
          ? "apps.json rusak (bukan daftar JSON, atau ada entri dengan kunci yang tidak dikenal panel). Tekan Perbaiki agar panel menyusunnya ulang."
          : "apps.json belum ada. Tekan Periksa lagi, panel akan membuatnya.",
    },
    supervisor: {
      ok: "Pengawas situs (runit) berjalan",
      error: (p) =>
        p.reason === "pm2_present"
          ? "Layanan pm2 lama masih berjalan, jadi situs tidak bisa dimulai. Hentikan di Termux dengan `panel service stop pm2`, lalu periksa lagi."
          : p.reason === "tools_missing"
            ? "`flock` atau `setsid` belum terpasang, jadi panel tidak bisa menjalankan situs dengan aman. Di Termux jalankan `pkg install util-linux`, lalu periksa lagi."
            : "Pengawas runit tidak berjalan, jadi situs tidak bisa dimulai atau tetap hidup. Nyalakan ulang HP agar Termux:Boot menyalakannya, lalu periksa lagi.",
    },
    apps_entries_runnable: {
      ok: "Semua situs di apps.json punya binary",
      warning: (p) => `${s(p.count)} situs di apps.json belum punya binary. Situs itu tetap berhenti sampai di-deploy.`,
      error: (p) => `${s(p.count)} situs di apps.json belum punya binary, jadi belum bisa dimulai sampai di-deploy.`,
    },
    tunnel: {
      ok: "Tunnel cloudflared terdeteksi",
      error: "Tunnel cloudflared belum terdeteksi. Periksa ~/.cloudflared/config.yml di HP, lalu periksa lagi.",
    },
    child_process_restrictions: {
      ok: (p) =>
        p.confirmed
          ? "Disable child process restrictions dikonfirmasi manual untuk build Android ini"
          : "Pembatasan proses anak Android mati (Disable child process restrictions menyala)",
      warning:
        "Pengaturan proses anak Android tidak bisa dibaca. Pastikan Opsi pengembang → Disable child process restrictions menyala.",
      error:
        "Opsi pengembang → Disable child process restrictions belum menyala, jadi Android bisa mematikan sshd, situsmu, dan runit. Wajib: situs baru tidak bisa dibuat atau di-deploy sampai opsi ini menyala.",
    },
    cloudflare_token: {
      ok: "Token API Cloudflare terisi",
      warning: "Token API Cloudflare belum diisi (opsional). Tanpa token, buat record DNS domain baru secara manual.",
    },
  } satisfies Record<IntegrationCheckKey, CheckCopy>,
  notReady: "Panel belum siap menjalankan situs.",
  notReadyLink: "Selesaikan persiapan di halaman Situs",
  fix: "Perbaiki",
  fixAll: (n: number) => `Perbaiki semua (${n})`,
  fixLabel: (what: string) => `Perbaiki: ${what}`,
  dialog: {
    sites_dir_create: {
      title: "Buat folder situs?",
      body: (dir: string) => `Panel membuat folder \`${dir}\` untuk situs-situsmu, beserta \`apps.json\`.`,
    },
    apps_json_rebuild: {
      title: "Susun ulang apps.json?",
      body: (apps: readonly string[], fromBackup: boolean) =>
        fromBackup
          ? "`apps.json` rusak, jadi panel memulihkannya dari salinan terakhir yang baik, `apps.json.bak`. Situs hasil adopsi tetap ada di daftar."
          : apps.length
            ? `\`apps.json\` rusak, jadi panel menulisnya ulang dari daftar situs panel: ${joinNames(apps)}. Situs hasil adopsi yang hanya ada di file lama tidak ikut ditambahkan lagi.`
            : "`apps.json` rusak, jadi panel menulisnya ulang dari daftar situs panel. Belum ada situs yang siap dijalankan, jadi daftarnya kosong.",
    },
    backupNote: "Salinan file lama disimpan, jadi perubahan ini bisa dibatalkan.",
    showDiff: "Lihat perubahan pada file",
    loading: "Menyiapkan pratinjau…",
    apply: "Terapkan",
    cancel: "Batal",
    applying: "Menerapkan…",
  },
  dialogAll: { title: (n: number) => `Perbaiki ${n} hal sekaligus?` },
  diff: {
    label: (path: string) => `Perubahan pada ${path}`,
    added: "ditambah",
    removed: "dihapus",
  },
  done: "Diperbaiki. Pemeriksaan sudah diulang.",
  doneAll: (n: number) => `${n} hal diperbaiki. Pemeriksaan sudah diulang.`,
  more: "Perubahan oleh panel",
  lastFix: {
    apps_json: (ago: string) => `apps.json disusun ulang panel ${ago}.`,
  } satisfies Record<FixFile, (ago: string) => string>,
  lastFixSites: (sites: readonly string[]) => `Situs: ${joinNames(sites)}.`,
  undoAction: "Batalkan perubahan",
  undoLabel: {
    apps_json: "Batalkan perubahan pada apps.json",
  } satisfies Record<FixFile, string>,
  undoTitle: (at: string) => `Kembalikan file ke versi ${at}?`,
  undoBody: {
    apps_json: "`apps.json` kembali ke isi lama yang rusak.",
    appsJsonSites: (sites: readonly string[]) =>
      `\`apps.json\` kembali ke isi lama yang rusak, jadi ${joinNames(sites)} tidak bisa menyala lagi setelah HP dinyalakan ulang. Sekarang tetap berjalan.`,
  },
  undoChanged: "File sudah diubah lagi setelah perbaikan. Mengembalikan versi lama membuang perubahan itu.",
  undoForce: "Tetap kembalikan",
  undone: "Perubahan dibatalkan.",
  refused: {
    unsupervised:
      "Pengawas situs (runit) tidak berjalan untuk situs ini, jadi panel tidak bisa mengendalikannya. Nyalakan ulang HP agar Termux:Boot menyalakan runit lagi, lalu coba lagi.",
    pm2_present:
      "Layanan pm2 lama masih berjalan, jadi situs tidak bisa dimulai. Hentikan di Termux dengan `panel service stop pm2`, lalu coba lagi. `panel docs pm2` menjelaskan langkah pindahnya.",
    foreign_service:
      "Ada layanan runit dengan nama situs ini (`site-…`) yang bukan buatan panel, jadi dibiarkan. Ganti nama situs atau hapus folder layanan itu secara manual.",
    tools_missing:
      "`flock` atau `setsid` belum terpasang, jadi panel tidak bisa menjalankan situs dengan aman. Di Termux jalankan `pkg install util-linux`, lalu coba lagi.",
  } satisfies Record<SiteRefusedReason, string>,
  errors: {
    busy: "Ada perubahan situs atau cadangan yang sedang berjalan. Coba lagi setelah selesai.",
    changed: "File berubah sejak pratinjau dibuat. Lihat perubahannya lagi.",
    changed_during_fix: "File sedang diubah di HP. Tutup editornya, lalu coba lagi.",
    changed_since: "File sudah diubah lagi setelah perbaikan. Mengembalikan versi lama membuang perubahan itu.",
    not_fixable: "Panel tidak bisa memperbaiki ini otomatis. Perbaiki sendiri di Termux, lalu periksa lagi.",
    disk_full: "Memori HP penuh, jadi file tidak diubah.",
    not_writable: "Panel tidak punya izin mengubah file ini, jadi file tidak diubah.",
    not_found: "Salinan file lama sudah tidak ada, jadi perubahan tidak bisa dibatalkan.",
  } satisfies Record<FixErrorCode, string>,
  unfixable: {
    sites_dir_outside_home: "Folder situs ada di luar folder home Termux, jadi panel tidak membuatnya.",
  } satisfies Record<FixBlockReason, string>,
  unfixableSuffix: "Buat sendiri di Termux, lalu periksa lagi.",
  unfixableElsewhere: "Perbaiki sendiri di Termux, lalu periksa lagi di kartu Persiapan.",
} as const;
