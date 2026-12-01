# Memindahkan situs dari pm2 ke runit

Versi ini menjalankan tiap situs sebagai layanan runit sendiri (`site-<nama>`). pm2 tidak
dipakai lagi. Selama `$PREFIX/var/service/pm2` ada tanpa file `down`, `panel init` berhenti
sebelum mengubah apa pun dan panel tidak menyalakan situs, sehingga situs tidak berjalan dua kali.

Pindahkan sekali, lewat ssh atau di Termux:

    panel move-sites            # hanya rencana; tidak ada yang berubah
    panel move-sites --apply

`--apply` melakukan ini, berurutan:

1. Mencadangkan apps.json, ecosystem.config.js, file json pm2 dan run script pm2 ke
   `~/panel/move-sites-backup`.
2. Mengubah ecosystem. Hanya name, cwd, script, args, env dan `interpreter: "none"` yang
   dibawa (exp_backoff_restart_delay dibuang). Kunci lain menghentikan pemindahan dan disebut
   namanya; nilai tidak pernah dicetak.
3. Menulis `down` untuk pm2 dan menghentikannya lewat runit (perintah pm2 tidak pernah
   dijalankan, jadi pm2 yang macet tidak masalah). Lanjut hanya bila tidak ada proses pm2,
   socket-nya menolak koneksi dan semua port situs kosong.
4. Menulis apps.json (mode 600), menyalakan layanan dan memeriksa tiap situs berjalan dengan
   satu proses stabil selama 30 detik.

Kegagalan apa pun mengembalikan semuanya sendiri. Setelah pemindahan terputus jalankan
`panel move-sites --rollback`: situs dihentikan, port diperiksa, apps.json dipulihkan dan pm2
menyala lagi.

Setelah sehari tanpa masalah, hapus pm2 selamanya (tiap baris sendiri, di Termux):

    sv exit pm2
    rm -rf $PREFIX/var/service/pm2
    npm uninstall -g pm2
    rm -rf ~/.pm2 ~/sites/ecosystem.config.js
    rm -rf ~/panel/move-sites-backup ~/panel/move-sites-backup.rolled-back

Cadangan itu berisi nilai env Anda, jadi hapus juga. Node.js tidak diperlukan lagi; hapus hanya bila
tidak ada milik Anda yang memakainya: `pkg uninstall nodejs-lts`. Jangan hapus folder pm2 sebelum
`sv exit pm2` selesai, dan jangan selagi pemindahan belum selesai.
