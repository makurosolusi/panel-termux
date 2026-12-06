import type { Messages } from "@/shared/i18n";
import type { tMetrics } from "./en.metrics";

/** Indonesian strings of the live phone metrics: vitals, charts, top consumers, per-site/service/database usage. */
export const idMetrics: Messages<typeof tMetrics> = {
  notAvailable: "Tidak tersedia di HP ini",
  waiting: "Muncul setelah pemeriksaan berikutnya",
  aboutThis: (what: string) => `Tentang ${what}`,
  chart: {
    hint: "Arahkan atau ketuk grafik untuk melihat nilai.",
    notEnough: "Belum cukup data",
    keys: "(pakai tombol panah kiri dan kanan untuk membaca nilai)",
    at: (value: string, time: string) => `${value} pada ${time}`,
  },
  vitals: {
    title: "HP saat ini",
    description: "Diperbarui tiap beberapa detik selama halaman ini terbuka.",
    cpu: "Aktivitas prosesor",
    cpuHelp:
      "Android tidak mengizinkan aplikasi membaca pemakaian prosesor yang sebenarnya. Angka ini menunjukkan seberapa cepat inti prosesor berjalan dibanding kecepatan puncaknya. Angka tinggi berarti HP sedang sibuk, tapi bukan angka pemakaian yang pasti.",
    cores: (n: number) => `${n} inti`,
    coreBar: (core: number, pct: string) => `Inti ${core}: ${pct} dari kecepatan puncak`,
    coreIdle: (core: number) => `Inti ${core}: mati atau tidak terbaca`,
    load: "Beban sistem",
    loadHint: (cores: string) => `per menit, ${cores}`,
    uptime: "Menyala selama",
    bootAt: (when: string) => `sejak ${when}`,
    power: "Arus baterai",
    charging: (ma: string) => `+${ma} mA masuk`,
    draining: (ma: string) => `${ma} mA keluar`,
    powerHelp:
      "Besar arus yang masuk ke baterai (mengisi) atau keluar darinya (HP memakai baterai). Sebagian HP hanya melaporkannya kira-kira atau tidak sama sekali.",
    health: "Kesehatan baterai",
    healthValue: {
      GOOD: "Baik",
      OVERHEAT: "Terlalu panas",
      DEAD: "Sudah aus",
      OVER_VOLTAGE: "Tegangan terlalu tinggi",
      UNSPECIFIED_FAILURE: "Bermasalah",
      COLD: "Terlalu dingin",
      UNKNOWN: "Tidak diketahui",
    },
    tunnel: "Lalu lintas internet",
    tunnelUnit: "permintaan per menit",
    tunnelErrors: (err: string) => `${err} galat/menit`,
    tunnelLinks: (n: number) => `${n} koneksi ke Cloudflare`,
    tunnelHelp:
      "Kunjungan ke situs Anda yang masuk lewat tunnel Cloudflare. Galat adalah kunjungan yang tidak sampai ke situs. 4 koneksi itu normal; 0 berarti situs tidak bisa dibuka dari internet.",
    tunnelNone: "Tidak terhubung ke Cloudflare",
  },
  top: {
    title: "Paling banyak memakai",
    cpuHelp:
      "Bagian prosesor dalam persen dari satu inti selama pemeriksaan terakhir. Dengan beberapa inti bisa lebih dari 100%.",
    empty: "Belum ada pemakaian yang terukur.",
    cpu: "Prosesor",
    ram: "Memori",
    kind: { site: "Situs", service: "Layanan" },
    row: (name: string, cpu: string, ram: string) => `${name}: prosesor ${cpu}, memori ${ram}`,
  },
  trends: {
    temperature: "Suhu baterai",
    cpu: "Aktivitas prosesor",
    load: "Beban sistem",
    power: "Arus baterai (mA)",
    tunnel: "Permintaan per menit",
    tunnelErrors: "Galat per menit",
    pgSize: "Ukuran database",
    pgConnections: "Koneksi database",
  },
  site: {
    description: "Prosesor, memori, dan waktu respons situs ini.",
    cpu: "Prosesor",
    ram: "Memori",
    response: "Waktu respons",
    responseValue: (p50: string, p95: string) => `biasanya ${p50}, terlambat ${p95}`,
    responseHelp:
      'Berapa lama situs menjawab pemeriksaan rutin panel. "Biasanya" adalah nilai tengah; "terlambat" adalah waktu yang dilewati 1 dari 20 pemeriksaan.',
    slow: "Lambat",
    ms: (n: string) => `${n} ms`,
    samples: (n: number) => `${n} pemeriksaan`,
    noHostnames: "Situs ini belum punya domain, jadi belum ada waktu respons.",
    empty: "Grafik muncul setelah beberapa pemeriksaan.",
  },
  services: { cpu: "Prosesor", ram: "Memori" },
  databases: {
    title: "Server database",
    total: "Ukuran total",
    connections: "Koneksi",
    connectionsOf: (n: string, max: string) => `${n} dari ${max}`,
    connectionsHelp: "Koneksi terbuka dari situs Anda ke database. Bila mencapai batas, situs tidak bisa terhubung.",
    long: "Kueri lama",
    longNone: "Tidak ada",
    longHelp: (sec: string) =>
      `Pekerjaan database yang berjalan lebih dari ${sec}. Bila banyak, situs bisa lambat. Isi kueri tidak pernah ditampilkan.`,
    longRow: (db: string, d: string) => `${db}: berjalan ${d}`,
  },
};
