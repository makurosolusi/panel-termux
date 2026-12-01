import type { Messages } from "@/shared/i18n";
import type { SiteRuntime } from "@/shared/site.types";
import type { tSiteDetail } from "./en.site-detail";
import { idAndroid } from "./id.android";

type DeployBlocker = "integration" | "no_folder" | "pm2_not_running" | "child_process";

/** Indonesian strings of /panel/sites/:name: header, anchors, banners, info, domains, env (+ paste), settings, delete. */
export const idSiteDetail: Messages<typeof tSiteDetail> = {
  back: "Semua situs",
  loading: "Memuat…",
  notFound: "Situs ini tidak ditemukan. Mungkin sudah dihapus atau namanya berubah.",
  toList: "Ke daftar situs",
  header: {
    deploy: "Deploy",
    restart: "Mulai ulang",
    more: (name: string) => `Aksi lain untuk ${name}`,
    health: "Cek kesehatan",
    appLog: "Log aplikasi",
    jobs: "Riwayat perubahan situs",
    delete: "Hapus situs",
    lastDeploy: (rel: string, actor: string | null) => `Deploy terakhir ${rel}${actor ? ` oleh ${actor}` : ""}`,
    neverDeployed: "Belum pernah deploy",
    adopted: "Diadopsi",
    restartTitle: (name: string) => `Mulai ulang aplikasi ${name}?`,
    restartBody: "Aplikasi berhenti sebentar lalu dijalankan lagi, jadi situs tidak bisa dibuka beberapa detik.",
    restartAfter: "Setelah itu panel memeriksa kesehatan situs dan menampilkan hasilnya di halaman progres.",
    healthy: (status: number, path: string, ms: number) => `Sehat: HTTP ${status} dari ${path} dalam ${ms} ms.`,
    unhealthy: (status: number, path: string) => `Tidak sehat: ${path} menjawab ${status}. Lihat log aplikasi.`,
    noAnswer: (path: string) => `Tidak sehat: ${path} tidak menjawab. Lihat log aplikasi.`,
    healthFailed: "Cek kesehatan tidak bisa dijalankan. Coba lagi sebentar lagi.",
    pm2Unknown: "Status aplikasi tidak bisa dibaca dari pm2.",
    missingFromPm2Help:
      "pm2 tidak menjalankan situs ini. Tekan Jalankan lagi; panel memuatnya ulang dari daftar situs panel.",
    missingFromPm2Adopted:
      "pm2 tidak menjalankan aplikasi ini. Tekan Jalankan lagi untuk memuatnya dari `ecosystem.config.js`.",
    /** Label of the restart button while pm2 does not run the app (PLAN/06 §6.3). */
    runAgain: "Jalankan lagi",
    pm2Down: "Layanan pm2 sedang tidak berjalan. Jalankan pm2 dulu, lalu tekan tombol di bawah.",
    runAgainTitle: (name: string) => `Jalankan lagi aplikasi ${name}?`,
    runAgainBody: "Panel memuat aplikasi ini ke pm2 lagi. Situs bisa dibuka setelah aplikasinya berjalan.",
  },
  anchors: {
    label: "Bagian halaman",
    summary: "Ringkasan",
    deploy: "Deploy",
    domains: "Domain",
    env: "Variabel lingkungan",
    settings: "Pengaturan",
  },
  banner: {
    running: "Ada perubahan yang sedang berjalan pada situs ini. Aksi lain menunggu sampai selesai.",
    busyOther: (target: string) =>
      `Perubahan lain sedang berjalan (${target}). Aksi di halaman ini menunggu sampai selesai.`,
    viewJob: "Lihat progres",
    interrupted:
      "Perubahan terakhir situs ini terputus sebelum selesai. Pulihkan agar file dan konfigurasinya rapi lagi.",
    openJob: "Buka dan pulihkan",
    restartPending:
      "Variabel lingkungan sudah disimpan, tetapi aplikasi belum dimulai ulang. Nilai baru berlaku setelah mulai ulang.",
    blockers: {
      integration: "pm2 belum siap menjalankan situs buatan panel. Selesaikan persiapan di halaman Situs, lalu deploy.",
      pm2_not_running: "Layanan pm2 tidak berjalan, jadi semua situs ikut berhenti.",
      child_process: idAndroid.blocked,
    } satisfies Record<Exclude<DeployBlocker, "no_folder">, string>, // no_folder: idDeploy.noFolder
    toSites: "Buka halaman Situs",
  },
  info: {
    app: "Aplikasi pm2",
    port: "Port",
    runtime: "Runtime",
    runtimes: { native: "Android native", grun: "glibc lewat grun" } satisfies Record<SiteRuntime, string>,
    database: "Database",
    noDatabase: "Tanpa database",
    dir: "Folder",
    managed: "Dikelola",
    managedYes: "Dibuat lewat panel",
    managedNo: "Diadopsi (entri pm2 ditulis manual)",
    createdAt: "Dibuat",
  },
  domains: {
    description: "Domain yang mengarah ke situs ini lewat Cloudflare Tunnel.",
    dnsManaged: "DNS otomatis",
    dnsManual: "DNS manual",
    add: "Tambah domain",
    addTitle: "Tambah domain",
    addBody: "Isi 1–5 domain. Semuanya ditambahkan dalam satu perubahan.",
    field: (n: number) => `Domain ${n}`,
    placeholder: "mis. www.contoh.com",
    addRow: "Tambah baris",
    removeRow: (n: number) => `Hapus baris domain ${n}`,
    checking: "Memeriksa…",
    available: "Tersedia.",
    checkFailed: "Domain belum bisa diperiksa. Periksa koneksi, lalu coba lagi.",
    submit: "Tambah domain",
    remove: (host: string) => `Hapus domain ${host}`,
    removeTitle: (host: string) => `Hapus domain ${host}?`,
    removeBody:
      "Domain ini berhenti mengarah ke situs: rutenya di cloudflared dihapus, begitu juga record DNS otomatisnya.",
    removeHandBody:
      "Rute domain ini ditulis manual di config cloudflared. Panel menghapus baris rute itu, jadi domain berhenti mengarah ke situs. Bagian lain config tidak diubah.",
    removeDnsNote:
      "Bila record DNS tidak bisa dihapus, domain tetap dilepas dan record-nya dibiarkan. Hapus sendiri di dasbor Cloudflare.",
    last: "Situs harus punya minimal satu domain. Untuk melepas domain terakhir, hapus situsnya.",
    blip: (hosts: readonly string[]) =>
      hosts.length > 0
        ? `cloudflared dimulai ulang sekali. Semua domain di HP ini terputus 3–10 dtk, termasuk ${hosts.join(", ")}.`
        : "cloudflared dimulai ulang sekali. Semua domain di HP ini terputus 3–10 dtk.",
  },
  env: {
    description: "Nilai tidak pernah ditampilkan setelah disimpan. Isi kolom untuk mengganti nilai.",
    empty: "Belum ada variabel. Tambah variabel bila aplikasi butuh konfigurasi selain PORT.",
    key: "Nama",
    keyLabel: (n: number) => `Nama variabel baris ${n}`,
    value: "Nilai",
    add: "Tambah variabel",
    replace: "Ganti nilai",
    replacePlaceholder: "Nilai baru",
    unset: "Hapus",
    undo: "Batalkan",
    remove: (key: string) => `Hapus baris ${key || "kosong"}`,
    show: "Tampilkan nilai",
    hide: "Sembunyikan nilai",
    badges: {
      locked: "Diatur panel",
      pm2: "Diatur oleh pm2",
      replace: "Akan diganti",
      new: "Baru",
      unset: "Akan dihapus",
    },
    lockedHelp: "Ditulis panel sendiri dan tidak bisa diubah di sini.",
    pm2Help: "Nilai di ecosystem.config.js menang; mengubahnya di sini tidak berpengaruh.",
    errors: {
      invalid: "Pakai huruf, angka, dan _ saja (maks 128), dan jangan diawali angka.",
      reserved: "Diisi otomatis oleh panel.",
      duplicate: "Nama ini sudah dipakai di baris lain.",
      empty: "Nama wajib diisi.",
      multiline: "Nilai multi-baris belum didukung.",
      quote: "Nilai yang memuat ' sekaligus \" atau \\, atau berakhir dengan \\, tidak bisa disimpan.",
      too_long: "Nilai terlalu panjang (maks 16.384 karakter).",
    },
    summary: (set: number, added: number, unset: number) =>
      [set && `${set} diganti`, added && `${added} baru`, unset && `${unset} dihapus`].filter(Boolean).join(" · ") ||
      "Belum ada perubahan",
    save: "Simpan",
    saveRestart: "Simpan dan mulai ulang",
    saveRestartHint: "Bila aplikasi tidak sehat setelah mulai ulang, nilai lama dipulihkan otomatis.",
    noRestart: "Aplikasi belum pernah di-deploy, jadi belum bisa dimulai ulang.",
    saved: "Variabel lingkungan disimpan. Mulai ulang aplikasi agar berlaku.",
    discard: "Buang perubahan",
  },
  paste: {
    open: "Tempel .env",
    title: "Tempel isi .env",
    body: "Tempel isi file .env. Baris kosong dan komentar (#) dilewati.",
    label: "Isi .env",
    preview: "Pratinjau",
    nothing: "Belum ada baris KEY=nilai yang terbaca.",
    cols: { key: "Nama", action: "Aksi", value: "Nilai" },
    actions: { new: "Baru", replace: "Ganti nilai", skip: "Dilewati" },
    masked: (n: number) => `•••• (${n} karakter)`,
    line: (n: number) => `baris ${n}`,
    problems: {
      invalid: "Nama tidak valid.",
      locked: "Diatur panel, tidak bisa diubah.",
      pm2: "Diatur oleh pm2: nilai di ecosystem.config.js menang.",
      duplicate: "Ditulis lagi di bawah; baris terakhir yang dipakai.",
      multiline: "Nilai multi-baris belum didukung.",
      quote: "Kombinasi tanda kutip ini tidak bisa disimpan.",
      too_long: "Nilai terlalu panjang.",
      dollar:
        "Bun membaca $NAMA sebagai variabel. Panel menyimpan nilainya apa adanya, jadi aplikasimu akan melihat $ secara literal.",
    },
    apply: "Terapkan ke daftar",
    applied: (n: number) => `${n} variabel diterapkan ke daftar. Tekan Simpan untuk mengirim.`,
    note: "Nilai tidak dikirim sampai kamu menekan Simpan. Setelah disimpan, nilai tidak bisa dilihat lagi.",
  },
  settings: {
    title: "Cek kesehatan",
    description: "Dipakai setelah deploy, mulai ulang, dan ganti variabel lingkungan untuk memastikan situs menjawab.",
    path: "Path",
    pathHint: "mis. /api/health. Harus diawali /.",
    expect: "Status yang diharapkan",
    expects: { lt500: "Apa pun di bawah 500", "2xx3xx": "2xx atau 3xx" },
    timeout: "Batas waktu (dtk)",
    timeoutHint: (min: number, max: number) => `${min}–${max} dtk.`,
    errors: {
      path: "Path harus diawali / dan tanpa spasi.",
      timeout: (min: number, max: number) => `Isi angka bulat ${min}–${max}.`,
    },
    save: "Simpan",
    saved: "Pengaturan cek kesehatan disimpan.",
  },
  remove: {
    zone: "Zona berbahaya",
    zoneBody: "Menghapus situs tidak bisa dibatalkan.",
    zoneBodyAdopted:
      "Hanya catatan situs ini di panel yang dihapus. Folder, aplikasi pm2, domain, dan database tetap ada.",
    button: "Hapus situs",
    title: (name: string) => `Hapus situs ${name}?`,
    stops: (hosts: string) => `Domain berhenti bisa dibuka: ${hosts}.`,
    removes: (dir: string, app: string) => `Yang dihapus: aplikasi pm2 ${app}, folder ${dir} beserta data/.`,
    removesNoFolder: (dir: string, app: string) =>
      `Yang dihapus: aplikasi pm2 ${app}. Folder ${dir} sudah tidak ada di HP.`,
    removesDb: (db: string) => `Database ${db} beserta role-nya ikut dihapus, kecuali kamu memilih menyimpannya.`,
    adopted:
      "Situs ini diadopsi, jadi hanya catatannya di panel yang dihapus. Folder, aplikasi pm2, domain, dan database-nya tidak disentuh.",
    backup: (db: string, at: string) => `Cadangan terakhir database ${db}: ${at}.`,
    noBackup: (db: string) => `Database ${db} belum pernah dicadangkan.`,
    backupUnknown: "Info cadangan tidak bisa dimuat. Periksa halaman Cadangan sebelum menghapus.",
    backupNow: "Buka Cadangan",
    keepData: "Simpan folder dan file situs",
    keepDatabase: "Simpan database",
    keepDbReason: "Dicentang otomatis karena database belum dicadangkan dalam 24 jam terakhir.",
    keepDataReason: "Dicentang otomatis karena folder situs belum dicadangkan dalam 24 jam terakhir.",
    confirm: (name: string) => `Hapus situs ${name}`,
    confirmAdopted: "Hapus situs",
  },
  errorCodes: {
    last_hostname: "Situs harus punya minimal satu domain. Untuk melepas domain terakhir, hapus situsnya.",
    hand_written:
      "Rute domain ini ditulis manual di config cloudflared, jadi panel perlu konfirmasi tambahan. Ketik nama domainnya di bawah, lalu hapus lagi.",
    confirm_mismatch: "Nama yang diketik tidak sama dengan nama situs. Ketik ulang persis sama.",
    busy_backup: "Cadangan sedang berjalan. Tunggu sampai selesai, lalu hapus situs ini.",
    env_locked: "Variabel ini diatur panel dan tidak bisa diubah.",
    invalid_env: "Ada variabel yang tidak valid. Periksa nama dan nilainya, lalu simpan lagi.",
    invalid_settings: "Pengaturan cek kesehatan tidak valid. Periksa path dan batas waktu.",
    invalid_hostname: "Ada domain yang tidak valid. Periksa penulisannya, lalu coba lagi.",
    no_folder: "Folder situs ini tidak ada di HP, jadi .env tidak bisa ditulis.",
    pm2_not_running:
      "Layanan pm2 tidak berjalan, jadi semua situs ikut berhenti. Tutup dialog ini, tekan Jalankan pm2 di atas halaman, lalu coba lagi.",
  },
  /** Copy-ready DNS record while no API token is set (PLAN/06 §6.4 A, dns.manual.tsx). */
  dnsManual: {
    title: (n: number) =>
      n === 1 ? "Record DNS untuk dibuat di Cloudflare" : `${n} record DNS untuk dibuat di Cloudflare`,
    body: "Panel belum punya token API Cloudflare, jadi record ini dibuat di dasbor Cloudflare: DNS → Records → Add record. Domain bisa dibuka setelah record ada, biasanya dalam beberapa menit.",
    type: "Tipe",
    name: "Nama",
    content: "Isi (target)",
    proxy: "Proxy",
    proxyOn: "Aktif (awan oranye)",
    copyName: (host: string) => `Salin nama record ${host}`,
    copyContent: "Salin target tunnel",
    noTunnel: "ID tunnel tidak terbaca dari konfigurasi cloudflared, jadi target record belum bisa ditampilkan.",
    tokenHint:
      "Dengan token API, panel membuat dan menghapus record seperti ini sendiri. Record yang dibuat tanpa token tidak ikut dihapus saat domainnya dihapus.",
    createToken: "Buat token Cloudflare",
    openSettings: "Isi token di Pengaturan",
  },
};
