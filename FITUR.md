# Daftar fitur versi publik tokoku

Versi publik ini adalah pembangunan ulang aplikasi toko klontong "tokoku"
milik Andrik (khusus warga Perum GKR) agar bisa dibuka lewat tautan publik
dengan database bersama. Versi Muse (artifact slug `toko-klontong`) tetap
menjadi tempat pertama setiap pembaruan dibuat; versi ini mengikutinya
(lihat PORTING.md). Data awal kosong — Andrik mengisi barang dan warga
asli sendiri.

## Struktur kode (sejak 2026-11-07: dua aplikasi terpisah, satu server + satu database)

| Bagian | File |
|---|---|
| Server + API + database Turso (libSQL) / file lokal | `server.js` |
| Satu-satunya dependensi: `@libsql/client` | `package.json` (+ `package-lock.json`) |
| Aplikasi Warga — `/` (warga) | `public/warga.html` + `public/warga.js` |
| Aplikasi Admin — `/admin` (admin) | `public/admin.html` + `public/admin.js` |
| Kode bersama (API, toast, modal, chat) | `public/common.js` |
| Tampilan (mobile-first) | `public/style.css` |
| Pengalihan `/index.html` → `/` | `public/index.html` |
| Logo toko | `public/logo.png` |
| Gambar QRIS | `public/qris.jpg` |
| Database file lokal — HANYA fallback dev/uji lokal | `data/tokoku.db` |

Rute server: `/` menyajikan aplikasi Warga, `/admin` menyajikan aplikasi
Admin. Tidak ada tombol ganti mode — warga hanya bisa membuka aplikasi
Warga, admin membuka aplikasi Admin lewat `/admin`. Data tetap satu:
pesanan, saldo, dan chat warga masuk ke aplikasi Admin.

## Migrasi database ke Turso 2026-11-08 (data tidak hilang lagi saat deploy)

- **Latar:** database live sebelumnya di file SQLite di Render (filesystem
  ephemeral) — hilang tiap deploy/restart. Pada 2026-11-07 malam barang
  dan warga yang sudah dimasukkan hilang setelah deploy. Andrik memilih
  pindah ke database gratis (bukan paket berbayar).
- **Sekarang:** data live tinggal di **Turso (libSQL, gratis)** — database
  "tokoku", Singapore, akun orlando12134. Deploy/restart Render **tidak
  lagi menghapus data**.
- **Cara kerja:** `server.js` memakai satu driver `@libsql/client` untuk
  keduanya. Bila env `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` tersedia
  (sudah tersimpan di Render) → client Turso jarak jauh; bila tidak →
  fallback ke file lokal `data/tokoku.db` (atau env `DB_PATH`) untuk
  pengembangan/uji lokal. Semua query ditulis async/await; transaksi
  (buat/batalkan pesanan, setujui top-up) memakai
  `client.transaction('write')` supaya tetap atomik.
- **Skema & API tidak berubah:** tabel dan kolom sama persis (products,
  warga + kolom `photo`, topups, orders, messages, settings); format
  respons, kode status, dan pesan error API identik. Satu-satunya
  perubahan perilaku yang disengaja: `GET /api/chat/threads` kini memakai
  3 query gabungan (bukan N+1 per warga) supaya polling tetap cepat
  lewat Turso jarak jauh; bentuk responsnya sama persis.
- **Yang belum bisa diuji lokal:** round-trip jaringan ke Turso
  (token tidak tersedia di lingkungan uji) — diverifikasi setelah deploy
  live dengan uji ketahanan data (isi barang → deploy ulang → barang
  tetap ada).

## Perbaikan 2026-11-08 (3 perbaikan: status toko live, foto profil, modal konfirmasi)

- **Status toko buka/tutup live tanpa refresh:** `pollLive()` di
  `warga.js` dan `admin.js` kini mem-poll `/api/settings` di SEMUA tab
  (sebelumnya Warga hanya di tab Belanja, Admin hanya tersirat di kunci
  Beranda — dan kunci itu memakai `settings` basi dari `render()`, jadi
  perubahan dari admin lain tidak terdeteksi). Bila `storeOpen` berubah:
  teks header "Toko Buka/Tutup" diperbarui langsung, etalase Warga
  disembunyikan/ditampilkan dan bilah keranjang diperbarui tanpa refresh
  (tab Keranjang ikut dibangun ulang; tab lain cukup headernya). Di
  Admin, saklar di Beranda ikut berubah setelah polling. Posisi scroll
  dijaga (`preserveScroll()`); formulir yang sedang diisi tidak dibangun
  ulang (`viewHasFormFocus()`).
- **Foto profil warga:** warga bisa pasang foto saat daftar (pratinjau)
  dan di menu Akun (ganti/hapus foto). Foto disimpan sebagai snapshot
  data URL, sama seperti foto barang/chat. Kolom baru `photo` di tabel
  `warga` (`server.js`): ada di `CREATE TABLE` untuk DB baru, dan
  ditambah ke DB lama lewat migrasi aman `ALTER TABLE ... ADD COLUMN
  photo TEXT NULL` bila belum ada — warga lama tetap terbaca
  (`photo = null`). Endpoint baru `PUT /api/warga/:id/profile`
  (foto/nama/blok/nomor rumah; `photo: null` menghapus foto).
  `GET /api/admin/warga`, `GET /api/admin/warga/:id/history`, dan
  `GET /api/chat/threads` mengembalikan foto. Foto tampil di Admin:
  daftar warga (termasuk yang menunggu verifikasi), riwayat warga, dan
  daftar chat. Bila warga belum pasang foto, tampil lingkaran berisi
  inisial nama (`avatarHtml()` di `common.js`, gaya `.avatar` di
  `style.css`).
- **Konfirmasi batalkan pesanan tanpa dialog bawaan browser:** tidak ada
  lagi `window.confirm` di kode (satu-satunya pemakaian, di
  `cancelOrder()` `warga.js`, sudah diganti — dicek lewat `grep`).
  Penggantinya `openConfirmModal()` di `common.js`: modal umum yang
  sudah ada, overlay hijau lembut terang (`.modal-confirm`, bukan layar
  gelap), kartu putih, tombol "Ya, batalkan pesanan" (merah) dan "Tidak
  jadi"; tombol Tutup bawaan disembunyikan selama modal konfirmasi
  tampil. Perilaku batal tidak berubah: stok dan saldo (bila bayar pakai
  saldo) dikembalikan.

## Perbaikan 2026-11-07 (malam — 5 perbaikan dari versi Muse)

- **Layar loading awal:** `#splash` statis di `warga.html`/`admin.html`
  tampil sebelum JS jalan — background hijau #166534, logo tokoku, tulisan
  "Memuat…", tiga titik berputar (animasi CSS murni, `.splash-orbit` di
  `style.css`). Disembunyikan JS (`hideSplash()` di `common.js`) setelah
  render pertama selesai; ada pengaman 15 detik di HTML bila JS gagal.
  Bukan layar hitam.
- **Live update tanpa refresh:** polling tiap 10 detik (`startLivePoll()` /
  `pollLive()` di `warga.js` dan `admin.js`) untuk data tab yang sedang
  dibuka — Admin: pesanan baru, top-up menunggu, verifikasi menunggu, chat;
  Warga: status pesanan, status top-up, saldo, chat, status verifikasi.
  Tampilan hanya dibangun ulang bila data benar-benar berubah (banding
  `JSON.stringify` dengan snapshot terakhir); posisi scroll dijaga
  (`preserveScroll()`); chat hanya mengganti kotak pesan bila ada pesan
  baru sehingga teks yang sedang diketik tidak hilang; formulir yang
  sedang diisi tidak dibangun ulang (`viewHasFormFocus()`). Tanpa
  WebSocket (server tidak mendukungnya).
- **Peringatan saldo (Warga):** menu Saldo menampilkan PERSIS (di bawah
  angka saldo, di atas formulir top-up, kotak `.warn-box`):
  "Saldo tokoku tidak dapat di uangkan kembali. Saldo hanya bisa di pakai
  untuk belanja di tokoku, jadi isi secukupnya sesuai kebutuhan belanja Kamu".
- **Gambar di pesanan:** server menyimpan snapshot gambar barang di data
  pesanan saat pesanan dibuat (`image` di tiap item `orders.items`,
  `server.js`) — gambar tetap tampil di Pesanan Saya (Warga) dan Pesanan
  (Admin) walau barangnya nanti diubah/dihapus admin. Pesanan lama tanpa
  snapshot tampil tanpa gambar. Tidak perlu ubah skema DB (items sudah
  JSON string), jadi tidak ada migrasi.
- **Klik gambar produk (Belanja Warga):** gambar (dan nama) produk bisa
  diklik — membuka detail produk (foto besar, nama, harga normal + harga
  spesial saldo, stok, kategori) dengan pilihan jumlah, lalu tombol
  "Tambah ke keranjang" dengan jumlah itu (`openProductDetail()` di
  `warga.js`, memakai modal umum). Tombol +/- cepat di kartu produk tetap
  berfungsi seperti biasa.
- **Catatan:** produk tidak punya kolom deskripsi di skema publik, jadi
  detail produk menampilkan kategori bila ada (bukan deskripsi).

## Perbaikan 2026-11-07 (bug situs tidak bisa dipakai + pemisahan)

- **Bug modal (penyebab situs tidak bisa dipakai):** `.modal-overlay`
  memakai `display:flex` yang mengalahkan atribut `hidden`, sehingga modal
  kosong menutupi layar saat load dan tombol Tutup tidak berfungsi.
  Diperbaiki dengan aturan `[hidden] { display: none !important; }` di
  `style.css` (juga memperbaiki `cartBar`, `toast`, dan catatan tunai yang
  memakai `hidden` + class ber-display sendiri). Modal kini hanya muncul
  saat dibuka (alasan penolakan / riwayat), bisa ditutup lewat tombol Tutup
  maupun klik di luar kotak.
- **Status pesanan:** server menyimpan status lowercase (`baru`,
  `diproses`, ...), tetapi frontend membandingkan dengan huruf kapital
  (`Baru`), sehingga tombol Batalkan pesanan dan Ubah status tidak pernah
  muncul/berfungsi. Diperbaiki dengan pemetaan status di `common.js`
  (`orderStatusLabel` / `orderStatusRaw`).
- **Daftar barang pesanan:** API mengembalikan `items` sebagai JSON string
  (kolom TEXT SQLite); frontend memanggil `.map` langsung sehingga halaman
  Pesanan bisa gagal render. Diperbaiki dengan `parseItems` di `common.js`.
- **Pratinjau chat admin:** `lastMessage` dari API berupa objek, tetapi
  dirender sebagai string sehingga tampil `[object Object]`. Diperbaiki —
  kini menampilkan teks pesan atau "📷 Gambar".
- **Status warga basi:** data warga di `localStorage` tidak diperbarui
  setelah admin menyetujui/menolak, sehingga warga harus log in ulang.
  Aplikasi Warga kini menyegarkan data warga dari server tiap render.
- **Poll chat:** pembaruan chat tiap 10 detik membangun ulang seluruh
  tampilan sehingga teks yang sedang diketik bisa hilang. Kini hanya
  membangun ulang bila ada pesan baru.

## Fitur

### Header dan tampilan
- [x] Logo keranjang hijau TOKOKU di header (Admin dan Warga).
- [x] Tulisan "Warga Perum GKR saja" di bawah logo: besar, tebal, warna emas.
- [x] Tampilan HP: bilah keranjang dan barang terakhir tidak tertutup menu bawah/gesture bar (padding memperhitungkan safe-area); teks header tidak terpotong.

### Warga — akun
- [x] Daftar: nama, nomor HP, blok (contoh "mawar"), nomor rumah (contoh "AA01").
- [x] Foto profil: pasang foto saat daftar dan di menu Akun (ganti/hapus); foto tampil di Admin (daftar warga, verifikasi, kartu verifikasi top-up, riwayat, chat); bila belum ada foto tampil inisial nama. Foto diperkecil otomatis sebelum dikirim (sisi terpanjang 800px, JPEG) supaya foto kamera HP tidak melebihi batas body server (~5MB) — sebelumnya foto besar gagal tersimpan.
- [x] Foto barang dan gambar chat juga diperkecil otomatis sebelum dikirim (maks 1000px).
- [x] Verifikasi admin sebelum bisa belanja; penolakan menampilkan alasan admin.
- [x] 1 nomor HP = 1 akun (nomor yang sudah terdaftar menampilkan "Masuk sebagai ...", tidak membuat akun kedua).
- [x] Log in pakai nomor HP; log out di tab Akun.

### Admin — barang
- [x] +Barang: nama, harga, stok, kategori, upload foto (pratinjau), kolom "Harga spesial bayar pakai saldo".
- [x] Ubah harga/stok/kategori dan sembunyikan barang; foto tampil di daftar admin, katalog warga, dan keranjang.

### Saldo dan top-up
- [x] Top-up via QRIS (gambar atas nama Toko Khayla, NMID ID1022215364889, A01), transfer, atau tunai; admin menyetujui.
- [x] Bukti pembayaran top-up (opsional, untuk QRIS/transfer; tidak perlu untuk tunai): warga melampirkan foto bukti saat mengajukan (pratinjau, bisa dihapus, diperkecil otomatis maks 1200px); admin melihat thumbnail bukti di kartu verifikasi top-up (ketuk untuk ukuran penuh) dan tautan "Lihat bukti" di riwayat; pengajuan tanpa bukti diberi catatan "Tanpa bukti pembayaran".
- [x] Perbaikan transaksi Turso 2026-11-08: parameter query di dalam transaksi harus dikirim sebagai objek `{sql, args}` — cara lama `tx.execute(sql, args)` diam-diam membuang argumen di database jarak jauh sehingga persetujuan top-up, pembuatan pesanan, dan pembatalan pesanan tidak pernah tersimpan walau server menjawab 200. Sudah diuji live (top-up Tri wahyu Rp50.000 selesai, saldo bertambah).
- [x] Halaman saldo menampilkan peringatan persis: "Saldo tokoku tidak dapat di uangkan kembali. Saldo hanya bisa di pakai untuk belanja di tokoku, jadi isi secukupnya sesuai kebutuhan belanja Kamu" (kotak peringatan di bawah angka saldo, di atas formulir top-up).
- [x] Tidak bisa mengajukan top-up baru sebelum pengajuan lama disetujui (form diganti pemberitahuan; server juga menolak).
- [x] Penolakan top-up memakai kotak alasan; alasan tampil ke warga.

### Pesanan
- [x] Diantar ke rumah (ongkir Rp2.000, bisa diubah admin; gratis kalau ambil di toko) atau ambil di toko.
- [x] Foto barang tampil di tiap baris barang pada kartu pesanan (Warga "Pesanan saya" dan Pesanan Admin), dari snapshot saat pesanan dibuat — tetap tampil walau barang diubah/dihapus admin; pesanan lama tanpa snapshot tampil tanpa gambar.
- [x] Wajib pilih jam: 09.00-10.00, 11.00-12.00, 16.00-17.00, 19.00-20.00; jam tampil di kartu pesanan.
- [x] Bayar pakai saldo (memakai harga spesial bila ada) atau tunai (catatan "Mohon bayar dengan uang pas" di menu bayar dan kartu pesanan). Harga spesial tampil di tiap baris barang di keranjang bila bayar pakai saldo (harga normal dicoret + catatan "Harga spesial saldo"), dan baris barang ikut berubah saat cara bayar diganti; ringkasan sudah memakai harga spesial sejak awal.
- [x] Catatan untuk toko, contoh "cth. Tolong di taruh di kranjang paket".
- [x] Saklar on/off "Gratis ongkir bila bayar pakai saldo" di pengaturan admin (bawaan mati); keranjang menampilkan "GRATIS (bayar pakai saldo)" bila aktif.
- [x] Warga bisa membatalkan pesanan Baru (stok dan saldo dikembalikan); tidak bisa membatalkan bila sudah Diproses (server juga menolak). Konfirmasi batal memakai modal buatan sendiri ("Ya, batalkan pesanan" / "Tidak jadi"), bukan dialog bawaan browser — tidak ada lagi `window.confirm` di kode.
- [x] Admin memproses Baru → Diproses → Selesai (pesanan antar ke rumah lewat Sedang diantar sebelum Selesai, lihat bagian 2026-12-21); cari pesanan berdasarkan tanggal dan jam; cetak struk per pesanan.
- [x] Admin melihat riwayat transaksi tiap warga terverifikasi (pesanan, top-up, total belanja).

### Chat
- [x] Chat Admin–Warga: kirim teks dan gambar (lampirkan, pratinjau, tampil di gelembung).
- [x] Lencana jumlah pesan belum dibaca di kedua sisi; tertandai terbaca saat percakapan dibuka.
- [x] Pesan baru muncul tanpa refresh (polling 10 detik); teks yang sedang diketik tidak hilang saat polling.

### Toko buka/tutup
- [x] Saklar di Beranda Admin (bawaan buka); saat tutup, warga tidak bisa melihat etalase dan tidak bisa memesan (server menolak pesanan baru).
- [x] Status buka/tutup berubah live tanpa refresh di Warga dan Admin (polling `/api/settings` di semua tab; header, etalase, dan saklar Beranda ikut berubah).

### Loading awal & live update
- [x] Layar loading hijau (#166534) + logo + "Memuat…" + titik berputar tampil sebelum JS jalan di Warga dan Admin, hilang setelah render pertama (bukan layar hitam).
- [x] Live update tanpa refresh (polling 10 detik, hanya bila data berubah, scroll dijaga): pesanan/top-up/verifikasi/chat di Admin; status pesanan, status top-up, saldo, dan chat di Warga; status buka/tutup toko di kedua aplikasi.
- [x] Modal konfirmasi buatan sendiri (`openConfirmModal()` di `common.js`, overlay hijau lembut) menggantikan semua `confirm()` bawaan browser.
- [x] Klik gambar/nama produk di katalog Belanja membuka detail produk (foto besar, harga normal + harga spesial saldo, stok, kategori) dengan pilihan jumlah dan tombol "Tambah ke keranjang"; tombol +/- cepat di kartu tetap berfungsi.
- [x] Menu kategori di Belanja warga: baris chip di atas grid produk — "Semua" plus satu chip per kategori dari barang yang tampil, masing-masing dengan jumlah barangnya; kategori diambil otomatis dari data (kategori baru muncul sendiri, kategori yang barangnya sudah tidak ada hilang sendiri), barang tanpa kategori masuk "Lainnya", kategori barang tersembunyi tidak muncul. Ketuk chip untuk memfilter; pilihan kategori dan isi keranjang tetap saat ganti kategori maupun buka/tutup detail produk; chip bisa digeser horizontal di layar HP.
- [x] Pintasan layar utama (PWA) berlogo tokoku: manifest (`manifest.webmanifest`, nama "tokoku", display standalone, warna tema hijau #166534), ikon persegi latar putih dari logo (192, 512, maskable 512, apple-touch-icon 180), favicon logo, dan service worker minimal TANPA cache (install langsung aktif, hapus cache lama, fetch tidak dicegat) supaya update aplikasi tidak pernah basi. Pasang dari menu browser HP (Chrome: "Tambahkan ke Layar utama").

## Batasan yang diketahui
- Aplikasi Admin dibuka lewat URL `/admin` tanpa kata sandi — siapa pun
  yang tahu tautannya bisa membuka panel admin (sama seperti saklar mode
  tanpa kata sandi di versi gabungan sebelumnya). Untuk pemakaian serius
  jangka panjang, tambahkan PIN/kata sandi admin (lihat PORTING.md,
  "Yang belum ada").
- Server ini satu proses; data live di Turso (libSQL, gratis) sehingga
  bertahan tiap deploy/restart — cocok untuk skala komplek (10–20 warga).
  File `data/tokoku.db` hanya fallback lokal.


## Performa menu (2026-11-14)
- [x] Klik menu cepat: fetch paralel + endpoint lite + cache gambar (produk 2,1 MB → lite <1 KB; pesanan 3,8 MB → lite <1 KB; gambar hanya diunduh sekali per sesi)
- [x] Polling 10 detik tetap live, tidak menumpuk (pollBusy) dan tidak mengunduh ulang gambar
- [x] Foto produk/warga/pesanan/chat tetap tampil; foto baru langsung terlihat lewat polling tanpa refresh

## Keamanan Admin (2026-11-14)
- [x] Login admin: password (hash scrypt + salt, tidak pernah plaintext) + kode authenticator 6 digit (TOTP) bila aktif
- [x] Authenticator: setup secret base32 + entri manual di aplikasi authenticator (tanpa QR pihak ketiga), verifikasi kode untuk mengaktifkan, nonaktifkan wajib password + kode
- [x] Sesi 30 hari (token acak, hanya hash-nya disimpan), muat ulang tetap masuk, tombol Keluar, ubah password (mencabut sesi perangkat lain)
- [x] Kunci 15 menit setelah 5x login gagal; semua endpoint admin 401 tanpa sesi; warga tetap tanpa login
- [x] Password awal publik di-seed dari env Render `ADMIN_PASSWORD_HASH` (lihat PORTING.md); hapus env setelah dipakai

## Perbaikan celah chat (2026-11-14)
- [x] Kirim chat sebagai 'admin' wajib sesi login admin (401 tanpa sesi); warga tetap bisa chat tanpa sesi
- [x] Tandai-dibaca sebagai 'admin' wajib sesi login admin

## Foto cache HP — skala 200 warga / 1000 barang (2026-11-14)
- [x] Foto disajikan sebagai file terpisah /api/img/:hash dengan header cache immutable (diunduh sekali, dipakai ulang dari cache HP)
- [x] Foto katalog lazy-load (baru diunduh saat di-scroll)
- [x] Snapshot pesanan menyimpan hash foto saja (riwayat tidak menduplikasi bytes foto)
- [x] Backfill gambar lama ke tabel images saat start (sekali saja)

## Kasir + Keuntungan (2026-12-20)
- [x] Menu Kasir di Admin untuk penjualan langsung di toko: cari + ketuk barang dari katalog yang sama, keranjang dengan jumlah/subtotal/total, stok berkurang otomatis (katalog warga ikut akurat)
- [x] Bayar Tunai (input uang dibayar + tombol uang pas/pecahan, kembalian terhitung), QRIS (gambar QRIS toko tampil, tombol "Tandai lunas"), atau Saldo warga (pilih warga terverifikasi, saldo tampil, harga berubah ke harga spesial saldo)
- [x] Harga penjualan selalu dihitung server dari database (klien hanya mengirim barang + jumlah); jual melebihi stok ditolak; saldo warga terpotong atomik bersama stok
- [x] Cetak struk penjualan kasir (pola struk pesanan, fetch + token); riwayat penjualan kasir per tanggal dengan total + rincian per cara bayar; batalkan penjualan dengan modal konfirmasi (stok + saldo kembali, pembatalan kedua ditolak)
- [x] Kolom Harga modal di form +Barang/ubah barang (boleh kosong); daftar barang Admin menampilkan harga modal / penanda "belum diisi"
- [x] Menu Keuntungan (label nav "Untung" supaya 8 tab muat di HP): keuntungan per hari dipisah Kasir vs Pesanan online + total, daftar 7/30 hari terakhir (ketuk tanggal untuk rincian), keuntungan per barang periode hari ini/7/30 hari (terjual, omzet, keuntungan, urut terbesar)
- [x] Keuntungan = (harga dikenakan − harga modal snapshot) × jumlah; ongkir tidak dihitung; penjualan/pesanan yang dibatalkan tidak dihitung
- [x] Barang/baris yang harga modalnya belum diisi dilaporkan jelas sebagai "belum terhitung" (omzet + daftar barangnya + peringatan daftar barang yang modalnya kosong), bukan nol diam-diam
- [x] Harga modal tidak pernah dikirim ke warga: katalog warga dan respons pesanan warga bersih dari harga modal; hanya endpoint Admin yang menyertakannya
- [x] Hari laporan memakai hari kalender WIB; navigasi bawah Admin 8 tab tetap muat di HP ±390px

## Keuntungan per bulan (2026-12-31)
- [x] Menu Untung Admin kini menampilkan kartu "Keuntungan bulan ini" paling atas: total keuntungan satu bulan kalender berjalan (mis. Desember 2026) + rincian Kasir vs Pesanan online + omzet bulan ini
- [x] Di bawahnya daftar "Keuntungan per bulan" 6 bulan terakhir (nama bulan + tahun, keuntungan kasir/online/total; bulan berjalan ditandai)
- [x] Cara hitung sama persis dengan keuntungan harian: (harga dikenakan − harga modal snapshot) × jumlah, ongkir tidak dihitung, penjualan/pesanan batal tidak dihitung, bulan mengikuti kalender WIB
- [x] Baris tanpa harga modal bulan ini dilaporkan jelas sebagai "belum terhitung" (jumlah baris + nilai + daftar barangnya), bulan lain bertanda * — bukan nol diam-diam

## Login sidik jari Admin (2026-12-20)
- [x] Masuk Admin cukup sidik jari (passkey WebAuthn), tanpa isi password + kode authenticator lagi
- [x] Daftar sekali dari kartu Keamanan Admin (hanya bisa saat sudah login password + authenticator); sesudah terdaftar, layar login menampilkan tombol "Masuk dengan sidik jari"
- [x] Password + authenticator tetap jadi cadangan (ganti HP, sidik jari gagal, browser tidak mendukung); form password tetap ada di layar login
- [x] Hapus sidik jari dari kartu Keamanan (modal konfirmasi); bisa didaftarkan lagi kapan pun
- [x] Sesi hasil login sidik jari sama seperti login password (30 hari); kegagalan sidik jari masuk kunci 15 menit yang sama (5x gagal)
- [x] Sidik jari tidak pernah meninggalkan HP (server hanya menyimpan public key); passkey terikat domain tokoku-a642.onrender.com — ganti domain harus daftar ulang
- [x] Browser tanpa WebAuthn: kartu Keamanan menampilkan catatan "Browser ini tidak mendukung sidik jari"

## Login sidik jari Warga (2026-12-20)
- [x] Masuk aplikasi warga cukup sidik jari (passkey WebAuthn), tanpa isi nomor HP lagi
- [x] Daftar sekali dari menu Akun setelah masuk pakai nomor HP (hanya warga terverifikasi); sesudah terdaftar, layar login menampilkan tombol "Masuk dengan sidik jari"
- [x] Login nomor HP tetap jadi cadangan (ganti HP, sidik jari gagal, browser tidak mendukung); form nomor HP tetap ada di layar login
- [x] Belum terdaftar di HP ini / dibatalkan: pesan jelas "Sidik jari belum terdaftar di HP ini. Masuk pakai nomor HP dulu, lalu daftarkan di menu Akun."
- [x] Hapus sidik jari dari menu Akun (modal konfirmasi); bisa didaftarkan lagi kapan pun
- [x] Kegagalan sidik jari masuk kunci 15 menit (5x gagal, per IP; terpisah dari kunci login Admin)
- [x] Sidik jari tidak pernah meninggalkan HP (server hanya menyimpan public key); passkey terikat domain tokoku-a642.onrender.com dan per HP — ganti domain/HP harus daftar ulang
- [x] Browser tanpa WebAuthn: menu Akun menampilkan catatan "Browser ini tidak mendukung sidik jari"

## Aplikasi Kasir terpisah (2026-12-20)
- [x] Kasir jadi aplikasi sendiri di alamat /kasir (shortcut layar utama sendiri, nama "Kasir tokoku", warna tema cokelat #b45309 supaya mudah dibedakan dari Warga/Admin yang hijau), server + database tetap sama sehingga katalog, stok, penjualan, dan keuntungan selalu terintegrasi
- [x] Login kasir terpisah untuk pegawai: PIN kasir (4-12 karakter) diatur Admin dari kartu Keamanan (atur/ganti/nonaktifkan); awalnya belum ada PIN, layar login kasir menampilkan "PIN kasir belum diatur. Minta Admin mengaturnya di menu Keamanan."
- [x] Login sidik jari kasir juga bisa: PIN dipakai masuk pertama kali + mendaftarkan sidik jari perangkat kasir, sesudah itu cukup sidik jari; PIN tetap cadangan; hapus sidik jari dari aplikasi kasir (modal konfirmasi)
- [x] Sesi kasir hanya bisa menu kasir (jual tunai/QRIS/saldo warga, riwayat, batal, struk) — tidak bisa lihat keuntungan, saldo/top-up, pesanan online, pengaturan, ubah barang, atau chat; harga modal tidak pernah tampil di aplikasi kasir
- [x] Menonaktifkan login kasir dari Admin mencabut semua sesi kasir + menghapus sidik jari kasir; pegawai langsung tidak bisa masuk sampai PIN diatur lagi
- [x] Kegagalan login PIN/sidik jari kasir masuk kunci 15 menit (5x gagal, per IP; terpisah dari kunci login Admin/warga); sesi kasir berlaku 30 hari
- [x] Tab Kasir di Admin tetap ada untuk pemilik, tidak berubah

## Scan barcode kasir (2026-12-20)
- [x] Tiap barang bisa punya barcode kemasan (opsional): diisi sekali di form +Barang/ubah barang Admin, ketik manual atau tekan tombol "Scan" di samping field Barcode untuk memindai kemasannya dengan kamera; daftar barang Admin menampilkan barcode bila sudah diisi
- [x] Barcode harus unik antar barang — barcode yang sudah dipakai barang lain ditolak dengan pesan menyebut nama barang pemiliknya; barcode kosong boleh banyak
- [x] Tombol "Scan barang" di aplikasi Kasir (/kasir) dan tab Kasir Admin: kamera terbuka dengan bingkai panduan, barang yang terbaca langsung masuk keranjang (+1, stok dihormati, getar + nama barang tampil), kamera tetap terbuka untuk barang berikutnya dengan jeda anti-dobel ~1,2 detik untuk barcode yang sama; barang tersembunyi tetap bisa di-scan/dijual di kasir
- [x] Barcode tidak dikenal menampilkan pesan "Barcode tidak dikenal: <kode>" dan kamera tetap terbuka; stok habis menampilkan pesan dan tidak menambah keranjang; tombol Tutup mematikan kamera sepenuhnya
- [x] Memakai BarcodeDetector bawaan Chrome Android (EAN-13/EAN-8/UPC/Code 128/Code 39/QR), tanpa library tambahan; syaratnya Chrome di HP + izin kamera diizinkan untuk situs tokoku
- [x] Browser tanpa BarcodeDetector / izin kamera ditolak / bukan HTTPS: pesan jelas Bahasa Indonesia dan kasir tetap bisa dipakai manual (cari + ketuk barang) seperti sebelumnya
- [x] Barcode tidak dikirim ke katalog warga; hanya Admin dan kasir yang menerimanya (harga modal tetap tidak pernah ke kasir/warga)
- [x] Cari manual di layar scan (2026-12-31): kotak "Cari barang tanpa barcode…" di layar scan menyaring barang berdasarkan nama/kategori (termasuk tersembunyi), ketuk hasil untuk menambah +1 ke keranjang (stok dihormati, stok habis tidak bisa ditambah) dan langsung tampil di daftar scan tanpa menutup kamera; sesudah menambah, scan bisa lanjut lagi
- [x] Daftar scan langsung (2026-12-31): di layar scan, di bawah kamera, tampil isi keranjang beserta jumlah tiap barang (×N), harga satuan sesuai cara bayar aktif, subtotal, total pcs + total harga; barang terakhir di-scan paling atas dan tersorot, scan barang sama menaikkan jumlah baris yang sama, daftar bisa di-scroll dan jumlah bisa diubah −/+ tanpa menutup kamera; tombol Selesai menutup kamera lalu membuka tab Keranjang, tombol Tutup kembali ke tab Barang

## Ambil foto kamera di form barang Admin (2026-12-20)
- [x] Form +Barang dan ubah barang Admin punya dua tombol foto: "Ambil foto" membuka kamera HP langsung untuk memotret barang, "Pilih dari galeri" membuka file picker seperti sebelumnya
- [x] Keduanya masuk jalur yang sama: foto diperkecil otomatis, pratinjau langsung tampil, dan tersimpan saat menekan Simpan (termasuk mengganti foto barang yang sudah ada)

## Draft form barang tahan reload kamera (2026-12-20)
- [x] Isian form +Barang/ubah barang (nama, harga, harga spesial, harga modal, stok, kategori, barcode, mode ubah, dan foto hasil perkecilan) tersimpan otomatis sebagai draft di HP setiap berubah dan sebelum membuka kamera/galeri
- [x] Bila Android memuat ulang halaman Admin setelah ambil foto kamera, Admin kembali ke tab Barang dan draft + pratinjau foto dipulihkan, sehingga Simpan tetap bisa dilakukan
- [x] Draft terhapus setelah Simpan berhasil atau Batal ubah; klik Ubah barang lain mengganti draft; polling tidak menimpa form yang sedang berdraft
- [x] Foto yang gagal diproses menampilkan pesan "Foto gagal diproses, coba ambil foto lagi." dan foto mentah besar tidak pernah dikirim apa adanya

## Pencarian barang di menu Barang Admin (2026-12-20)
- [x] Kotak "Cari barang…" di atas daftar barang Admin (di bawah form +Barang/ubah barang) menyaring daftar langsung saat mengetik berdasarkan nama, kategori, atau barcode (sebagian kata, tidak peka huruf besar/kecil)
- [x] Jumlah hasil tampil (mis. "3 barang"); bila tidak ada yang cocok tampil "Tidak ada barang yang cocok."; tombol × mengosongkan pencarian dan menampilkan semua barang lagi
- [x] Barang tersembunyi tetap ikut tersaring dan tampil dengan penanda "Disembunyikan"; klik Ubah dari hasil saringan bekerja seperti biasa dan pencarian tetap setelah simpan
- [x] Mengetik tidak kehilangan fokus/kursor, dan kata pencarian dipulihkan setelah render ulang/polling; form +Barang/ubah dan draft tidak terpengaruh

## Pencarian barang di aplikasi warga (2026-12-20)
- [x] Kotak "Cari barang…" di menu Belanja warga (di atas chip kategori) menyaring etalase langsung saat mengetik berdasarkan nama atau kategori (sebagian kata, beberapa kata, tidak peka huruf besar/kecil)
- [x] Pencarian bekerja bersama chip kategori terpilih (hasil harus cocok pencarian DAN kategori); jumlah hasil tampil (mis. "3 barang"); bila tidak ada yang cocok tampil "Tidak ada barang yang cocok."; tombol × mengosongkan pencarian
- [x] Barang tersembunyi tidak pernah muncul di pencarian; klik barang hasil saringan tetap membuka detail + pemilih jumlah, dan tambah ke keranjang dari hasil saringan bekerja seperti biasa
- [x] Mengetik tidak kehilangan fokus/kursor, kata pencarian dipulihkan setelah render ulang/polling, dan keranjang tidak terpengaruh

## Tab kasir: Barang / Keranjang / Riwayat / Sidik jari (2026-12-20)
- [x] Kasir tidak lagi satu frame scroll panjang: di tab Kasir Admin dan aplikasi Kasir (/kasir) ada tab di atas area kasir — Barang (cari + Scan barang + grid pilih barang), Keranjang (isi keranjang + cara bayar Tunai/QRIS/Saldo warga + kembalian/pilih warga + tombol proses), Riwayat (riwayat penjualan per tanggal + batal + cetak struk); aplikasi /kasir punya tab keempat Sidik jari (status/daftar/hapus sidik jari kasir)
- [x] Tab Keranjang menampilkan penanda angka jumlah item keranjang, terlihat dari tab Barang; menambah barang dari grid/scan memperbarui penanda tanpa pindah tab
- [x] Semua isian dipertahankan saat pindah tab dan saat polling: isi keranjang, cara bayar, uang dibayar, warga terpilih, kata pencarian, tanggal riwayat
- [x] Setelah penjualan berhasil, kartu sukses + Cetak struk + Penjualan baru tampil di tab Keranjang; Penjualan baru kembali ke tab Barang
- [x] Fungsi persis sama seperti sebelumnya (harga spesial saldo, kembalian, QRIS, batal penjualan, scan barcode, cetak struk, login PIN/sidik jari kasir) — hanya penataan tampilan, tanpa perubahan server; 4 tab muat di HP ±390px tanpa overflow

## Stok menipis bisa diklik di Beranda Admin (2026-12-21)
- [x] Kartu "Stok menipis (≤ 1)" (sisa 0 sampai 1 saja) di Beranda Admin bisa diklik (ada petunjuk "Lihat barangnya ›") dan membuka daftar barang yang stoknya menipis
- [x] Daftar menampilkan foto kecil, nama barang, dan sisa stok yang jelas (mis. "Sisa 2"), urut dari stok paling sedikit; barang tersembunyi yang menipis tetap tampil dengan penanda "Disembunyikan"
- [x] Bila tidak ada yang menipis tampil pesan "Tidak ada barang yang stoknya menipis."; tombol "← Kembali ke Beranda" untuk menutup daftar
- [x] Ketuk satu barang di daftar langsung pindah ke tab Barang dengan form ubah barang itu terisi, supaya stok bisa ditambah lalu Simpan
- [x] Jumlah dan daftar stok menipis terbarui sendiri lewat polling tanpa refresh

## Status Sedang diantar untuk pesanan antar ke rumah (2026-12-21)
- [x] Pesanan antar ke rumah punya status tambahan "Sedang diantar": alurnya Baru → Diproses → Sedang diantar → Selesai, dengan tombol Admin mengikuti tahap berikutnya
- [x] Pesanan ambil di toko tetap Baru → Diproses → Selesai, tanpa tombol Sedang diantar (server juga menolak status itu untuk pesanan ambil)
- [x] Warga melihat label "Sedang diantar" berpenanda oranye di Pesanan Saya, terbarui sendiri lewat polling, lengkap dengan keterangan "Pesanan sedang diantar ke rumah."
- [x] Warga tetap hanya bisa membatalkan saat Baru; keuntungan pesanan yang sedang diantar tetap terhitung seperti pesanan aktif lain

## Aturan saldo: minimal top-up + harga spesial 30 hari (2026-12-21)
- [x] Minimal top-up Rp50.000 (bisa diubah Admin di Beranda, kartu "Aturan saldo"; isi 0 = tanpa minimal) — top-up di bawah minimal ditolak server dan form warga dengan pesan menyebut nominal minimalnya
- [x] Harga spesial bayar saldo berlaku 30 hari sejak top-up disetujui (masa bisa diubah Admin; isi 0 hari = selalu berlaku; mengubah masa hanya memengaruhi top-up berikutnya)
- [x] Aturan harga sederhana: saldo spesial (sisa top-up yang belum lewat masa) menutup total harga spesial → seluruh pesanan/penjualan kasir memakai harga spesial; kurang → seluruhnya harga normal tanpa campur, saldo tetap bisa dipakai, ongkir gratis bayar saldo tidak berubah
- [x] Warga melihat Saldo + Saldo harga spesial beserta tanggal berlakunya di halaman Saldo dan Akun; katalog/keranjang menampilkan harga yang benar-benar berlaku plus peringatan dan saran top-up lagi bila harga normal yang berlaku
- [x] Admin melihat saldo + saldo spesial tiap warga di daftar Warga dan riwayat transaksi; kasir (Admin + aplikasi kasir) menampilkan saldo spesial warga terpilih, harga grid mengikuti kelayakannya, dan peringatan bila harga normal berlaku
- [x] Saldo warga yang sudah ada sebelum aturan ini mendapat masa berlaku penuh sejak aturan dipasang (tidak ada yang dirugikan, saldo tidak berubah)
- [x] Batal pesanan/penjualan saldo mengembalikan saldo beserta masa berlaku harga spesialnya persis seperti semula

## Hapus barang permanen di menu Barang Admin (2026-12-22)
- [x] Tiap barang di daftar menu Barang Admin (termasuk hasil pencarian dan barang tersembunyi) punya tombol merah "Hapus", beda jelas dari tombol Sembunyikan
- [x] Klik Hapus membuka konfirmasi yang menyebut nama barang + sisa stok + peringatan terhapus permanen dan tidak bisa dikembalikan, dengan tombol "Ya, hapus" dan "Batal"; setelah terhapus daftar dan jumlah barang terbarui dan muncul pemberitahuan sukses
- [x] Barang yang masih ada di pesanan belum selesai (Baru/Diproses/Sedang diantar) tidak bisa dihapus — ditolak dengan pesan menyebut pesanan itu harus selesai/dibatalkan dulu; barang di pesanan Selesai/Dibatalkan boleh dihapus
- [x] Pesanan/penjualan lama, struk, foto snapshot, dan keuntungan tetap tampil benar setelah barang dihapus (riwayat memakai snapshot nama/harga/foto)
- [x] Barcode barang yang terhapus bebas dipakai barang lain; keranjang warga/kasir yang berisi barang terhapus ditolak saat checkout dengan pesan jelas
- [x] Menghapus barang yang sedang diedit membersihkan form/draft; draft barang lain tidak terganggu

## Performa daftar barang: hash foto tersimpan (2026-12-23)
- [x] Daftar barang (warga/Admin/kasir) tidak lagi membaca ulang semua foto dari database setiap pembaruan/polling — server hanya membaca data barang + kode foto, foto tetap diambil sekali lalu tersimpan di cache HP seperti sebelumnya
- [x] Foto katalog, Admin, kasir, pesanan, struk, dan chat tampil persis seperti sebelumnya; alamat foto tidak berubah sehingga foto yang sudah tersimpan di HP warga tidak diunduh ulang
- [x] Daftar warga, top-up menunggu, thread/pesan chat, dan login warga (yang dipolling) juga tidak lagi membawa bytes foto/bukti — cukup kode fotonya
- [x] Tidak ada data yang dihapus/diubah selain kolom kode foto baru yang diisi otomatis sekali jalan saat server start pertama sesudah perbaikan ini

## Stok kosong tetap tampil + angka stok disembunyikan dari warga (2026-12-24)
- [x] Barang yang tidak disembunyikan tapi stoknya 0 tetap tampil di etalase Belanja warga (termasuk hasil pencarian dan filter kategori) dengan label merah "Stok habis" dan foto sedikit diredupkan; tombol "+" dan "+ Keranjang" nonaktif selama kosong, detail barang tetap bisa dibuka dengan label yang sama dan tombol tambah nonaktif
- [x] Angka sisa stok tidak lagi ditampilkan ke warga di kartu etalase, detail barang, pesan toast ("Stok [nama] tidak cukup." tanpa angka), maupun pesan penolakan checkout; yang tampil hanya label "Stok habis" bila kosong, kategori tetap tampil seperti sebelumnya
- [x] Barang tersembunyi tetap tidak tampil di warga apa pun stoknya; pesanan berisi barang stok 0 tetap ditolak server
- [x] Kasir (tab Kasir Admin + aplikasi /kasir): barang stok 0 tetap tampil di grid dengan label "Stok habis", tombol tambah nonaktif, scan barcode menampilkan pesan stok habis dan tidak masuk keranjang; angka stok tetap tampil di Admin/kasir seperti sebelumnya

## Pengajuan hapus akun warga (2026-12-29)
- [x] Hanya warga sendiri yang bisa mengajukan hapus akun, dari menu Akun aplikasi warga (tombol "Ajukan hapus akun" + modal konfirmasi akibatnya); Admin tidak punya tombol hapus sepihak
- [x] Selama pengajuan menunggu, menu Akun menampilkan status "Pengajuan hapus akun menunggu persetujuan Admin" + tombol "Batalkan pengajuan"; mengajukan dua kali tidak menggandakan
- [x] Bila masih ada sisa saldo, warga diberi tahu jumlahnya dan bahwa sisa saldo bisa diambil di toko sebelum akun dihapus
- [x] Di daftar warga Admin, pengajuan tampil dengan penanda "Mengajukan hapus akun" + badge angka di tab Warga; Admin bisa "Setujui hapus" atau "Tolak pengajuan" (konfirmasi menyebut nama + nomor HP); warga yang tidak mengajukan tidak ada tombol hapusnya
- [x] Bila warga masih bersaldo, modal Admin menampilkan sisa saldonya dan tombol setujui baru aktif setelah Admin mencentang "Saldo sudah diambil warga di tempat" (server juga menolak persetujuan bersaldo tanpa konfirmasi itu)
- [x] Persetujuan tetap ditolak bila warga masih punya top-up menunggu atau pesanan belum selesai (Baru/Diproses/Sedang diantar); pengajuan tetap ada sampai beres
- [x] Setelah disetujui akun terhapus permanen: tidak bisa login/sidik jari lagi, hilang dari daftar warga/kasir/chat, nomor HP bisa didaftarkan ulang; riwayat pesanan, penjualan kasir, struk, dan keuntungan lama tetap tampil dengan nama pembelinya
- [x] Penolakan Admin membuat pengajuan hilang dan akun tetap aktif normal; warga bisa mengajukan lagi nanti

## Perbaikan tombol "+ Keranjang" tidak kelihatan (2026-12-29)
- [x] Tombol "+ Keranjang" di kartu etalase Belanja warga tampil jelas lagi: latar hijau, tulisan putih terbaca, selebar kartu di bawah tombol −/+ supaya gampang ditekan (sebelumnya tampil sebagai kotak putih kosong, tulisan putih di atas latar putih)
- [x] Barang stok habis: tombol "+ Keranjang" nonaktif berwarna abu-abu redup, tulisannya tetap terbaca; tombol −/+ tidak berubah

## Menu Restok + daftar belanja di Admin (2026-12-31)
- [x] Admin punya menu **Restok** (tab sesudah Barang, badge angka = jumlah barang perlu restok); navigasi bawah bisa digeser horizontal supaya 9 tab tetap tertekan di HP. Kartu "Stok menipis (≤ 1)" di Beranda kini membuka menu Restok ("Restok sekarang ›")
- [x] Daftar perlu direstok hanya barang stok 0–1 (yang kosong paling atas, lalu sisa 1, urut nama), lengkap dengan foto kecil, nama, kategori, sisa stok, harga jual; barang tersembunyi ditandai "Disembunyikan" dan tetap boleh direstok; ada pencarian di daftar ini dan jumlah total barang perlu restok di atas
- [x] Tiap barang ada kotak "Tambah" + tombol cepat +5/+10/+20; satu tombol besar "Simpan semua restok" menyimpan semua isian sekaligus (stok bertambah, bukan menimpa), lalu muncul ringkasan berapa barang + total pcs dan barang yang stoknya sudah di atas 1 hilang dari daftar; isian tidak hilang gara-gara pembaruan otomatis
- [x] Isian jumlah yang tidak valid (0, negatif, pecahan, bukan angka) atau barang yang sudah tidak ada membatalkan seluruh simpan tanpa perubahan sebagian; hanya Admin yang bisa restok (kasir tidak bisa)
- [x] Tombol "Daftar belanja" membuat daftar teks rapi per kategori (nama — sisa — beli: jumlah isian atau ___), bisa disalin (ada fallback salin manual) dan dicetak bersih untuk dibawa ke grosir/supplier

## Tampilan Tahun Baru 2027 "Malam Kembang Api" di menu warga (2026-12-31)
- [x] Header menu warga menjadi banner malam (gradasi biru tua → biru → ungu) dengan logo tokoku, tulisan "Selamat Tahun Baru 2027", dan kalimat "Semoga rezeki warga Perum GKR melimpah"; tagline "Warga Perum GKR saja" + status Toko Buka/Tutup tetap tampil, logo tetap satu
- [x] Kembang api BERGERAK di banner: roket naik lalu meledak jadi percikan warna-warni yang jatuh perlahan, berulang (animasi canvas ringan, bukan GIF); berhenti saat tab tidak terlihat/banner keluar layar, dan tampil bintang diam saja bila HP diatur mengurangi gerakan (prefers-reduced-motion)
- [x] Aksen biru tua di menu warga: tombol (+ Keranjang dan tombol utama), chip kategori aktif, harga, dan menu bawah aktif; Admin dan Kasir tampilannya tidak berubah sama sekali
- [x] Isi menu, tombol, pencarian, chip kategori, keranjang, dan semua fungsi warga tetap sama; animasi tidak menghalangi klik/scroll
- [x] Tema musiman gampang dicabut sesudah Tahun Baru lewat (semua kode bertanda "Tahun Baru 2027")

## Saklar nonaktifkan fitur saldo warga (2026-12-31)

Andrik masih ragu memakai fitur saldo warga dan meminta bisa dinonaktifkan dulu; saldo yang ada hanya simulasi dia. Di Beranda Admin ada kartu **"Fitur saldo warga"** dengan saklar Aktif/Nonaktif (bawaan **Aktif**, perilaku lama tidak berubah sebelum dimatikan). Pengaturan tersimpan di server (`settings.saldoEnabled`), hanya Admin yang bisa mengubah (kasir/tanpa sesi 401).

Saat **Nonaktif**: menu Saldo hilang dari nav warga, top-up tidak bisa diajukan, pilihan bayar pakai saldo hilang di checkout warga dan kasir (tab Kasir Admin + aplikasi /kasir), keterangan saldo di Akun warga disembunyikan, kartu Aturan saldo + saklar gratis ongkir saldo + statistik/tab Top-up disembunyikan di Admin, dan daftar warga Admin tidak menampilkan angka saldo (ada penanda fitur nonaktif). Server menegakkan semuanya, bukan hanya UI: top-up baru, persetujuan top-up, pesanan bayar saldo, dan penjualan kasir saldo ditolak 400 "Fitur saldo warga sedang nonaktif. Silakan bayar tunai atau QRIS."; endpoint saldo warga ditolak dan kasir tidak menerima daftar saldo warga. Pengajuan hapus akun saat nonaktif tidak lagi dihalangi konfirmasi saldo-diambil (top-up pending lama juga tidak menghalangi).

**Harga spesial saldo tetap ditampilkan** di etalase + detail barang warga sebagai penarik minat (permintaan Andrik: "Harga spesial jangan hilang, saya pengen lihat minat warga bagaimana"), dengan keterangan jujur **"Harga spesial saldo — segera: Rp…"** (di detail ditambah kalimat fitur saldo belum aktif dan belanja saat ini tunai/QRIS harga normal). Keranjang/checkout dan kasir tetap memakai **harga normal** selama nonaktif, jadi warga tidak mengira bisa membayar harga spesial sekarang.

Saldo + lot warga **tidak dihapus**; pesanan/penjualan/struk/keuntungan lama tetap tampil dan terhitung seperti semula. Saat saklar dinyalakan lagi semua kembali persis seperti sebelumnya: menu Saldo, top-up (termasuk menyetujui pengajuan pending lama), harga spesial, aturan saldo, dan saldo lama utuh.

**Uji lokal (2026-12-31):** 71/71 lulus dua kali dari DB segar (API + Chromium headless 390x844 via CDP, DB /tmp PORT 3100, harness /tmp/tokoku-saldo-switch-test/test.js; server tes dimatikan, port 3100/9223 bebas, screenshot warga/Admin/kasir diperiksa visual). Bukti: bawaan aktif perilaku lama utuh (top-up, pesanan+kasir saldo harga spesial); 401 tanpa sesi/kasir mengubah saklar; nonaktif -> semua penolakan server di atas, checkout tunai 2xRp10.000+ongkir Rp1.000=Rp21.000, kasir tunai/QRIS harga normal, harga spesial — segera tampil di etalase/detail, nav tanpa Saldo, Akun tanpa saldo, Admin tanpa aturan/top-up, kasir tanpa pilihan saldo, riwayat+keuntungan lama tetap (untung Rp21.000), hapus akun tanpa konfirmasi saldo; dinyalakan lagi -> saldo lama utuh Rp75.000, pending lama bisa disetujui, bayar saldo harga spesial jalan lagi, menu Saldo kembali. `node --check` semua JS diubah bersih; `data/tokoku.db` tidak disentuh (md5 437f07b245809aa108651eb21f3e019d).
