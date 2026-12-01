import type { FixBlockReason, FixErrorCode, FixFile } from "@/shared/fix.types";
import type { Messages } from "@/shared/i18n";
import { type IntegrationCheckKey, type JobParams, PM2_GUARD_NAME } from "@/shared/site.types";
import type { tSiteSetup } from "./en.site.setup";

/** Copy that may interpolate server params (`{path}`, `{count}` …). */
type Copy = string | ((p: JobParams) => string);
type CheckCopy = { ok: Copy; warning?: Copy; error?: Copy };
const s = (v: JobParams[string] | undefined) => String(v ?? "");

/** Words of `joinNames` / `appNamesText`; also overlaid onto `tSiteSetup.names` for the English helpers. */
const names = { and: "dan", guard: "penjaga pm2" };

/** "blog", "blog dan shop", "blog, shop, dan api" (local copy: id.* may not import en.* at runtime). */
function joinNames(list: readonly string[]): string {
  if (list.length <= 1) return list.join("");
  if (list.length === 2) return `${list[0]} ${names.and} ${list[1]}`;
  return `${list.slice(0, -1).join(", ")}, ${names.and} ${list.at(-1)}`;
}

/** pm2 app names for people: the panel's guard gets a plain label instead of its internal name (QA fix-07 N4). */
const appNamesText = (list: readonly string[]): string =>
  joinNames(list.map((n) => (n === PM2_GUARD_NAME ? names.guard : n)));

/** Indonesian strings of the Persiapan card on /panel/sites (PLAN/03 §5.1, PLAN/06 §4.2); part of `idSite.setup`. */
export const idSiteSetup: Messages<typeof tSiteSetup> = {
  names,
  title: "Persiapan",
  description:
    "Sekali saja: panel menghubungkan situs buatannya ke pm2 agar tetap berjalan setelah HP dinyalakan ulang.",
  checklist: "Hasil pemeriksaan",
  recheck: "Periksa lagi",
  checking: "Memeriksa…",
  checkedAt: (ago: string) => `Diperiksa ${ago}`,
  readyLine: (n: number) => `pm2 siap: ${n} aplikasi terbaca, termasuk situs buatan panel.`,
  stillFailing: (n: number) => `Masih ada ${n} hal yang perlu diperbaiki.`,
  allOk: "Pemeriksaan wajib lolos. pm2 siap menjalankan situs buatan panel.",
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
          ? "apps.json rusak (bukan daftar JSON). Tekan Perbaiki agar panel menyusunnya ulang dari daftar situs panel."
          : "apps.json belum ada. Tekan Periksa lagi, panel akan membuatnya.",
    },
    ecosystem_file: {
      ok: "ecosystem.config.js ada",
      error: (p) =>
        `File ${s(p.path)} tidak ada, jadi pm2 belum tahu aplikasi mana yang dijalankan. Tekan Perbaiki agar panel membuatnya.`,
    },
    ecosystem_loads: {
      ok: "pm2 bisa memuat ecosystem.config.js",
      error:
        "pm2 tidak bisa memuat ecosystem.config.js. Situs yang berjalan tidak terganggu sekarang, tetapi semua aplikasi tidak akan jalan setelah HP dinyalakan ulang. Perbaiki file, lalu periksa lagi.",
    },
    ecosystem_spreads_apps_json: {
      ok: "pm2 ikut menjalankan situs buatan panel",
      error: (p) =>
        p.noSites
          ? "Sebelum situs pertama dibuat, panel perlu menghubungkannya ke pm2."
          : "Situs buatan panel belum ikut dijalankan pm2, jadi tidak berjalan lagi setelah HP dinyalakan ulang.",
    },
    snippet_current: {
      ok: "Situs panel dimuat dengan cara terbaru",
      warning:
        "Blok panel di ecosystem.config.js versi lama. Tekan Perbaiki untuk menggantinya; aplikasimu tidak diubah.",
      error: "pm2 memuat situs panel dengan cara lama: bila satu situs rusak, semua aplikasi bisa berhenti.",
    },
    apps_entries_runnable: {
      ok: "Semua situs di apps.json punya binary",
      warning: (p) => `${s(p.count)} situs di apps.json belum punya binary. pm2 melewatinya sampai di-deploy.`,
      error: (p) =>
        `${s(p.count)} situs di apps.json belum punya binary, dan pm2 memuatnya dengan cara lama yang tidak melewatinya.`,
    },
    pm2_runtime: {
      ok: "Layanan pm2 berjalan",
      error: "Layanan pm2 tidak berjalan, jadi semua situs ikut berhenti.",
    },
    pm2_auto_exit: {
      ok: (p) =>
        p.pending
          ? "Pengaman pm2 sudah dipasang. Aktif setelah HP atau pm2 dimulai ulang."
          : "pm2 tetap hidup tanpa aplikasi",
      warning: "pm2 bisa berhenti sendiri saat semua aplikasi dihentikan.",
    },
    pm2_guard: {
      ok: "Ada aplikasi pm2 selain situs panel",
      warning: "pm2 bisa berhenti sendiri saat situs terakhir dihapus.",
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
        "Opsi pengembang → Disable child process restrictions belum menyala, jadi Android bisa mematikan sshd, pm2, dan runit. Wajib: situs baru tidak bisa dibuat atau di-deploy sampai opsi ini menyala.",
    },
    cloudflare_token: {
      ok: "Token API Cloudflare terisi",
      warning: "Token API Cloudflare belum diisi (opsional). Tanpa token, buat record DNS domain baru secara manual.",
    },
  } satisfies Record<IntegrationCheckKey, CheckCopy>,
  notReady: "pm2 belum siap menjalankan situs buatan panel.",
  notReadyLink: "Selesaikan persiapan di halaman Situs",
  fix: "Perbaiki",
  fixAll: (n: number) => `Perbaiki semua (${n})`,
  fixLabel: (what: string) => `Perbaiki: ${what}`,
  dialog: {
    ecosystem_block: {
      title: "Hubungkan situs panel ke pm2?",
      titleUpdate: "Perbarui cara pm2 memuat situs panel?",
      body: (keep: readonly string[]) =>
        keep.length
          ? `Panel menambahkan satu blok di akhir \`ecosystem.config.js\`. Aplikasi yang sudah ada tetap sama dan tidak dimulai ulang: ${joinNames(keep)}. Situs yang berjalan tidak terganggu.`
          : "Panel menambahkan satu blok di akhir `ecosystem.config.js`. Situs yang berjalan tidak terganggu.",
      addApps: (apps: readonly string[]) => `Saat pm2 dimulai berikutnya, ${joinNames(apps)} ikut dijalankan.`,
      keptApps: (apps: readonly string[]) => `${joinNames(apps)} tetap dijalankan pm2, sekarang lewat blok panel.`,
      oldSpread:
        "Baris lama `...require('./apps.json')` diganti, karena bisa menghentikan semua aplikasi bila `apps.json` rusak.",
      guard: "Karena belum ada aplikasi lain, panel juga menambahkan penjaga kecil (±6 MB) agar pm2 tetap hidup.",
    },
    pm2_auto_exit: {
      title: "Pasang pengaman pm2?",
      body: "Panel mengubah pengaturan layanan pm2 agar tidak berhenti sendiri saat semua aplikasi dihentikan. Berlaku saat pm2 dimulai ulang berikutnya; aplikasi tidak terganggu sekarang.",
    },
    sites_dir_create: {
      title: "Buat folder situs?",
      titleEcosystem: "Buat file ecosystem.config.js?",
      body: (dir: string, ecosystem: boolean) =>
        ecosystem
          ? `Panel membuat folder \`${dir}\` untuk situs-situsmu, beserta \`apps.json\` dan \`ecosystem.config.js\` yang dibaca pm2.`
          : `Panel membuat folder \`${dir}\` untuk situs-situsmu, beserta \`apps.json\`.`,
      ecosystemOnly: (path: string) =>
        `Panel membuat \`${path}\`, file yang memberi tahu pm2 aplikasi mana yang dijalankan, termasuk situs buatan panel.`,
      runningSafe: "Aplikasi yang berjalan tidak terganggu sekarang.",
      stopApps: (apps: readonly string[]) =>
        `${appNamesText(apps)} sedang berjalan tetapi tidak ada di file baru ini: akan berhenti saat pm2 dimulai ulang dan tidak dijalankan lagi. Sekarang tetap berjalan. Agar tetap jalan, tambahkan entrinya ke file itu sebelum memulai ulang pm2.`,
    },
    apps_json_rebuild: {
      title: "Susun ulang apps.json?",
      body: (apps: readonly string[]) =>
        apps.length
          ? `\`apps.json\` rusak, jadi panel menulisnya ulang dari daftar situs panel: ${joinNames(apps)}.`
          : "`apps.json` rusak, jadi panel menulisnya ulang dari daftar situs panel. Belum ada situs yang siap dijalankan, jadi daftarnya kosong.",
    },
    restartNote:
      "pm2 memakai perubahan ini saat dimulai berikutnya. Setelah ini tekan Mulai ulang pm2 sekarang, atau Jalankan pm2 bila pm2 belum berjalan.",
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
  notApplied: "Tidak diterapkan: hasil perubahan tidak bisa dimuat pm2. File lama tetap dipakai.",
  more: "Perubahan oleh panel",
  lastFix: {
    ecosystem: (ago: string) => `File ecosystem diubah panel ${ago}.`,
    pm2_run: (ago: string) => `Run script pm2 diubah panel ${ago}.`,
    apps_json: (ago: string) => `apps.json disusun ulang panel ${ago}.`,
  } satisfies Record<FixFile, (ago: string) => string>,
  lastFixSites: (sites: readonly string[]) => `Situs: ${joinNames(sites)}.`,
  undoAction: "Batalkan perubahan",
  undoLabel: {
    ecosystem: "Batalkan perubahan pada file ecosystem",
    pm2_run: "Batalkan perubahan pada run script pm2",
    apps_json: "Batalkan perubahan pada apps.json",
  } satisfies Record<FixFile, string>,
  undoTitle: (at: string) => `Kembalikan file ke versi ${at}?`,
  undoBody: {
    ecosystem: "Situs buatan panel tidak lagi ikut dijalankan pm2 setelah HP dinyalakan ulang.",
    ecosystemSites: (sites: readonly string[]) =>
      `${joinNames(sites)} tidak berjalan lagi setelah HP dinyalakan ulang. Sekarang tetap berjalan.`,
    pm2_run: "pm2 kembali bisa berhenti sendiri saat semua aplikasi dihentikan.",
    apps_json: "`apps.json` kembali ke isi lama yang rusak.",
    appsJsonSites: (sites: readonly string[]) =>
      `\`apps.json\` kembali ke isi lama yang rusak, jadi ${joinNames(sites)} tidak dijalankan pm2 setelah HP dinyalakan ulang. Sekarang tetap berjalan.`,
  },
  undoChanged: "File sudah diubah lagi setelah perbaikan. Mengembalikan versi lama membuang perubahan itu.",
  undoForce: "Tetap kembalikan",
  undone: "Perubahan dibatalkan.",
  restartPm2: "Mulai ulang pm2 sekarang",
  restartPm2Title: "Mulai ulang pm2 sekarang?",
  restartPm2Body: (apps: readonly string[]) =>
    apps.length
      ? `Semua aplikasi berhenti beberapa detik lalu berjalan lagi: ${appNamesText(apps)}. Pengunjung bisa terputus sebentar.`
      : "pm2 berhenti beberapa detik lalu berjalan lagi.",
  restartPm2Stops: (apps: readonly string[]) =>
    `${appNamesText(apps)} akan berhenti dan tidak dijalankan lagi: sedang berjalan, tetapi tidak ada di \`ecosystem.config.js\`.`,
  restartTyped: "pm2",
  restartWaiting: "Menunggu aplikasi berjalan lagi…",
  restartPm2FileNote: "Perubahan yang dibuat panel pada `ecosystem.config.js` ikut berlaku sekarang.",
  restartNotFound: "Layanan pm2 tidak terdaftar di runit HP ini, jadi pm2 tidak dimulai ulang.",
  restartOk: "pm2 dimulai ulang. Semua aplikasi berjalan lagi.",
  restartCheckFailed: (apps: readonly string[]) =>
    `${appNamesText(apps)} tidak berjalan lagi setelah pm2 dimulai ulang.`,
  restartNotListed: (apps: readonly string[]) =>
    `${appNamesText(apps)} tidak ada di \`ecosystem.config.js\`, jadi pm2 tidak menjalankannya lagi. Tambahkan lagi entrinya ke file itu, lalu mulai ulang pm2.`,
  restartListedHint: "Lihat log aplikasinya untuk tahu kenapa belum berjalan.",
  restartAppsLink: "Buka Aplikasi",
  restartFailedHint: "Mengembalikan file ecosystem ke versi sebelum perbaikan biasanya memulihkannya.",
  restoreAndRestart: "Kembalikan file ecosystem dan mulai ulang pm2",
  restoreAndRestartTitle: "Kembalikan file ecosystem lalu mulai ulang pm2?",
  manual: {
    title: "Cara manual (untuk pengguna teknis)",
    step1: "Buka file ecosystem di Termux:",
    step2: "Tempel blok ini di akhir file:",
    step1Create: "Buat file ecosystem baru di Termux:",
    step2Create: "Isi file dengan teks ini:",
    stepRepair:
      "Perbaiki dulu kesalahan yang disebut di baris Gagal di atas (biasanya tanda kurung atau koma yang kurang).",
    step3: "Simpan. pm2 tidak perlu dimulai ulang.",
    step4: "Tekan Periksa lagi.",
    copyBlock: "Salin blok",
    runScript: "Tambahkan `--no-auto-exit` setelah `pm2-runtime` di file ini, lalu mulai ulang layanan pm2 saat aman:",
    pm2Start: "Menyalakan layanan pm2 dari Termux:",
  },
  errors: {
    busy: "Ada perubahan situs atau cadangan yang sedang berjalan. Coba lagi setelah selesai.",
    changed: "File berubah sejak pratinjau dibuat. Lihat perubahannya lagi.",
    changed_during_fix: "File sedang diubah di HP. Tutup editornya, lalu coba lagi.",
    changed_since: "File sudah diubah lagi setelah perbaikan. Mengembalikan versi lama membuang perubahan itu.",
    validation_failed: "Tidak diterapkan: hasil perubahan tidak bisa dimuat pm2. File lama tetap dipakai.",
    not_fixable: "Panel tidak bisa memperbaiki ini otomatis. Ikuti Cara manual di kartu Persiapan.",
    disk_full: "Memori HP penuh, jadi file tidak diubah.",
    not_writable: "Panel tidak punya izin mengubah file ini, jadi file tidak diubah.",
    not_found: "Salinan file lama sudah tidak ada, jadi perubahan tidak bisa dibatalkan.",
  } satisfies Record<FixErrorCode, string>,
  unfixable: {
    ecosystem_missing: "File `ecosystem.config.js` tidak ada, jadi panel tidak tahu cara pm2 di HP ini dijalankan.",
    ecosystem_unloadable:
      "File `ecosystem.config.js` sekarang tidak bisa dimuat pm2, jadi panel tidak mengubahnya. Perbaiki dulu kesalahannya, lalu periksa lagi.",
    ecosystem_linked:
      "`ecosystem.config.js` adalah tautan ke file lain (bisa juga file yang sudah tidak ada), jadi panel tidak mengubah atau menimpanya.",
    not_config_js: "Nama file ecosystem harus berakhiran `.config.js` agar pm2 membacanya sebagai daftar aplikasi.",
    too_large: "File ecosystem terlalu besar untuk diubah otomatis.",
    not_utf8:
      "File ecosystem memakai penyandian teks selain UTF-8, jadi panel tidak mengubahnya agar isinya tidak rusak.",
    markers_broken: "Penanda blok panel di `ecosystem.config.js` rusak atau dobel, jadi panel tidak mengubahnya.",
    unknown_apps_json_use:
      "`ecosystem.config.js` memuat `apps.json` dengan cara yang tidak dikenali panel, jadi panel tidak mengubahnya.",
    run_script_missing: "Run script layanan pm2 tidak ditemukan.",
    run_script_unknown: "Run script layanan pm2 ditulis dengan cara yang tidak dikenali panel.",
    sites_dir_outside_home: "Folder situs berada di luar folder home Termux, jadi panel tidak membuatnya.",
  } satisfies Record<FixBlockReason, string>,
  unfixableSuffix: "Ikuti Cara manual di bawah.",
  unfixableElsewhere: "Ikuti Cara manual di kartu Persiapan.",
} as const;
