# Pengaturan Android supaya server tidak mati

Android suka menghentikan aplikasi di belakang layar. Pengaturan di bawah ini menjaga Termux,
panel, dan situs tetap berjalan saat layar mati dan setelah HP dinyalakan ulang.

## 1. Pasang Termux dari sumber yang benar

Pasang Termux (`com.termux`) dari F-Droid atau GitHub (github.com/termux/termux-app/releases).
Versi Play Store berbeda dan tidak cocok. Termux:Boot dan Termux:API harus dari sumber yang
sama dengan Termux, karena tanda tangannya harus cocok. Jangan campur F-Droid dengan GitHub.

## 2. Termux:Boot (menyalakan layanan saat HP hidup)

1. Pasang aplikasi Termux:Boot (`com.termux.boot`).
2. Buka Termux:Boot sekali dari laci aplikasi: sebelum itu Android tidak menjalankan skripnya.
3. `panel init` menulis `~/.termux/boot/panel-termux`: tiap HP menyala ia mencatat satu baris
   di `$PREFIX/var/log/panel-boot.log`, lalu menyalakan runit dan watchdog, berbatas waktu.
   Tanpa baris setelah HP menyala ulang (`panel doctor` memberi tahu): langkah 2 atau bagian 4.

## 3. Termux:API (baterai, wake-lock, membuka tautan)

1. Pasang aplikasi Termux:API (`com.termux.api`).
2. Paket `termux-api` dipasang oleh `panel init` (manual: `pkg install termux-api`).
3. Coba: `termux-battery-status`. Bila mencetak JSON, berarti sudah tersambung.

## 4. Baterai tanpa batasan

Pengaturan → Aplikasi → Termux → Baterai → pilih Tanpa batasan (nama menu beda per merek:
"Unrestricted", "Tidak dioptimalkan", "Tanpa batasan"). Ulangi untuk Termux:Boot dan
Termux:API. Di HP Xiaomi/POCO juga nyalakan Mulai otomatis (Autostart) untuk ketiganya.

## 5. Wake-lock

`termux-wake-lock` menjaga CPU tetap jalan saat layar mati. Saat pertama dipakai, HP bertanya
soal izin baterai: pilih Izinkan. Notifikasi Termux lalu menampilkan "wake lock held".
Melepas: `termux-wake-unlock`.

## 6. Pembatas proses anak (Android 12 ke atas, wajib)

Android 12+ mematikan proses anak Termux (sshd, situs, runit) kecuali opsi ini dimatikan. Selama
masih aktif, panel menampilkan banner, menandainya di Persiapan, `panel doctor`, dan `panel init`,
serta menolak situs baru, adopsi, dan deploy pertama (409). Hal lain tetap berjalan.

1. Pengaturan → Tentang ponsel: ketuk Nomor build 7 kali (Xiaomi/POCO/HyperOS: ketuk Versi OS).
2. Pengaturan → Sistem → Opsi pengembang → nyalakan "Disable child process restrictions".
3. Di panel tekan "Periksa lagi". Banner hilang setelah opsinya menyala.

Di Android 12 dan 13 adb juga bisa, tapi tidak terlihat oleh panel: jalankan ini, lalu super admin
menekan "Saya menyalakannya lewat adb" (gugur setelah update OS). Dari Android 14, hanya langkah 2.

```
adb shell "/system/bin/device_config set_sync_disabled_for_tests persistent"
adb shell "/system/bin/device_config put activity_manager max_phantom_processes 2147483647"
```

## 7. Layanan berjalan tanpa runit

Saat opsinya mati, Android bisa mematikan proses runit sendiri (runsvdir, runsv sebuah layanan)
sementara layanannya tetap berjalan. `panel doctor` lalu menampilkan "Layanan berjalan tanpa runit".

Jangan nyalakan runit secara manual dalam keadaan ini: runsvdir baru menyalakan salinan kedua
tiap layanan, yang langsung gagal dan restart terus. Tiap sesi Termux baru atau login ssh
interaktif juga melakukannya. `panel init` menolak berjalan sampai ini beres. Cara aman:

1. Lakukan bagian 6, dan atur baterai Termux, Termux:Boot, dan Termux:API ke Tanpa batasan dengan
   Autostart menyala (bagian 4).
2. Sampai HP dinyalakan ulang, jangan buka sesi Termux baru atau login ssh interaktif.
3. Nyalakan ulang HP. Skrip Termux:Boot menyalakan lagi semua layanan lewat runit.

Periksa semuanya sekaligus: `panel doctor`.
