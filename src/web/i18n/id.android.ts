import type { Messages } from "@/shared/i18n";
import type { tAndroid } from "./en.android";

/** Indonesian strings of the "Disable child process restrictions" requirement. */
export const idAndroid: Messages<typeof tAndroid> = {
  banner: {
    title: "Android bisa mematikan server Anda kapan saja",
    body: "Opsi pengembang → Disable child process restrictions belum menyala. Tanpa itu Android menghentikan sshd, pm2, dan runit, lalu situs Anda mati. Situs baru tidak bisa dibuat atau di-deploy sampai opsi ini menyala.",
    guide: "Lihat langkahnya",
    recheck: "Periksa lagi",
    checking: "Memeriksa…",
    passed: "Pemeriksaan lulus: pembatasan proses anak sudah mati.",
    stillOff: "Masih mati. Nyalakan di Opsi pengembang, lalu periksa lagi.",
  },
  guide: {
    title: "Matikan pembatasan proses anak Android",
    description: "Cukup sekali per HP. Lakukan di HP-nya langsung, lalu tekan Periksa lagi.",
    steps: [
      "Buka Pengaturan → Tentang ponsel lalu ketuk Nomor build 7 kali. Di Xiaomi, POCO, atau HyperOS ketuk Versi OS 7 kali.",
      "Masukkan kunci layar bila diminta. Android akan bilang Anda sekarang pengembang.",
      "Buka Opsi pengembang (Pengaturan → Sistem, atau Pengaturan tambahan di Xiaomi).",
      'Cari "Disable child process restrictions" lalu nyalakan.',
      "Kembali ke sini dan tekan Periksa lagi. Banner ini hilang sendiri setelah opsinya menyala.",
    ],
    afterUpdate: "Pembaruan Android bisa mematikannya lagi. Panel akan menyadarinya dan menampilkan banner ini lagi.",
    confirmTitle: "Memakai adb?",
    confirmBody:
      "Di Android 12 dan 13 opsi ini juga bisa diubah lewat adb (device_config), yang tidak terlihat oleh panel. Bila Anda melakukannya, konfirmasi di sini. Konfirmasi gugur setelah Android diperbarui.",
    confirm: "Saya menyalakannya lewat adb",
    confirmed: "Dikonfirmasi untuk build Android ini.",
    close: "Tutup",
  },
  blocked: "Nyalakan Disable child process restrictions dulu (Opsi pengembang Android).",
  errorCodes: {
    child_process_restrictions_required:
      "Android akan mematikan proses situs ini. Nyalakan Opsi pengembang → Disable child process restrictions (halaman Situs menunjukkan langkahnya), tekan Periksa lagi, lalu coba lagi.",
    not_confirmable:
      "Konfirmasi manual hanya berlaku di Android 12 dan 13 saat pemeriksaan gagal. Di Android 14 ke atas opsinya sendiri harus menyala.",
    fingerprint_unknown: "HP tidak melaporkan build Android-nya, jadi tidak bisa dikonfirmasi manual.",
  },
};
