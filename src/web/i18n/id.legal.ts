import type { Messages } from "@/shared/i18n";
import type { tLegal } from "./en.legal";

/** Indonesian strings of the public privacy and terms pages (merged into `id.legal`). */
export const idLegal: Messages<typeof tLegal> = {
  back: "Kembali ke beranda",
  contactLabel: "Kontak",
  noContact: "operator panel ini",
  privacy: {
    title: "Kebijakan Privasi",
    intro:
      "Panel Termux adalah perangkat lunak yang dijalankan pemiliknya di ponsel Android sendiri. Halaman ini menjelaskan apa yang dilakukannya dengan data. Pemilik panel ini satu-satunya pihak yang bertanggung jawab.",
    sections: [
      {
        title: "Tempat data disimpan",
        body: "Semua yang disimpan panel (akun, pengaturan, riwayat, cadangan) tetap ada di ponsel pemilik dan, bila cadangan Google Drive aktif, di Google Drive milik pemilik sendiri. Tidak ada server pusat dan tidak ada analitik.",
      },
      {
        title: "Masuk dengan Google",
        body: "Saat masuk, panel meminta nama, alamat email, dan foto profilmu dari Google, hanya untuk mengenali akunmu di panel ini.",
      },
      {
        title: "Cadangan Google Drive",
        body: "Bila pemilik menghubungkan Google Drive, panel hanya meminta izin drive.file. Dengan izin itu panel hanya bisa melihat dan mengubah file dan folder yang ia buat sendiri, tidak pernah isi Drive lainnya. Cadangan yang diunggah tetap berada di Drive itu.",
      },
      {
        title: "Berbagi data",
        body: "Panel tidak menjual data, tidak menampilkan iklan, dan tidak mengirim data ke pihak ketiga. Data hanya dikirim ke Google (untuk masuk dan menjangkau Drive) dan ke layanan yang diaktifkan pemilik, seperti Cloudflare dan peringatan Telegram.",
      },
      {
        title: "Pilihanmu",
        body: "Pemilik bisa memutus Google Drive di panel kapan saja dan mencabut izinnya di akun Google → Keamanan → Akses pihak ketiga. Untuk menghapus akun atau datamu, hubungi kontak di bawah.",
      },
    ],
  },
  terms: {
    title: "Ketentuan Layanan",
    intro:
      "Ketentuan ini berlaku untuk pemakaianmu atas instalasi Panel Termux ini, yang dijalankan oleh orang yang tertera di bawah.",
    sections: [
      {
        title: "Pemakaian panel",
        body: "Kamu hanya boleh memakai panel dengan akses yang diberikan pemiliknya. Jangan mencoba membobolnya atau memakainya untuk merugikan orang lain.",
      },
      {
        title: "Data dan cadangan",
        body: "Cadangan dibuat atas nama pemilik ke penyimpanan milik pemilik sendiri. Pemilik bertanggung jawab menjaganya tetap aman dan memastikan cadangan itu bisa dipulihkan.",
      },
      {
        title: "Tanpa jaminan",
        body: "Panel adalah perangkat lunak sumber terbuka yang disediakan apa adanya, tanpa jaminan. Pemilik dan pembuatnya tidak bertanggung jawab atas data yang hilang atau layanan yang mati.",
      },
      {
        title: "Perubahan dan penghentian akses",
        body: "Pemilik boleh mengubah ketentuan ini atau menghentikan aksesmu kapan saja. Pertanyaan ditujukan ke kontak di bawah.",
      },
    ],
  },
};
