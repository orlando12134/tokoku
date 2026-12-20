# Cara memindahkan perubahan dari versi Muse ke versi publik

Alur kerja yang disepakati dengan Andrik (2026-11-06): **setiap pembaruan
dibuat dulu di versi Muse** (artifact slug `toko-klontong`, diperbaiki lewat
`artifact.edit`/`artifact.inspect`), **lalu dipindahkan ke versi publik** di
folder ini. Tujuannya: pembaruan berikutnya tidak dibangun ulang dari nol.

## Prinsip susunan kode (supaya porting mudah)

- **Satu server, satu dependensi.** `server.js` memakai modul bawaan Node
  (`http`) + `@libsql/client` untuk database. `npm install` di Render
  memasang dependensi itu dari `package-lock.json`; update Node tetap jalan.
  Jangan tambah dependensi tanpa alasan kuat.
- **Dua aplikasi terpisah, satu server + satu database (sejak 2026-11-07).**
  `public/warga.html` + `public/warga.js` (aplikasi Warga, rute `/`),
  `public/admin.html` + `public/admin.js` (aplikasi Admin, rute `/admin`),
  `public/common.js` (kode bersama: API, toast, modal, muat settings/produk,
  kirim chat). Tidak ada framework/build step, tidak ada mode-switch.
  Perubahan tampilan/teks warga ubah di `warga.*`; admin di `admin.*`;
  yang dipakai keduanya di `common.js` / `style.css`.
- **Penanda fitur.** Setiap blok fitur di `server.js` dan `public/common.js`,
  `public/warga.js`, `public/admin.js` diawali komentar `// FITUR: ...`.
  Saat memindahkan perubahan, cari penanda yang sama di file-file itu dan
  ubah blok itu saja.
- **Kontrak API tetap.** Frontend hanya memanggil endpoint `/api/...` yang
  didokumentasikan di `README.md`. Perubahan perilaku server harus menjaga
  bentuk respons yang sama, atau ubah frontend di tempat yang sama.
- **Data tidak ikut pindah.** Yang dipindahkan hanya kode/perilaku. Data
  (barang, warga, pesanan, saldo) di versi publik tetap milik versi publik
  dan tidak ditimpa oleh porting.

## Langkah porting perubahan (checklist)

1. **Catat perubahan di versi Muse.** Setelah perbaikan di versi Muse
   selesai dan terverifikasi, tulis apa yang berubah: fitur, layar yang
   terkena, aturan baru (mis. harga, batas, status), dan nilai bawaan
   (mis. ongkir Rp2.000, saklar mati).
2. **Cari penanda fitur di versi publik.** Buka `FITUR.md`, temukan baris
   fitur yang bersangkutan, lalu cari komentar `// FITUR: ...` yang sama
   di `server.js` dan/atau `public/common.js`, `public/warga.js`,
   `public/admin.js`.
3. **Ubah di tempat yang sama.**
   - Perubahan aturan/data (harga, ongkir, status pesanan, validasi):
     ubah di `server.js` dulu — server yang menegakkan aturan.
   - Perubahan tampilan/teks: ubah di `public/warga.html` / `public/admin.html` / `public/style.css`.
   - Perubahan alur di layar (tombol, form, navigasi): ubah di `public/warga.js` (warga),
     `public/admin.js` (admin), atau `public/common.js` (dipakai keduanya).
   - Perubahan struktur data: tambah kolom/tabel di fungsi init database
     `server.js` dengan migrasi "tambah bila belum ada" (jangan hapus
     tabel — data warga yang sudah ada harus selamat).
4. **Perbarui `FITUR.md`.** Tambah/ubah baris fitur dan, bila perlu,
   bagian "Batasan yang diketahui".
5. **Uji lokal sebelum deploy.** Jalankan `node server.js`, lalu uji lewat
   `http://localhost:3000` alur yang berubah (lihat README.md "Uji lokal").
   Periksa juga di lebar HP: bilah keranjang tidak tertutup menu bawah,
   teks header tidak terpotong.
6. **Deploy ulang.** Push ke repo GitHub → layanan hosting men-deploy
   otomatis (Render/Railway). Cek URL publik setelah deploy selesai.

## Pemetaan fitur → file

| Perubahan | File yang diubah |
|---|---|
| Aturan harga/ongkir/status/validasi | `server.js` (blok `// FITUR: ...`) |
| Teks, label, placeholder, warna, ukuran font | `public/warga.html`, `public/admin.html`, `public/style.css` |
| Alur layar, tombol, form, navigasi (warga) | `public/warga.js` (blok `// FITUR: ...`) |
| Alur layar, tombol, form, navigasi (admin) | `public/admin.js` (blok `// FITUR: ...`) |
| Alur layar, tombol, form, navigasi (bersama) | `public/common.js` (blok `// FITUR: ...`) |
| Layar loading awal (splash hijau + logo + titik berputar) | `public/warga.html`, `public/admin.html` (elemen `#splash` + pengaman 15 detik), `public/style.css` (`.splash`, `.splash-orbit`), `public/common.js` (`hideSplash()`), `public/warga.js` / `public/admin.js` (panggil di akhir `render()`) |
| Live update tanpa refresh (polling 10 detik, hanya bila berubah) | `public/warga.js` / `public/admin.js` (`startLivePoll()` / `pollLive()` + snapshot `lastLive`), `public/common.js` (`preserveScroll()`, `viewHasFormFocus()`, `chatBubblesHtml()`) |
| Snapshot gambar di data pesanan | `server.js` (tambah `image` di tiap item saat `POST /api/orders`), `public/common.js` (`orderItemsHtml()`), `public/warga.js` / `public/admin.js` (pakai `orderItemsHtml()` di kartu pesanan) |
| Detail produk (klik gambar) | `public/warga.js` (`openProductDetail()` / `renderProductDetail()` / `detailAddToCart()`), `public/style.css` (`.product-detail-*`, `.detail-qty-row`) |
| Status toko buka/tutup live tanpa refresh | `public/warga.js` / `public/admin.js` (`pollLive()` mem-poll `/api/settings` di semua tab + perbarui header/etalase/saklar), `public/common.js` (`isStoreOpen()`) |
| Foto profil warga | `server.js` (kolom `photo` + migrasi aman + `POST /api/register` + `PUT /api/warga/:id/profile` + foto di `/api/admin/warga`, `/api/admin/warga/:id/history`, `/api/chat/threads`), `public/warga.js` (upload saat daftar + Akun), `public/admin.js` (daftar/riwayat/chat), `public/common.js` (`avatarHtml()`), `public/style.css` (`.avatar`) |
| Modal konfirmasi pengganti `confirm()` bawaan | `public/common.js` (`openConfirmModal()` / `submitConfirm()`, `openModal(html, opts)`), `public/warga.js` (`cancelOrder()`), `public/style.css` (`.modal-confirm`) |
| Kolom/tabel baru | `server.js` (init database + migrasi) |
| Database Turso vs file lokal | `server.js` (client `@libsql/client`: env `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` → Turso; bila tidak ada → file lokal `DB_PATH`/`data/tokoku.db`); `package.json` (dependensi) |
| Endpoint baru | `server.js` + pemanggilnya di `public/common.js` / `public/warga.js` / `public/admin.js` |
| Aset baru (logo, QRIS, foto) | `public/` + referensi di `public/warga.html` / `public/admin.html` |

- **Pola live update (sejak 2026-11-07 malam).** Polling 10 detik di
  `warga.js`/`admin.js` membandingkan `JSON.stringify` data baru dengan
  snapshot `lastLive` dan hanya membangun ulang tampilan bila berubah;
  `preserveScroll()` menjaga posisi scroll, `viewHasFormFocus()` menahan
  pembangunan ulang saat formulir sedang diisi, dan chat hanya mengganti
  isi `#chatBox` (bukan seluruh tampilan) supaya teks ketikan tidak hilang.
  Jangan kembalikan interval chat per-tab yang membangun ulang seluruh
  tampilan — itu yang dulu menghapus teks ketikan.
- **Pola snapshot (sejak 2026-11-07 malam).** Data yang harus bertahan
  walau sumbernya berubah/dihapus (mis. foto barang di pesanan) disimpan
  sebagai snapshot di JSON pesanan saat dibuat (`server.js`), bukan dibaca
  ulang dari katalog. Tidak perlu ubah skema DB selama field-nya sudah
  berupa JSON string; pesanan lama tanpa field itu tetap bisa dibaca
  (tampil tanpa gambar).
- **Pola splash (sejak 2026-11-07 malam).** Elemen `#splash` ditulis
  langsung di HTML sebelum `<script>` agar tampil sebelum JS jalan;
  disembunyikan di akhir `render()` pertama (`hideSplash()`), dengan
  pengaman `setTimeout` 15 detik di HTML bila JS gagal.

## Backup database live — sekarang berkala, bukan wajib sebelum deploy

**Latar:** sebelum migrasi Turso (2026-11-08), Render Free memakai
filesystem ephemeral — setiap deploy/restart menghapus `data/tokoku.db`.
Pada 2026-11-07 malam, barang dan warga yang sudah dimasukkan Andrik
hilang setelah deploy karena tidak ada backup.

**Sejak migrasi Turso, data live TIDAK lagi hilang saat deploy.**
Database tinggal di Turso (libSQL, database "tokoku", Singapore), di luar
filesystem Render — deploy/restart tidak menyentuhnya. Jadi langkah
backup sebelum deploy **tidak lagi wajib**.

Yang tetap disarankan: **backup berkala** (mis. seminggu sekali) lewat
dashboard Turso — ekspor/salin database dan simpan salinannya di tempat
aman di luar Turso. Bila suatu hari perlu pindah layanan database lagi,
salinan itu yang dipakai.

Catatan keamanan: JANGAN menambahkan endpoint unduh database tanpa
pengaman — Admin saat ini tanpa kata sandi, jadi endpoint seperti itu
akan membuka seluruh data warga ke publik. Token Turso (`TURSO_AUTH_TOKEN`
di Render) juga jangan dibagikan ke siapa pun — pemegangnya bisa membaca
dan mengubah seluruh data toko.

**Bila data hilang setelah deploy (tidak seharusnya terjadi lagi):**
jangan isi ulang manual dulu — cek dulu dashboard Turso (apakah database
masih ada dan berisi data) dan log deploy Render; bila database Turso
masih utuh, masalahnya di koneksi (env var), bukan di data.

## Perbaikan 2026-11-08 siang (laporan Andrik: foto profil, harga spesial di keranjang, verifikasi top-up + bukti pembayaran)

Port dari versi Muse (v14) ke publik, setelah perbaikan transaksi Turso
(commit f7c93bc, live 11:11 WIB) dan persetujuan top-up Tri wahyu Rp50.000.

- **Foto profil:** foto warga kini tampil juga di kartu verifikasi top-up
  Admin (sebelumnya kartu itu tidak menampilkan foto) — pending API ikut
  mengirim `wargaPhoto`. Semua gambar (foto profil, foto barang, gambar
  chat, bukti top-up) diperkecil otomatis di sisi warga sebelum dikirim
  (`readImageFile` di `common.js`, canvas: profil 800px, barang/chat
  1000px, bukti 1200px) karena foto kamera HP 3-5MB melebihi batas body
  server ~5MB sehingga gagal tersimpan.
- **Harga spesial di keranjang:** baris barang di halaman Keranjang memakai
  harga sesuai cara bayar yang dipilih (spesial + harga normal dicoret +
  catatan saat saldo; normal saat tunai) dan ikut berubah saat radio cara
  bayar diganti (`cartItemsHtml(payment)` di `warga.js`).
- **Bukti pembayaran top-up:** kolom `proof` (nullable, migrasi AMAN) di
  `topups`; `POST /api/topup` menerima `proof` opsional; form top-up warga
  punya lampiran bukti (pratinjau, hapus; disembunyikan untuk tunai);
  kartu verifikasi Admin menampilkan thumbnail bukti (klik → modal ukuran
  penuh) atau "Tanpa bukti pembayaran"; riwayat warga di Admin punya tautan
  "Lihat bukti".
- **Uji lokal sebelum deploy:** regresi API 32 pemeriksaan lolos (termasuk
  semua jalur transaksi), API bukti lolos, browser HP 20 pemeriksaan lolos
  (foto 5MB → 201KB tersimpan, keranjang saldo/tunai, bukti ujung ke ujung
  sampai saldo bertambah).

- PIN/kata sandi untuk mode Admin (saat ini saklar mode tanpa kata sandi).
- Pencarian barang di katalog warga.
- Notifikasi di luar aplikasi (mis. WhatsApp) saat pesanan/top-up masuk.
- Ekspor laporan (pesanan/penjualan) ke spreadsheet.

## Perbaikan 2026-11-08 siang (menu kategori di Belanja warga)

Port dari versi Muse (v15) ke publik. Hanya `public/warga.js` (state
`shopCategory`, `renderShop` + `setShopCategory`) dan `public/style.css`
(`.cat-row`, `.cat-chip`); server.js tidak berubah.

- **Menu kategori:** chip "Semua (N)" + satu chip per kategori dari barang
  yang tampil + jumlahnya; barang tanpa kategori masuk "Lainnya"; kategori
  barang tersembunyi tidak muncul; bila kategori yang dipilih kehabisan
  barang (Admin menyembunyikan semuanya) pilihan kembali ke "Semua".
  Filter dan keranjang dipertahankan saat polling maupun buka/tutup detail.
- **Jebakan yang ditemukan saat uji lokal:** `JSON.stringify` untuk nama
  kategori di `onclick="..."` menghasilkan tanda petik ganda yang memutus
  atribut HTML sehingga chip tidak berfungsi sama sekali — diperbaiki
  dengan `jsQuote()` (petik tunggal + escape). Uji browser pertama
  menangkap ini (filter tidak berubah walau chip tampil benar).
- **Uji lokal sebelum deploy:** browser HP 19 pemeriksaan lolos (chip +
  hitungan benar, filter Mie instan/Sabun mandi/Lainnya, keranjang tetap
  saat ganti kategori dan buka/tutup detail, pesanan ujung ke ujung
  saldo 100.000 → 94.700). Regresi API tidak dijalankan ulang untuk
  perubahan ini karena server.js tidak berubah; alur pesan diuji lewat
  browser di atas.

## Perbaikan 2026-11-08 sore (pintasan layar utama / PWA berlogo tokoku)

Port dari versi Muse (v16) ke publik. Yang berubah: `public/manifest.webmanifest`
(nama "tokoku", display standalone, theme #166534, ikon 192/512/maskable),
ikon baru dari logo (`public/icon-192.png`, `icon-512.png`,
`icon-maskable-512.png`, `apple-touch-icon.png` — dibuat dari `logo.png`
dengan PIL: potong tepi putih, pasang di tengah kanvas persegi putih,
tidak dipotong/di-stretch; maskable diberi padding lebih besar supaya logo
tetap di zona aman), `public/sw.js` (service worker TANPA cache: install
skipWaiting, activate hapus semua cache, fetch tidak dicegat — JANGAN
tambah caching tanpa persetujuan, supaya update tidak basi),
`public/warga.html` + `public/admin.html` (link manifest, favicon,
apple-touch-icon, meta theme-color), `public/common.js` (pendaftaran SW
bersifat menjaga: cek HEAD /sw.js dulu, gagal diam-diam bila tidak ada),
dan `server.js` (MIME `.webmanifest` → application/manifest+json).

- **Catatan platform:** di versi Muse, service worker TIDAK bisa tersaji
  (pipeline hanya mengizinkan satu berkas JS di bundel) — manifest + ikon
  tetap jalan di sana, tapi prompt "Install aplikasi" penuh hanya ada di
  versi publik yang menyajikan sw.js dari root.
- **Uji lokal sebelum deploy:** browser HP 15 pemeriksaan lolos (manifest
  valid + content-type benar, semua ikon + sw.js 200, SW terdaftar &
  aktif, tag PWA di Warga dan Admin, plus regresi kategori + pesanan
  ujung ke ujung saldo 100.000 → 94.700).


## Performa — semua menu lelet (2026-11-14)
**Laporan Andrik:** "kenapa semua menu ketika di klik kok lelet banget".
**Penyebab (terukur):** setiap klik memanggil `render()` yang `await` BERURUTAN: `loadSettings()` + `loadProducts()` (2,1 MB) + `refreshWarga()` + `refreshUnread()` + fetch tab — satu klik 4–6 detik. Payload: `/api/products` 2,1 MB (99,9% gambar base64), `/api/orders` 3,8 MB, `/api/warga/:id/orders` 1,3 MB, `/api/chat/threads` 221 KB, `/api/admin/warga` 221 KB. Polling 10 detik mengulang rantai yang sama termasuk unduh ulang 2,1 MB, tanpa penjaga tumpang-tindih.
**Perbaikan (server.js):** endpoint lite baru — `/api/products/lite`, `/api/admin/warga/lite`, `/api/orders/lite`, `/api/warga/:id/orders/lite`, `/api/chat/threads/lite`, `/api/chat/:id/lite` — sama seperti endpoint penuh tapi tanpa bytes gambar, diganti hash MD5 12 hex dari string data-URL (`imgHash`, `node:crypto`, tanpa dependensi baru). Endpoint penuh juga mendapat field hash (`imageHash`/`photoHash`/`wargaPhotoHash`). Tidak ada perubahan skema DB; snapshot pesanan tetap menyimpan gambar penuh di DB.
**Perbaikan (common.js):** satu cache gambar beralamat hash (`imgCache`), helper merge per entitas, smart loader pola lite-dulu (`loadProducts(forceFull)`, `loadWargaList`, `loadOrderList(path, q)`, `loadChat`, `loadThreads`), kunci snapshot murah (`productsKey`, `wargaKey`, `ordersKey`, `threadsKey`, `topupsKey`) — jangan pernah `JSON.stringify` array bergambar.
**Perbaikan (warga.js/admin.js):** `render()` dan `pollLive` memakai `Promise.all` untuk fetch independen; `pollBusy` mencegah siklus polling menumpuk; semua tab memakai smart loader; admin `submitProduct` memanggil `loadProducts(true)` sekali setelah simpan supaya cache foto diperbarui.
**Jebakan saat uji lokal:** klik tab nav di Playwright mobile gagal hit-test karena `innerHeight` (892) ≠ viewport (844) sehingga titik klik jatuh di luar viewport dan tertutup konten; di browser asli tombolnya kena hit-test dengan benar dan klik JS berfungsi. Di test, klik nav memakai `evaluate(el.click())`.
**Uji lokal (2026-11-14):** 22/22 lulus di Chromium 390px + latensi /api 600ms: semua tab warga+admin, pesanan saldo + batal (saldo kembali), top-up disetujui, tambah barang lewat form + foto, foto produk berubah lewat polling tanpa refresh, klik ulang tidak mengunduh ulang `/api/products` penuh (2x total = sekali per halaman), lite 678 byte vs penuh 2.295.375 byte (produk), lite 441 byte vs penuh 1.147.913 byte (pesanan).

## Keamanan Admin: password + authenticator TOTP (2026-11-14)
**Permintaan Andrik:** aplikasi admin diberi pengamanan password dan authenticator.
**Kontrak (sama dengan versi Muse; versi Muse memakai PBKDF2, publik memakai scrypt — keduanya hash + salt acak, tidak pernah plaintext):**
- Login admin: password + kode TOTP 6 digit bila TOTP aktif. Sesi: token acak 32 byte, hanya sha256-nya disimpan di tabel baru `admin_sessions` (berlaku 30 hari); token mentah hanya diberikan sekali saat login. Tombol Keluar menghapus sesi di server + klien. Muat ulang tidak perlu login ulang selama sesi berlaku.
- TOTP: secret base32 (20 byte acak), kode HMAC-SHA1 langkah 30 detik, diterima ±1 langkah. Setup menampilkan secret sebagai TEKS + tombol salin + langkah entri manual ("Enter a setup key", akun "tokoku admin") — JANGAN pakai layanan QR pihak ketiga (secret tidak boleh dikirim ke server lain). Verifikasi kode untuk mengaktifkan; nonaktifkan wajib password + kode saat ini; ubah password wajib password lama (+ kode bila TOTP aktif) dan mencabut sesi perangkat lain.
- Brute-force: 5x gagal dari satu IP → kunci 15 menit (in-memory Map; reset bila login berhasil). Pesan error login generik ("Password atau kode salah.").
- Endpoint admin yang dilindungi (401 tanpa sesi): POST /api/settings, POST /api/products, PUT /api/products/:id, GET /api/admin/warga(+/lite), approve/reject/history warga, GET /api/topup/pending, approve/reject top-up, GET /api/orders(+/lite), POST /api/orders/:id/status, GET /api/orders/:id/struk, GET /api/chat/threads(+/lite). Endpoint warga tetap publik (katalog, register/login warga, pesanan warga, chat warga, saldo/top-up warga). GET /api/settings tetap publik (warga butuh status toko).
- Kredensial tinggal di tabel `settings` (kunci `admin_password_hash`, `admin_totp_secret`, `admin_totp_enabled`); `getSettings()` HANYA mengembalikan tiga kunci toko, jadi hash/secret tidak pernah keluar lewat /api/settings. `setSettings()` sudah punya allowlist tiga kunci.
- Struk: admin.js tidak lagi `window.open` langsung (tanpa header token) — `printStruk(id)` memakai fetch + Bearer lalu buka blob URL.
- Klien: `api()` di common.js mengirim `Authorization: Bearer <token>` bila token ada (localStorage `tokoku_admin_token`) + hook 401 → `onUnauthorized()` (bersihkan token + tampilkan layar login). admin.js: `initAdminAuth()` (cek /api/admin/me) → `renderLogin()` bila belum login; `render()`/`pollLive()` tidak memuat data admin sebelum login. Kartu "Keamanan Admin" di Beranda: status TOTP, aktifkan/nonaktifkan, ubah password, keluar.
**Password awal (publik):** TIDAK ada penyiapan mandiri di aplikasi (siapa pun yang tahu URL /admin bisa merebutnya bila kosong). Server me-seed dari env `ADMIN_PASSWORD_HASH` (hash scrypt, BUKAN password mentah) saat start — env menang selama terpasang, jadi HAPUS env setelah password awal berhasil dipakai supaya ubah password lewat aplikasi tidak tertimpa restart. Prosedur: (1) deploy kode, (2) pasang env `ADMIN_PASSWORD_HASH` di Render (memicu redeploy), (3) verifikasi login live dengan password awal, (4) hapus env, (5) verifikasi login masih jalan (password tersimpan di settings). Bila terkunci: pasang lagi env hash baru dan/atau `ADMIN_RESET_TOTP=1` (menghapus secret TOTP), deploy, lalu hapus env-nya. Versi Muse berbeda: penyiapan awal "Buat password admin" di aplikasi (hanya Andrik yang bisa membuka artifact) — jadi password Muse dan password publik BERBEDA dan diatur terpisah.
**Jebakan saat uji lokal:** (1) Hook 401 di `api()` harus mengecualikan path TANPA awalan /api (`path !== '/admin/login'`, bukan `'/api/admin/login'`) — pemanggil memakai '/admin/login'; salah tulis membuat layar login ter-render ulang di tengah login gagal sehingga pesan error hilang. (2) Di Playwright, `text=Masuk` mengenai judul "Masuk Admin"/paragraf, bukan tombol — klik tombol pakai selector spesifik (`button.btn-primary`, `button:has-text("...")`); sama untuk "Aktifkan authenticator" (paragraf kartu mengandung teks yang sama).
**Uji lokal (2026-11-14):** 49/49 lulus (API + Playwright Chromium 390px, DB /tmp): status/settings (tidak bocor kunci admin_*), login salah 401, login benar + token, 14 endpoint admin tanpa token → 401, dengan token → 200, warga tetap publik (daftar/setujui/pesan tunai), struk 401/200, UI login (layar kunci, error, Beranda + kartu Keamanan), setup TOTP lewat modal + verifikasi kode, reload tetap login, keluar → login + kolom kode, login tanpa kode 401, ubah password (lama 401, sesi lain dicabut, baru + kode 200), nonaktifkan TOTP, logout → 401, rate-limit 429 setelah 5 gagal, token palsu → layar login. Restart TANPA env: password baru tetap jalan, password seed lama 401 (bukti seed bertahan di settings).
**Catatan:** thread chat warga tunggal (`/api/chat/:id`) tetap bisa dibaca siapa pun yang tahu ID warga (angka) — perilaku lama, tidak diubah batch ini; yang dikunci adalah daftar thread admin (`/api/chat/threads`).

## Perbaikan celah chat: pengirim 'admin' wajib sesi (2026-11-14)
**Temuan (ditanya Andrik):** `POST /api/chat/:id` menerima `sender` dari body dan hanya memeriksa nilainya 'admin'/'warga' — siapa pun bisa mengirim pesan sebagai 'admin' ke warga mana pun tanpa login (menyamar sebagai toko). `POST /api/chat/:id/read` juga menerima `by` dari body — siapa pun bisa menandai pesan sudah dibaca sebagai 'admin' (menghapus lencana belum dibaca milik admin).
**Perbaikan (server.js saja; klien tidak berubah — Admin sudah mengirim token lewat api()):** bila `sender === 'admin'` pada kirim chat, wajib `requireAdmin(req)` (401 bila tidak ada sesi). Bila `by === 'admin'` pada tandai-dibaca, wajib `requireAdmin(req)`. Pengirim/pembaca 'warga' tetap tanpa sesi (warga belum punya auth — itu pekerjaan PIN warga, belum dikerjakan).
**Uji lokal (2026-11-14):** 16/16 lulus (API + Playwright Chromium 390px, DB /tmp): kirim sender 'admin' tanpa sesi → 401, dengan sesi → 201, sender 'warga' tanpa sesi → 201, tandai-dibaca by 'admin' tanpa sesi → 401 / dengan sesi → 200, by 'warga' tanpa sesi → 200, pesan palsu tidak masuk thread, UI Admin (login) kirim balasan → tampil, UI warga kirim pesan → tampil.
**Versi Muse:** gerbang sesi untuk peran admin ternyata sudah ada di baseline sejak build keamanan admin (v19) — pekerjaan kali ini verifikasi ujung ke ujung di sandbox (kirim sebagai admin tanpa/dengan sesi, baca thread sebagai admin/warga, UI Admin kirim balasan). Catatan: di versi Muse tandai-dibaca menyatu dengan aksi baca thread (viewerRole), bukan endpoint terpisah seperti di publik.

## Foto sebagai file terpisah + cache HP (skala 200 warga / 1000 barang) (2026-11-14)
**Masalah:** foto barang ikut terunduh bersama data katalog setiap buka aplikasi dari awal (loadProducts pertama memanggil /api/products penuh). Dengan 12 barang = 2 MB (tidak terasa), tapi 1000 barang ≈ 100-200 MB sekali buka; 200 warga × 1 buka/bulan = 20-40 GB, padahal jatah bandwidth gratis Render cuma 5 GB/bulan → situs akan disetop sampai bulan depan.
**Perbaikan (server.js):** tabel baru `images (hash TEXT PRIMARY KEY, data TEXT NOT NULL)` — gambar disimpan SEKALI per hash konten (MD5 12 hex dari data URL). Route baru `GET /api/img/:hash` (publik) menyajikan bytes JPEG/PNG dengan `Cache-Control: public, max-age=31536000, immutable` (hash tidak pernah berubah isinya). Helper `storeImage(dataUrl, ex)` (INSERT OR IGNORE, lewat run() — aman di transaksi) dipanggil di semua endpoint tulis gambar: produk POST/PUT, register, profile PUT, top-up POST (proof), chat POST. Snapshot pesanan kini menyimpan `imageHash` saja (bukan bytes penuh) — riwayat pesanan tidak lagi menduplikasi foto. Backfill sekali saat start (flag `imagesBackfilled` di settings): semua gambar lama (produk, foto warga, chat, bukti, snapshot pesanan) dimasukkan ke tabel images; flag membuat start berikutnya tidak mengulang. Endpoint pending kini mengembalikan proofHash + wargaPhotoHash; login mengembalikan photoHash; riwayat warga memakai withWargaHash/orderWithHash/proofHash. Route /api/img/:hash TIDAK masuk adminProtected (foto katalog memang publik; hash 12 hex tidak bisa ditebak dari nama barang).
**Perbaikan (klien):** helper baru `imgUrl(hash)` + `photoSrc(hash, dataUrl)` di common.js (URL bila hash ada, fallback data URL bila hanya itu yang tersedia). Semua render gambar memakai URL: avatarHtml, chatBubblesHtml, orderItemsHtml, kartu katalog + modal detail (warga.js), pratinjau form produk + thumbnail bukti + modal bukti (admin.js), daftar chat + header thread admin. Katalog memakai `loading="lazy"`. Semua loader (loadProducts/loadWargaList/loadOrderList/loadChat/loadThreads) kini SELALU lite — endpoint penuh tidak pernah lagi dipanggil klien (tetap ada di server, tidak dihapus). Service worker TIDAK diubah (tetap no-cache; cache ini memakai HTTP cache browser, bukan SW).
**Uji lokal (2026-11-14):** 43/43 lulus (API + Playwright Chromium 390px, 8 produk berfoto ~700KB-1MB): /api/img 200 + header immutable + isi JPEG asli, hash salah/tak dikenal 404, lite tanpa bytes, snapshot baru hanya hash, order saldo + batal (saldo kembali 100.000), top-up + bukti disetujui, chat bergambar warga + balasan admin. UI: buka pertama 8 foto lewat /api/img/, /api/products penuh TIDAK PERNAH dipanggil, gambar lazy, setelah scroll 8/8 termuat; BUKA KEDUA di konteks sama: semua foto transferSize 0 (dari cache HP). Backfill terverifikasi terpisah: produk lama disisipkan langsung ke DB + flag dihapus + entri images dihapus → restart → /api/img/<hash> 200.
**Versi Muse:** gerbang/cache disesuaikan builder ke arsitekturnya (blob URL) — lihat laporan builder.

## Kasir + Keuntungan (2026-12-20)
**Permintaan Andrik:** kasir toko terintegrasi tokoku (katalog/stok sama, stok berkurang otomatis, hitung kembalian, struk, riwayat penjualan), bayar tunai + QRIS + saldo warga (harga spesial bila saldo), kolom harga modal per barang, menu Keuntungan (per barang + per hari, kasir + pesanan online, ongkir tidak dihitung). Dibuat dulu di versi Muse, lalu di-port ke publik batch ini.
**Skema (migrasi aman, data lama utuh):** kolom baru `products.cost_price` (INTEGER NULL, ALTER TABLE try/catch seperti `photo`/`proof`); tabel baru `sales` (id, payment_method 'tunai'|'qris'|'saldo', warga_id NULL, total, paid_amount NULL, change_amount NULL, status 'selesai'|'batal', created_at ISO UTC) dan `sale_items` (id, sale_id, product_id, name, price, cost_price NULL, qty, image_hash) — snapshot per baris seperti pesanan online. Snapshot item pesanan online kini ikut menyimpan `costPrice` dari `products.cost_price` saat pesanan dibuat; pesanan lama tanpa `costPrice` = keuntungan baris itu belum terhitung.
**Harga modal tidak boleh bocor ke warga (keputusan desain terpenting batch ini):** serializer eksplisit `publicProduct(p, lite)` (tanpa harga modal) untuk katalog warga dan `adminProduct(p, lite)` (+ `costPrice`) untuk Admin — JANGAN kembalikan baris produk mentah `SELECT *` ke klien, kolom baru apa pun akan ikut bocor (sebelumnya `GET /api/products` mengembalikan semua kolom). Endpoint baru `GET /api/admin/products` + `/lite` (wajib sesi) menyertakan `costPrice`; admin.js memuat produk dari sana lewat `productsPath` di common.js (warga tetap `/products/lite`). `costPrice` di snapshot pesanan dibuang dari SEMUA respons pesanan (`orderWithHash` + `stripOrderCost` untuk respons buat/batal/ubah-status) karena respons itu sampai ke warga; laporan keuntungan membaca DB langsung.
**Endpoint baru (semua masuk `adminProtected`, 401 tanpa sesi):**
- `POST /api/sales` {items:[{productId,qty}], paymentMethod, wargaId?, paidAmount?} — harga SELALU dari database (harga kiriman klien diabaikan); tunai/QRIS harga biasa, saldo harga spesial bila ada; baris barang sama digabung sebelum cek stok; stok kurang → 400; tunai wajib paidAmount >= total (kembalian dihitung server); saldo wajib warga approved + saldo cukup; satu transaksi (sales + sale_items + stok + saldo) lewat `run()` bentuk `{sql, args}`. Barang tersembunyi (visible=0) TETAP boleh dijual di kasir (keputusan Admin di toko fisik; pesanan online tetap menolak). Respons 201 {ok, sale, wargaBalance}.
- `GET /api/sales?date=YYYY-MM-DD` (bawaan hari ini WIB) — {date, sales:[...item, wargaName], totals:{count, omzet, cancelledCount, byMethod{tunai,qris,saldo}}}; yang batal ditandai, tidak masuk total.
- `POST /api/sales/:id/cancel` — stok kembali + saldo kembali bila bayar saldo, status 'batal'; pembatalan kedua 400; tidak ditemukan 404.
- `GET /api/sales/:id/struk` — HTML thermal seperti struk pesanan (+ uang dibayar/kembalian tunai, tanda DIBATALKAN); klien fetch + Bearer lalu blob URL (`printSaleStruk`).
- `GET /api/profit?date=YYYY-MM-DD` (bawaan hari ini WIB) — {date, today, day:{kasir,online,total:{omzet,profit,unknownOmzet,unknownLines}, unknownItems:[{name,qty,omzet}]}, daily:[30 hari {date,kasirOmzet,kasirProfit,onlineOmzet,onlineProfit,totalProfit,unknownLines}], items:{today,d7,d30:[{productId,name,qty,omzet,profit,unknownQty}]}, missingCostProducts:[{id,name}]}. Keuntungan baris = (harga dikenakan − modal snapshot) × qty; baris modal kosong masuk unknownOmzet/unknownLines (bukan nol diam-diam); profit per barang null bila semua barisnya tanpa modal; ongkir tidak dihitung; batal/dibatalkan tidak dihitung; pesanan online dihitung sejak dibuat (baru/diproses/selesai).
- Produk POST/PUT menerima `costPrice` (kosong/null = belum diisi; negatif/bukan angka = 400; PUT tanpa field = tetap).
**Hari kalender WIB:** laporan per hari + riwayat kasir memakai hari WIB (UTC+7), bukan tanggal UTC `createdAt` (pesanan lama dicari per tanggal UTC — quirk lama, tidak diubah). Batas query: hari WIB D = UTC [D-1 17:00, D 17:00); helper `wibDateOf/todayWib/addDaysWib` di server, `todayWibStr` di common.js.
**Klien (admin.js + common.js + style.css):** tab Kasir (cari + ketuk barang, keranjang −/+, chip cara bayar, tunai: input dibayar + tombol uang pas/pecahan + kembalian live, QRIS: gambar qris.jpg + tombol "Tandai lunas", saldo: pilih warga terverifikasi + saldo tampil + harga grid berubah ke spesial; kartu sukses + Cetak struk; riwayat per tanggal + total + batalkan via `openConfirmModal`) dan tab Keuntungan (label nav "Untung" supaya 8 tab muat 390px; per hari kasir/online/total, daftar 7/30 hari ketuk-tanggal, per barang hari ini/7/30 hari, peringatan modal kosong). Keranjang kasir di state JS; polling TIDAK membangun ulang tab Kasir/Keuntungan (penjualan yang sedang disusun tidak hilang; stok segar dimuat saat ganti tab/selesai jual). Form barang + kolom "Harga modal"; daftar barang menampilkan Modal/belum diisi. `productsKey()` ikut memuat costPrice. Warga app tidak berubah.
**Uji lokal (2026-12-20):** 96/96 lulus (API + Playwright Chromium 390px, DB /tmp, password seed env): jual tunai kembalian benar, QRIS tercatat (paidAmount null), saldo harga spesial + terpotong, oversell/kurang bayar/saldo kurang/belum approved/tanpa warga/cara bayar salah/keranjang kosong/barang tidak ada ditolak, harga kiriman klien diabaikan, stok berkurang, batal mengembalikan stok+saldo, pembatalan kedua 400, barang tersembunyi boleh dijual kasir, CRUD costPrice (isi/kosongkan/negatif 400). Keuntungan cocok hitungan manual: kasir omzet 22.400 profit 3.800 unknown 1.000/1; online omzet item 12.100 (ongkir 1.000 tidak ikut) profit 1.400 unknown 3.500/1 (pesanan lama tanpa modal disisipkan langsung ke DB); total profit 5.200; per barang urut terbesar, yang tanpa modal profit null; setelah dua pembatalan kasir profit 1.400 total 2.800. Harga modal tidak ada di payload katalog warga (penuh+lite) maupun respons pesanan warga; 7 endpoint baru 401 tanpa token. Regresi: daftar/setujui warga, top-up, pesanan online + batal, chat warga/admin (+401 samaran), toko tutup menolak pesanan, login warga. UI: login, nav 8 tab tanpa overflow 390px, form barang + modal tampil di daftar, kasir tunai/saldo/QRIS ujung ke ujung, batal via modal, angka Keuntungan cocok API, warga tanpa harga modal. Migrasi DB lama terverifikasi terpisah: DB skema lama (tanpa cost_price/sales) + data lama → server baru start, data utuh, costPrice null, kasir + profit jalan, baris lama dilaporkan belum terhitung.

## Login sidik jari Admin: passkey WebAuthn (2026-12-20)
**Permintaan Andrik:** masuk Admin cukup sidik jari tanpa mengulang isi password; sesi tetap 1 bulan (30 hari, tidak diubah). Password + authenticator tetap cadangan; pendaftaran sidik jari hanya bisa saat sudah login Admin.
**Tanpa dependency baru:** decoder CBOR minimal ditulis sendiri di server.js (`cborDecode`: major type 0/1 int, 2 byte string, 3 text, 4 array, 5 map dgn kunci int, 7 false/true/null; indefinite-length tidak didukung krn WebAuthn tidak memakainya) untuk attestationObject + COSE key. Verifikasi tanda tangan `node:crypto` import JWK: ES256 (-7, EC2 P-256, signature DER) dan RS256 (-257, RSA PKCS#1 v1.5). `coseKeyToJwk`: EC2 kty 2/crv 1, x kunci -2, y kunci -3; RSA kty 3, n kunci -1, e kunci -2.
**Skema aditif (aman DB live):** tabel baru `admin_passkeys (credential_id TEXT PK [base64url], public_key TEXT [JSON {alg,jwk}], sign_count INTEGER, created_at TEXT)` dan `admin_challenges (challenge TEXT PK [base64url], kind TEXT, expires_at INTEGER)` — CREATE TABLE IF NOT EXISTS di SCHEMA_SQL, tabel/kolom lama tidak disentuh.
**RP ID + origin:** RP ID diturunkan dari header Host (hostname tanpa port) → passkey terikat domain tokoku-a642.onrender.com; ganti domain (Northflank/custom/APK) harus daftar ulang. Origin wajib se-host dengan RP ID dan https (localhost/127.0.0.1 boleh http untuk uji lokal). Challenge acak 32 byte, sekali pakai (dihapus setelah verify berhasil ATAU gagal), kedaluwarsa 5 menit, yang kedaluwarsa dibersihkan saat challenge baru dibuat. Flag UP+UV wajib; sign_count diperbarui tapi tidak ditolak bila 0 (authenticator HP sering 0).
**Endpoint baru:** `GET /api/admin/status` + field `passkeyEnabled`. `POST /api/admin/passkey/register/options` (wajib sesi; challenge, rp {id, name "tokoku"}, user {id base64url "tokoku-admin", name "admin", displayName "Admin tokoku"}, pubKeyCredParams -7/-257, residentKey preferred, userVerification required, attestation none, excludeCredentials terdaftar). `POST .../register/verify` (wajib sesi; verifikasi clientData webauthn.create + challenge kind register + origin + rpIdHash + UP/UV, parse attestedCredentialData, simpan). `POST .../login/options` (publik; 400 bila belum ada passkey). `POST .../login/verify` (publik; verifikasi challenge kind login + origin + rpIdHash + UP/UV + signature atas authenticatorData||sha256(clientDataJSON); berhasil = sesi Admin sama persis login password 30 hari; gagal masuk rate-limit login yang sama per IP). `POST .../remove` (wajib sesi; hapus semua passkey). Route passkey diletakkan sebelum guard `adminProtected` bersama route auth lain, jadi handler register/remove mengecek sesi eksplisit; `adminProtected()` juga mencantumkannya sebagai lapisan kedua.
**Klien (admin.js + 1 baris common.js):** layar login menampilkan tombol "Masuk dengan sidik jari" bila `status.passkeyEnabled` dan `window.PublicKeyCredential` ada (form password tetap). Kartu Keamanan: status sidik jari, tombol "Daftarkan sidik jari", tombol "Hapus sidik jari" via `openConfirmModal` (bukan window.confirm), catatan bila browser tidak mendukung. Helper base64url<->ArrayBuffer di admin.js. `api()` di common.js mengecualikan `/admin/passkey/login/verify` dari onUnauthorized (sama seperti `/admin/login`) supaya pesan error login sidik jari tidak terhapus render ulang.
**Uji lokal (2026-12-20):** 50/50 lulus (API + Playwright Chromium 390px virtual authenticator CDP ctap2/internal/UV, DB /tmp, password seed env). Alur UI ujung ke ujung: login password → Keamanan "Belum terdaftar" → Daftarkan sidik jari → Terdaftar → Keluar → tombol sidik jari tampil → masuk Admin tanpa password → sesi bisa GET /api/sales + /api/admin/me. API: register/options+verify+remove tanpa sesi 401; login/options tanpa passkey 400; status passkeyEnabled false→true→false; excludeCredentials/allowCredentials benar; assertion valid 200, challenge dipakai ulang 401, signature dirusak 401, challenge hangus setelah verify gagal; attestation sampah 400; sesi tetap ~30 hari. Jalur RS256 diuji assertion manual (passkey RSA disisipkan ke DB tes): login 200 + sesi jalan; origin asing 401 walau signature valid. Restart di DB yang sudah berisi: data lama utuh, login password jalan. Regresi: kasir tunai (kembalian 3000, stok 10→8), katalog warga tanpa harga modal, daftar/setujui warga, pesanan online, chat warga/admin (+401 samaran), settings ongkir ubah-kembali, keuntungan kasir 1000 cocok. `data/tokoku.db` tidak disentuh (hash sama seperti catatan 2026-11-14).

## Login sidik jari Warga: passkey WebAuthn (2026-12-20)
**Permintaan Andrik:** login sidik jari yang sudah ada di Admin juga dibuatkan di versi warga. Model login warga TIDAK berubah (nomor HP saja, tanpa PIN/sesi server — ditunda pemilik); sidik jari murni kemudahan masuk, login nomor HP tetap cadangan.
**Pakai ulang helper Admin:** decoder CBOR, `coseKeyToJwk`, challenge, RP ID/origin, flag UP+UV yang sama; parsing attestation + verifikasi signature diekstrak jadi helper bersama `parseAttestation(body, rpId, kind)` dan `verifyAssertionSignature(publicKeyJson, authDataRaw, clientDataRaw, signatureB64)` yang kini dipakai Admin dan Warga (perilaku Admin tidak berubah, harness lama 50/50 tetap lulus). ES256 (-7) + RS256 (-257), tanpa dependency baru.
**Skema aditif (aman DB live):** tabel baru `warga_passkeys (credential_id TEXT PK [base64url], warga_id INTEGER, public_key TEXT [JSON {alg,jwk}], sign_count INTEGER, created_at TEXT)` — CREATE TABLE IF NOT EXISTS di SCHEMA_SQL. Challenge memakai tabel `admin_challenges` yang sama dengan kind `warga-register`/`warga-login` (helper challenge Admin sudah generik per-kind, jadi kode Admin tidak disentuh untuk itu); challenge acak 32 byte, sekali pakai, kedaluwarsa 5 menit.
**Discoverable credential:** pendaftaran `authenticatorSelection {residentKey:"required", userVerification:"required"}`, `user.id` = byte UTF-8 `"warga-<id>"`, `user.name` = nomor HP, `displayName` = nama warga, attestation none, excludeCredentials = credential warga itu yang sudah ada. Login TANPA allowCredentials (browser menampilkan passkey di HP); userHandle assertion bila ada harus cocok `"warga-<warga_id>"`. Flag UP+UV wajib; sign_count diperbarui, tidak ditolak bila 0.
**Endpoint baru:** `POST /api/warga/:id/passkey/register/options` (warga tidak ada 404, belum approved 400; opsi pembuatan base64url pola Admin). `POST /api/warga/:id/passkey/register/verify` (404/400 sama; verifikasi attestation kind warga-register; upsert per credential_id terikat warga_id URL). `POST /api/warga/passkey/login/options` (publik; challenge kind warga-login, rpId, UV required, TANPA allowCredentials). `POST /api/warga/passkey/login/verify` (publik; credential tidak dikenal 401 generik "Sidik jari tidak dikenali."; verifikasi challenge+origin+rpIdHash+UP/UV+signature; berhasil = respons `{found:true, warga}` PERSIS sama bentuknya dengan login nomor HP). `POST /api/warga/:id/passkey/remove` (404 bila warga tidak ada; hapus semua passkey warga itu). Route login tanpa :id diletakkan sebelum route `/api/warga/:id/*` supaya tidak tertangkap pola :id. Kegagalan login sidik jari warga masuk rate-limit pola sama dengan Admin (per IP, 5 gagal -> kunci 15 menit) tetapi map terpisah (`wargaLoginAttempts`) supaya kegagalan warga tidak ikut mengunci login Admin dari IP yang sama.
**Status terdaftar:** field `passkeyEnabled` ditambahkan ke objek warga pada respons `POST /api/login` (dan respons login sidik jari, lewat helper bersama `wargaLoginOut`) — bukan endpoint status baru, karena refresh/polling warga sudah memanggil /api/login sehingga menu Akun selalu segar.
**Klien (warga.js saja; admin.js/common.js tidak berubah):** layar login menampilkan tombol "Masuk dengan sidik jari" bila `window.PublicKeyCredential` ada (form nomor HP tetap); tidak ada passkey/dibatalkan/credential tidak dikenal -> pesan "Sidik jari belum terdaftar di HP ini. Masuk pakai nomor HP dulu, lalu daftarkan di menu Akun." (kunci rate-limit ditampilkan apa adanya). Menu Akun: status sidik jari dari `warga.passkeyEnabled`, tombol "Daftarkan sidik jari" (InvalidStateError = sudah terdaftar di HP ini), tombol "Hapus sidik jari" via `openConfirmModal`, catatan "Browser ini tidak mendukung sidik jari" bila tanpa WebAuthn. Helper base64url disalin dari admin.js (halaman warga/admin terpisah).
**Uji lokal (2026-12-20):** 58/58 lulus (API + Playwright Chromium 390px virtual authenticator CDP ctap2/internal/residentKey/UV, DB /tmp, harness /tmp/tokoku-passkey-test/harness/test-warga-passkey.js). Alur UI ujung ke ujung: daftar warga -> setujui Admin -> login nomor HP -> Akun "Belum terdaftar" -> Daftarkan sidik jari -> Terdaftar -> Log Out -> "Masuk dengan sidik jari" -> masuk Warga A tanpa isi nomor, saldo Rp50.000 tampil. API: register warga tidak ada 404 / belum approved 400 (options+verify), remove tidak ada 404, login/options tanpa allowCredentials, credential tidak dikenal 401 generik, assertion valid 200 bentuk sama login HP, replay 401, signature dirusak 401, challenge hangus setelah verify gagal, userHandle warga-<id> cocok. Hapus via modal -> passkeyEnabled=false, login nomor HP tetap jalan, masuk sidik jari sesudah remove -> pesan jelas + tetap di layar login, daftar ulang -> masuk sidik jari jalan lagi. Dua warga dua HP/credential: masing-masing masuk akunnya sendiri (UI + assertion API). Regresi: sidik jari Admin daftar+masuk, login password Admin, kasir tunai kembalian 3000 stok 10->8, katalog warga tanpa harga modal, pesanan online, chat warga/admin (+401 samaran), settings; harness passkey Admin lama 43+7=50/50 tetap lulus setelah refactor helper. Restart di DB berisi: warga/saldo/passkeyEnabled/produk utuh, login Admin + passkey Admin tetap. `data/tokoku.db` tidak disentuh.

## Aplikasi Kasir terpisah: /kasir + login PIN/sidik jari pegawai (2026-12-20)
**Permintaan Andrik:** Kasir dipisah aplikasinya dari Admin tapi tetap terintegrasi (server + database sama), login kasir terpisah yang hanya bisa menu kasir (untuk pegawai; tidak boleh keuntungan, saldo/top-up, pesanan online, pengaturan, ubah barang, chat), dan tetap bisa login sidik jari. Tab Kasir di Admin tetap ada untuk pemilik.
**Aplikasi:** `GET /kasir` menyajikan `public/kasir.html` + `public/kasir.js` (file baru, berdiri sendiri; admin.js tidak di-refactor). UI sama fungsinya dengan tab Kasir Admin (cari + grid termasuk barang hidden, harga spesial saldo saat bayar saldo, keranjang −/+, tunai uang diterima + pecahan + kembalian, QRIS qris.jpg, saldo pilih warga terverifikasi, kartu sukses + Cetak struk, riwayat per tanggal + batal modal konfirmasi) memakai helper common.js. PWA sendiri: `public/manifest-kasir.webmanifest` (name "Kasir tokoku", short_name "Kasir", start_url/scope "/kasir", standalone, portrait, theme #b45309, ikon logo yang sama); header + splash cokelat (`.kasir-header`/`.kasir-splash` di style.css); service worker sama tanpa cache. Token kasir terpisah `localStorage tokoku_kasir_token`; common.js `api()` memakai `apiTokenOverride` bila diisi kasir.js (string kosong = tanpa token) supaya token Admin tidak pernah terkirim dari halaman kasir walau satu HP/origin — halaman Warga/Admin tidak mengisinya, perilaku lama tidak berubah. `productsPath` kasir = `/kasir/products/lite`.
**Kredensial + sesi:** PIN kasir 4-12 karakter diatur Admin dari kartu Keamanan (bagian "PIN Kasir": status, atur/ganti lewat modal, nonaktifkan via modal konfirmasi), disimpan hash scrypt format password Admin di settings kunci `kasir_pin_hash` (getSettings hanya tiga kunci toko, hash tidak pernah keluar API). Awalnya belum ada PIN -> login kasir nonaktif. Sesi kasir pola Admin: token 32 byte, sha256 disimpan di tabel aditif `kasir_sessions`, 30 hari. Passkey kasir tabel aditif `kasir_passkeys` (satu akun kasir, boleh beberapa perangkat), challenge kind `kasir-register`/`kasir-login` di `admin_challenges`, helper `parseAttestation`/`verifyAssertionSignature` yang sama. PIN masuk pertama kali + daftar sidik jari, sesudah itu cukup sidik jari, PIN cadangan. **Menonaktifkan PIN (`POST /api/admin/kasir/pin/disable`) menghapus PIN + semua `kasir_sessions` + semua `kasir_passkeys`**; login sidik jari juga ditolak bila PIN tidak diatur (lapisan kedua). Kegagalan login PIN/sidik jari kasir rate-limit pola Admin (per IP 5 gagal -> kunci 15 menit) map terpisah `kasirLoginAttempts`.
**Endpoint baru:** pengelolaan PIN wajib sesi Admin (route sebelum guard + tercantum di `adminProtected` lapisan kedua): `GET /api/admin/kasir/pin/status` {pinSet}, `POST /api/admin/kasir/pin` {pin} (400 bila di luar 4-12), `POST /api/admin/kasir/pin/disable`. Aplikasi kasir: `GET /api/kasir/status` publik {pinSet, passkeyEnabled}; `POST /api/kasir/login` {pin} (400 "PIN kasir belum diatur..." bila belum ada PIN, 401 "PIN salah.", 429 terkunci) -> {ok, token, expiresAt}; `POST /api/kasir/logout`; `GET /api/kasir/me` (sesi kasir/admin); `GET /api/kasir/products/lite` (kasir/admin; termasuk hidden; serializer `publicProduct` lite — field id/name/price/specialPrice/stock/category/visible/imageHash, TANPA costPrice); `GET /api/kasir/warga/lite` (kasir/admin; approved saja; field id/name/balance/photoHash saja); `POST /api/kasir/passkey/register/options|verify` + `POST /api/kasir/passkey/remove` (kasir/admin; user.id byte "kasir", name "kasir", displayName "Kasir tokoku", residentKey preferred, UV required, excludeCredentials, upsert); `POST /api/kasir/passkey/login/options` publik (belum ada -> 400 "Sidik jari kasir belum terdaftar.", allowCredentials dari kasir_passkeys); `POST /api/kasir/passkey/login/verify` publik (verifikasi pola Admin; berhasil sesi kasir 30 hari; gagal rate-limit PIN kasir).
**Otorisasi penjualan:** `POST/GET /api/sales`, `POST /api/sales/:id/cancel`, `GET /api/sales/:id/struk` kini kasir-atau-admin lewat `kasirAllowed(pathname, method)` pada guard `adminProtected` (entri sales tetap di adminProtected; guard meloloskan sesi kasir hanya untuk daftar kasirAllowed). Semua endpoint terlindungi lain tetap admin-only -> sesi kasir 401 (profit, admin/products, orders, topup, settings POST, products POST/PUT, chat admin termasuk kirim/tandai-baca sebagai admin, warga approve/reject/history, pengelolaan PIN). `saleOut(..., includeCost)`: costPrice per baris hanya dikirim ke sesi Admin, dibuang untuk sesi kasir (POST/GET/cancel sales).
**Uji lokal (2026-12-20):** 126/126 lulus dua kali dari DB segar (API + Playwright Chromium 390px virtual authenticator CDP, DB /tmp, harness /tmp/tokoku-kasir-app-test/harness/test-kasir-app.js) + harness sidik jari Admin lama 43/43 tetap lulus. Bukti: /kasir + manifest tersaji (MIME manifest+json, theme #b45309); sebelum PIN diatur pesan jelas + login 400; Admin atur PIN via UI Keamanan (terlalu pendek/ulangan beda ditolak); PIN salah 401, benar sesi ~30 hari; kasir products/lite termasuk hidden tanpa costPrice dan field persis, warga/lite hanya approved field persis; matriks otorisasi sesi kasir 401 di profit/admin-products/orders/topup/chat/settings/products/PIN-admin/passkey-admin dan 200 di endpoint kasir; jual tunai 2x3500 bayar 10000 kembalian 3000 stok 10->8, saldo barang hidden harga spesial 4300 saldo 50000->45700, riwayat/struk sesi kasir tanpa costPrice, batal mengembalikan stok+saldo, pembatalan kedua 400; Admin tetap penuh (costPrice tampil, keuntungan kasir omzet 10500 profit 4500 cocok manual); UI kasir tunai/QRIS/saldo/batal ujung ke ujung; di HP Admin pun /kasir tetap minta PIN (token Admin tidak bocor); daftar sidik jari -> Keluar -> masuk sidik jari -> jual; assertion valid 200, replay 401, signature dirusak 401; hapus sidik jari -> tombol hilang + options 400, daftar ulang jalan; rate-limit 5x PIN salah -> 429, IP lain tetap bisa; nonaktifkan PIN via UI Admin -> sesi lama 401, login PIN 400, sidik jari ikut mati; regresi sidik jari Admin + tab Kasir Admin jual, warga nomor HP + sidik jari, pesanan online, chat warga/Admin, settings; restart DB berisi data utuh. `data/tokoku.db` tidak disentuh (md5 sama catatan 2026-11-14), server tes dimatikan.

## Scan barcode kasir (2026-12-20)
**Permintaan Andrik:** kasir bisa scan barang. Barcode kemasan diisi sekali per barang di Admin, sesudah itu aplikasi Kasir (/kasir) dan tab Kasir Admin bisa memindai kemasan dengan kamera HP dan barang langsung masuk keranjang.
**Skema aditif (aman DB live):** kolom baru `products.barcode` (TEXT NULL, ALTER TABLE try/catch seperti `cost_price`); barang lama barcode NULL sampai Admin mengisinya. Tanpa dependency baru, tanpa library CDN — deteksi memakai `BarcodeDetector` bawaan Chrome Android.
**Server:** produk POST/PUT menerima `barcode` (opsional; di-trim; kosong/null = dikosongkan; PUT tanpa field = tetap). Barcode non-kosong wajib unik antar barang (`barcodeOwner()`; duplikat -> 400 `Barcode sudah dipakai barang "<nama>". Satu barcode hanya untuk satu barang.`, barang sendiri dikecualikan saat edit). Serializer: `adminProduct` + `barcode`; endpoint kasir `GET /api/kasir/products/lite` memakai serializer baru `kasirProduct` (publik lite + barcode, TANPA costPrice) supaya hasil scan dicocokkan lokal di klien; katalog warga (`publicProduct`, penuh + lite) TIDAK menyertakan barcode maupun costPrice. Sesi kasir tetap tidak bisa mengubah produk (POST/PUT products admin-only -> 401).
**Klien — helper bersama `public/common.js`:** `openBarcodeScanner({title, hint, continuous, onCode})` + `closeBarcodeScanner()` + `scanOverlayOpen()`/`scanSupported()`. Overlay kamera layar penuh ditempel ke `<body>` (di luar `#view`, z-index 85 di bawah toast 90) berisi video `getUserMedia({video:{facingMode:'environment'}})`, bingkai panduan, baris status, tombol Tutup. Deteksi `BarcodeDetector` format ean_13/ean_8/upc_a/upc_e/code_128/code_39/qr_code (gagal konstruktor format -> konstruktor bawaan), loop 250ms dengan penjaga busy. Mode continuous (kasir): kamera tetap terbuka, jeda anti-dobel ~1,2 detik untuk barcode sama, `navigator.vibrate(60)` bila ada, `onCode(code)` mengembalikan teks status overlay. Mode sekali (form barang): overlay ditutup lalu `onCode(code)` dipanggil. Tutup = interval berhenti + semua track kamera `stop()` + overlay dibuang. Fallback pesan Bahasa Indonesia via toast: bukan konteks aman -> "Scan barcode butuh koneksi aman (HTTPS)..."; tanpa BarcodeDetector/getUserMedia -> "Browser ini tidak mendukung scan barcode. Buka dari Chrome di HP."; izin ditolak -> "Izin kamera ditolak. Izinkan kamera untuk situs ini di pengaturan Chrome, lalu coba lagi."; kamera tidak ada/sibuk -> pesan tersendiri. `productsKey()` ikut memuat barcode. Halaman warga tidak memakai helper ini.
**Klien — kasir (`public/kasir.js` + tab Kasir `public/admin.js`, logika sama):** tombol "Scan barang" full-width di kartu Pilih barang. `kasirScan()` continuous: cocokkan kode ke `products` yang sudah dimuat (termasuk hidden; Admin dari `/admin/products/lite`, kasir dari `/kasir/products/lite`, keduanya kini membawa barcode); ketemu -> `kasirAdd(id)` (kini mengembalikan boolean; stok dihormati, pesan stok dari kasirAdd + status overlay), toast "<nama> masuk keranjang (n)"; tidak ketemu -> status "Barcode tidak dikenal: <kode>", kamera tetap terbuka. `onUnauthorized` + logout kasir menutup scanner. Polling Admin melewati siklusnya selama overlay terbuka (`scanOverlayOpen()` di awal `pollLive`) supaya form barang/tab di bawah overlay tidak dibangun ulang; tab Kasir/Keuntungan memang tidak di-render ulang polling.
**Klien — form barang Admin:** field "Barcode (opsional)" + tombol "Scan" berdampingan (`.barcode-row` di style.css) di +Barang dan ubah barang; scan mengisi field (Admin tetap menekan Simpan); edit mengisi field dari data; submit mengirim `barcode` (kosong = null supaya bisa dikosongkan); daftar barang menampilkan `Barcode: <kode>` kecil/muted bila ada.
**Uji lokal (2026-12-20):** 66/66 lulus dua kali dari DB segar (API + Playwright Chromium 390px, DB /tmp, harness /tmp/tokoku-barcode-test/harness/test-barcode.js; kamera mock lewat addInitScript: stream canvas.captureStream + BarcodeDetector.detect mengembalikan antrean kode) + migrasi DB lama terpisah. Bukti API: buat/edit barcode (trim, kosong=null, PUT tanpa field tetap), duplikat buat/edit 400 menyebut pemilik, barcode sama milik sendiri lulus, kosong boleh banyak; katalog warga penuh+lite tanpa barcode/costPrice, Admin lite ada barcode+costPrice, kasir lite ada barcode termasuk hidden tanpa costPrice; sesi kasir POST/PUT produk 401 dan barcode tidak berubah. UI /kasir: overlay terbuka (facingMode environment, format lengkap), scan dikenal masuk keranjang + status nama, berulang dalam jeda tidak dobel lalu terbaca lagi setelah jeda, tidak dikenal pesan + kamera tetap terbuka, stok habis tidak menambah, hidden bisa di-scan, Tutup -> track ended, total scan Rp11.500, tambah manual + checkout tunai kembalian Rp3.500, stok berkurang; regresi QRIS, saldo hidden harga spesial (saldo 50000->45700), sidik jari kasir daftar/masuk. Fallback: tanpa BarcodeDetector pesan jelas + manual jalan; izin kamera ditolak pesan jelas. UI Admin: field+tombol Scan tampil, daftar menampilkan barcode, polling saat overlay terbuka tidak merusak overlay/form lalu jalan lagi setelah ditutup, scan form mengisi field + barang baru tersimpan ber-barcode, edit field terisi, tab Kasir scan dikenal/tidak dikenal/tutup/checkout, sidik jari Admin tetap jalan. Keuntungan kasir omzet 29300 profit 9300 cocok manual; pesanan warga + respons tanpa barcode/costPrice; restart DB berisi barcode utuh; DB skema lama (tanpa cost_price/barcode) + data lama -> server naik, data utuh barcode null, barcode bisa diisi. `data/tokoku.db` tidak disentuh (md5 sama catatan 2026-11-14), server tes dimatikan. Belum teruji: kamera + BarcodeDetector asli di HP Andrik (butuh Chrome Android + izin kamera; format kemasan nyata EAN-13 dsb).

## Ambil foto kamera di form barang Admin (2026-12-20)
**Permintaan Andrik:** di Admin bisa ambil gambar langsung dari kamera saat menambah atau mengubah barang.
**Klien saja, tanpa perubahan server/skema:** di `renderAdminProducts` (`public/admin.js`) input file foto tunggal diganti dua label tombol berdampingan (`.photo-actions`/`.photo-btn` di `public/style.css`, grid 2 kolom sama lebar): "📷 Ambil foto" membungkus `<input id="prodPhotoCamera" type="file" accept="image/*" capture="environment" hidden>` sehingga ketukan membuka kamera belakang HP langsung, dan "Pilih dari galeri" membungkus `<input id="prodPhotoGallery" type="file" accept="image/*" hidden>` (file picker lama, tanpa capture). Keduanya `onchange="onProductImageChange(this)"` yang sama seperti sebelumnya: `readImageFile(f, 1000, 0.85)` downscale, `pendingProductImage`, pratinjau `#prodPreview`, tersimpan sebagai data URL saat Simpan — berlaku +Barang maupun ubah barang (mengganti foto lama). Form lain (barcode, harga modal, harga spesial), kasir/scan, warga, dan login tidak berubah.
**Uji lokal (2026-12-20):** 32/32 lulus (Playwright Chromium 390px + API, DB /tmp, harness /tmp/tokoku-foto-test/harness/test-foto.js). Bukti: login Admin; +Barang menampilkan tombol Ambil foto + Pilih dari galeri, input kamera `capture="environment"` + `accept="image/*"`, input galeri tanpa capture; layout 390px dua tombol berdampingan tidak overflow; setInputFiles gambar 1200x800 pada input kamera -> pratinjau tampil ter-downscale JPEG -> Simpan -> barang tampil di daftar Admin, tersimpan dengan imageHash, foto tersaji `/api/img/<hash>` 200, katalog warga imageHash sama; ubah barang: tombol kamera tampil, pratinjau foto lama tampil, ambil foto baru -> pratinjau berubah -> Simpan -> imageHash berubah; jalur galeri tambah barang berfoto tersimpan. Regresi: scan barcode kasir (mock BarcodeDetector/getUserMedia) barang masuk keranjang, jual tunai kembalian Rp6.500 stok 10->9, daftar+setujui warga, pesanan warga ambil/tunai dibuat, settings normal. `node --check public/admin.js` bersih; `data/tokoku.db` tidak disentuh (md5 sama catatan 2026-11-14); server tes dimatikan. Belum teruji: kamera asli di HP Andrik (atribut capture membuka aplikasi kamera bawaan; perilaku persisnya tergantung browser/HP).

## Draft form barang tahan reload kamera (2026-12-20)
**Bug HP asli:** setelah ambil foto kamera di form +Barang/ubah barang lalu klik Simpan, tampilan kembali ke Beranda dan barang tidak tersimpan. Diagnosis: Android Chrome memuat ulang halaman Admin setelah aktivitas kamera (`capture`) selesai, sehingga `adminTab` kembali `beranda` dan isian form + `pendingProductImage` hilang.
**Klien Admin (`public/admin.js`):** tab terakhir disimpan di `sessionStorage tokoku_admin_tab` pada `setTab()` dan dibaca saat inisialisasi (hanya tab valid di `ADMIN_TABS`; layar login tetap didahulukan oleh cek sesi). Draft form barang disimpan di `localStorage tokoku_product_draft` berisi `productEditId`, nama, harga, harga spesial, harga modal, stok, kategori, barcode, dan `image` data URL hasil downscale. `saveProductDraft()` dipanggil dari `oninput` semua field, klik label Ambil foto/Pilih dari galeri (sebelum kamera/galeri terbuka), sebelum scan barcode, hasil scan barcode, foto selesai diproses, dan awal submit. `renderAdminProducts()` memulihkan draft (mode tambah/ubah, semua field, `pendingProductImage`, pratinjau; bila draft edit tanpa foto baru, pratinjau foto lama barang tampil). Simpan berhasil dan `cancelProductEdit()` menghapus draft; `editProduct(id)` mengganti draft dengan data barang terpilih. Semua akses localStorage dibungkus try/catch: bila kuota penuh, draft disimpan ulang tanpa foto; bila tetap gagal, draft dibersihkan tanpa error. Draft kosong tidak disimpan. Polling tab Barang melewati render ulang bila ada draft bermakna (selain guard edit/fokus yang sudah ada), supaya form tidak tertimpa.
**Foto (`public/common.js`):** `readImageFile` tidak lagi mengembalikan data mentah besar. Data asli hanya lewat bila dimensi <= `maxDim` dan ukuran file <= 512KB. Decode gagal/dimensi kosong/reader gagal -> `cb(null)`. Canvas/encode gagal atau hasil >2MB -> coba sekali lagi sisi terpanjang 600px, lalu `cb(null)`. `onProductImageChange` menampilkan toast "Foto gagal diproses, coba ambil foto lagi." bila hasilnya null. Pemanggil lain tetap menerima data URL hasil downscale seperti sebelumnya.
**Uji lokal (2026-12-20):** 39/39 lulus dua kali dari DB segar (Playwright Chromium 390px, DB /tmp PORT 3100, harness /tmp/tokoku-draft-test/harness/test-draft.js; server tes dimatikan, port 3100 bebas). Bukti: login Admin; isi +Barang lengkap + foto kamera 2400x1600 -> draft localStorage berisi field + foto JPEG downscale (data URL 250.827 karakter, pratinjau naturalWidth 1000) dan tab sessionStorage `barang`; `page.reload()` kembali tab Barang (bukan Beranda) dengan semua isian + pratinjau utuh; produk lain dibuat via API lalu polling >10 detik tidak mengosongkan form; Simpan tersimpan ber-`imageHash`, foto `/api/img/<hash>` 200, draft terhapus, reload berikutnya form +Barang kosong. Mode ubah: ganti nama/harga/stok/barcode + foto baru -> reload memulihkan mode Ubah Barang + isian + foto baru -> Simpan mengubah data dan `imageHash`; draft batal-ubah pulih setelah reload, Batal ubah menghapus draft dan nama batal tidak tersimpan; klik Ubah barang lain mengganti draft. Foto rusak: toast persis "Foto gagal diproses, coba ambil foto lagi.", tidak masuk pratinjau/draft, `readImageFile` file bukan gambar -> null, barang tersimpan tanpa foto mentah. Regresi: galeri berfoto, tambah tanpa foto, scan barcode form (mock kamera/BarcodeDetector) mengisi barcode + draft, kuota localStorage penuh menyimpan draft tanpa foto, jual kasir tunai stok 6->5, daftar/setujui warga + pesanan ambil/tunai 201, daftar + masuk sidik jari Admin virtual authenticator, tab sessionStorage tidak valid kembali Beranda. `node --check public/admin.js public/common.js` bersih; `data/tokoku.db` tidak disentuh (md5 `437f07b2...` sama catatan 2026-11-14).
