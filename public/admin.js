/* tokoku — aplikasi ADMIN (vanilla JS, tanpa framework / CDN).
   Hanya fitur admin: verifikasi warga, kelola barang + foto, persetujuan
   top-up, pesanan + cetak struk + pencarian, pengaturan ongkir / gratis
   ongkir saldo, buka/tutup toko, chat, riwayat warga, kasir toko +
   laporan keuntungan. Tidak ada tampilan warga di sini. Semua pemanggilan
   fetch mengikuti kontrak API di /api.
   Komentar "// FITUR: ..." menandai blok fitur agar mudah di-porting. */
'use strict';

// FITUR: Kasir + Keuntungan 2026-12-20 — tab Kasir + Keuntungan. Label nav
// "Untung" (judul halamannya "Keuntungan") supaya tab tetap muat di
// navigasi bawah HP ~390px tanpa terpotong.
// FITUR: Menu Restok 2026-12-31 — tab Restok sesudah Barang (9 tab);
// nav bawah kini bisa digeser horizontal (lihat .bottom-nav di
// style.css) supaya semua tab tetap tertekan di 390px.
var ADMIN_TABS = [['beranda', 'Beranda'], ['kasir', 'Kasir'], ['barang', 'Barang'], ['restok', 'Restok'], ['pesanan', 'Pesanan'], ['warga', 'Warga'], ['topup', 'Top-up'], ['keuntungan', 'Untung'], ['chat', 'Chat']];

// FITUR: Kasir + Keuntungan — Admin memuat produk dari endpoint Admin
// (menyertakan harga modal); katalog warga tetap tanpa harga modal.
productsPath = '/admin/products/lite';

// ---------- State ----------
// PERBAIKAN draft form barang (2026-12-20): Android Chrome dapat memuat
// ulang halaman Admin setelah aktivitas kamera selesai. Tab terakhir
// disimpan di sessionStorage supaya reload kembali ke tab yang sama
// (mis. Barang), bukan selalu Beranda. Nilai tidak valid diabaikan dan
// layar login tidak terpengaruh (render tetap mengecek sesi dulu).
var ADMIN_TAB_KEY = 'tokoku_admin_tab';
function restoreAdminTab() {
  try {
    var t = sessionStorage.getItem(ADMIN_TAB_KEY);
    for (var i = 0; i < ADMIN_TABS.length; i++) {
      if (ADMIN_TABS[i][0] === t) return t;
    }
  } catch (e) { /* sessionStorage tidak tersedia — pakai Beranda */ }
  return 'beranda';
}
var adminTab = restoreAdminTab();
var unreadAdminTotal = 0;
var pendingProductImage = null;
var productEditId = null;
// FITUR: Pencarian barang Admin 2026-12-20 — kata pencarian daftar barang
// disimpan di state (bukan hanya di DOM) supaya render ulang/polling tidak
// mengosongkannya. Mengetik hanya memperbarui #productList + jumlah hasil,
// bukan seluruh tab, sehingga fokus dan posisi kursor tetap di kotak cari.
var adminProductSearch = '';

// FITUR: Menu Restok 2026-12-31 — kata pencarian + isian "tambah
// berapa" per barang (kunci id barang) disimpan di state supaya
// polling/render ulang tidak mengosongkannya. Isian dibersihkan hanya
// setelah simpan berhasil (atau barangnya sudah tidak perlu restok).
var restockSearch = '';
var restockInputs = {};
var restockSaving = false;

// PERBAIKAN draft form barang (2026-12-20): isian +Barang/ubah barang dan
// foto hasil downscale disimpan ke localStorage setiap berubah, sebelum
// membuka kamera/galeri, dan setelah foto selesai diproses. Bila halaman
// dimuat ulang oleh Android setelah kamera, renderAdminProducts memulihkan
// draft ini (termasuk mode ubah dan pratinjau). Draft dihapus setelah
// Simpan berhasil atau Batal ubah; klik Ubah barang lain mengganti draft.
var PRODUCT_DRAFT_KEY = 'tokoku_product_draft';
function productDraftHasContent(d) {
  if (!d) return false;
  if (d.productEditId || d.image) return true;
  var fields = ['name', 'price', 'specialPrice', 'costPrice', 'stock', 'category', 'barcode'];
  for (var i = 0; i < fields.length; i++) {
    if (String(d[fields[i]] == null ? '' : d[fields[i]]).trim() !== '') return true;
  }
  return false;
}
function writeProductDraft(draft) {
  if (!productDraftHasContent(draft)) { clearProductDraft(); return; }
  try {
    localStorage.setItem(PRODUCT_DRAFT_KEY, JSON.stringify(draft));
  } catch (e) {
    // Kuota localStorage penuh (biasanya karena data URL foto): simpan
    // draft tanpa foto supaya isian teks tetap selamat, jangan error.
    try {
      var withoutImage = Object.assign({}, draft, { image: null });
      localStorage.setItem(PRODUCT_DRAFT_KEY, JSON.stringify(withoutImage));
    } catch (e2) { clearProductDraft(); }
  }
}
function loadProductDraft() {
  try {
    var raw = localStorage.getItem(PRODUCT_DRAFT_KEY);
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || typeof d !== 'object') return null;
    var draft = {
      productEditId: d.productEditId ? Number(d.productEditId) || null : null,
      name: d.name == null ? '' : String(d.name),
      price: d.price == null ? '' : String(d.price),
      specialPrice: d.specialPrice == null ? '' : String(d.specialPrice),
      costPrice: d.costPrice == null ? '' : String(d.costPrice),
      stock: d.stock == null ? '' : String(d.stock),
      category: d.category == null ? '' : String(d.category),
      barcode: d.barcode == null ? '' : String(d.barcode),
      image: (typeof d.image === 'string' && d.image.indexOf('data:image/') === 0) ? d.image : null
    };
    return productDraftHasContent(draft) ? draft : null;
  } catch (e) { return null; }
}
function clearProductDraft() {
  try { localStorage.removeItem(PRODUCT_DRAFT_KEY); } catch (e) { /* abaikan */ }
}
function saveProductDraft() {
  if (!$('prodName')) return;
  writeProductDraft({
    productEditId: productEditId || null,
    name: $('prodName').value,
    price: $('prodPrice').value,
    specialPrice: $('prodSpecial').value,
    costPrice: $('prodCost').value,
    stock: $('prodStock').value,
    category: $('prodCategory').value,
    barcode: $('prodBarcode').value,
    image: pendingProductImage || null
  });
}
function cancelProductEdit() {
  productEditId = null;
  pendingProductImage = null;
  clearProductDraft();
  render();
}
var adminChatWargaId = null;
// FITUR: Pengajuan hapus akun warga 2026-12-29 — jumlah pengajuan
// menunggu (badge tab Warga) + cache daftar warga terakhir untuk
// modal konfirmasi setujui/tolak (nama + nomor HP tanpa kutip inline).
var adminDeleteRequestCount = 0;
var adminWargaListCache = [];
function countDeleteRequests(list) {
  return (list || []).filter(function (w) { return !!w.deleteRequestedAt; }).length;
}
var adminOrderFilter = { date: '', slot: '' };
// FITUR: Kasir + Keuntungan 2026-12-20 — state kasir (keranjang di JS
// supaya polling tidak menghapus isian) + state laporan keuntungan.
var kasirCart = {};          // productId -> qty
var kasirSearch = '';
var kasirPay = 'tunai';      // 'tunai' | 'qris' | 'saldo'
var kasirWargaId = null;     // warga terpilih bila bayar saldo
var kasirWargaList = [];     // warga terverifikasi + saldo (untuk pilihan)
var kasirPaid = '';          // uang dibayar (tunai), teks input
var kasirDate = '';          // tanggal riwayat kasir (diisi saat tab dibuka)
var kasirSales = null;       // { date, sales, totals } dari server
var kasirLastSale = null;    // penjualan terakhir selesai (tombol struk)
var kasirBusy = false;       // cegah klik ganda saat menyimpan penjualan
// FITUR: Tab kasir 2026-12-20 — kasir dipisah jadi tab (Barang /
// Keranjang / Riwayat) supaya scroll tidak panjang; semua state di
// atas dipertahankan saat pindah tab.
var kasirSubTab = 'barang';  // tab kasir yang sedang dibuka
var profitDate = '';         // tanggal laporan keuntungan terpilih
var profitData = null;       // respons /api/profit terakhir
var profitPeriod = 'today';  // 'today' | 'd7' | 'd30' (per barang)
var profitDailyDays = 7;     // 7 | 30 (daftar per hari)
var lastAdminChatKey = '';
// FITUR: Bukti pembayaran top-up — peta id top-up -> data URL bukti,
// diisi saat daftar top-up / riwayat dimuat; dipakai showTopupProof().
var lastTopupProofs = {};
// FITUR: Live update tanpa refresh — polling 10 detik, snapshot terakhir
// tiap tab; tampilan hanya diperbarui bila data benar-benar berubah.
var liveTimer = null;
// FITUR: Performa 2026-11-14 — penjaga tumpang-tindih polling: bila satu
// siklus polling belum selesai (server lambat), siklus berikutnya dilewati
// supaya request tidak menumpuk di server.
var pollBusy = false;
var lastLive = { home: '', orders: '', warga: '', topups: '', threads: '', products: '', settings: '', unread: null };

// FITUR: Keamanan Admin 2026-11-14 — password + authenticator (TOTP).
// Layar login tampil sebelum data admin apa pun dimuat; sesi dicek lewat
// /api/admin/me. Bila server menolak sesi (401), api() memanggil
// onUnauthorized() -> token dibersihkan dan layar login tampil lagi.
var adminAuthed = false;
var adminTotpEnabled = false;
var adminHasPassword = false;
// FITUR: Login sidik jari Admin 2026-12-20 — passkey WebAuthn. Status dari
// /api/admin/status; tombol sidik jari hanya tampil bila terdaftar dan
// browser mendukung WebAuthn. Password + authenticator tetap cadangan.
var adminPasskeyEnabled = false;
// FITUR: Aplikasi Kasir terpisah 2026-12-20 — status PIN kasir untuk
// kartu Keamanan (null = belum dimuat). PIN diatur/diganti/dinonaktifkan
// dari sini; pegawai masuk aplikasi kasir (/kasir) pakai PIN ini dan
// hanya bisa menu kasir.
var kasirPinSet = null;
function passkeySupported() { return !!window.PublicKeyCredential; }
function b64urlToBuf(s) {
  var b64 = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  var bin = atob(b64);
  var buf = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}
function bufToB64url(buf) {
  var bytes = new Uint8Array(buf);
  var bin = '';
  for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function onUnauthorized() {
  closeBarcodeScanner();
  setAdminToken(null);
  adminAuthed = false;
  renderLogin();
}
async function initAdminAuth() {
  try {
    var st = await api('/admin/status');
    adminHasPassword = !!st.hasPassword;
    adminTotpEnabled = !!st.totpEnabled;
    adminPasskeyEnabled = !!st.passkeyEnabled;
  } catch (e) { adminHasPassword = true; adminTotpEnabled = false; adminPasskeyEnabled = false; }
  if (adminToken) {
    try {
      var me = await api('/admin/me');
      adminTotpEnabled = !!me.totpEnabled;
      adminAuthed = true;
      render();
      return;
    } catch (e) { setAdminToken(null); }
  }
  adminAuthed = false;
  renderLogin();
}
function renderLogin() {
  var view = $('view');
  if (view) view.innerHTML = '<div class="card"><h2>Masuk Admin</h2>' +
    (adminHasPassword
      ? '<p class="muted">Aplikasi admin dilindungi password dan authenticator. Masuk untuk melanjutkan.</p>'
      : '<p class="muted"><b>Password admin belum diatur.</b> Hubungi pengelola untuk mengatur password awal, lalu masuk di sini.</p>') +
    // FITUR: Login sidik jari — tombol tampil bila passkey terdaftar dan
    // browser mendukung; form password di bawahnya tetap ada sebagai cadangan.
    (adminPasskeyEnabled && passkeySupported()
      ? '<button type="button" class="btn btn-primary btn-block" onclick="doPasskeyLogin()">Masuk dengan sidik jari</button>' +
        '<p class="muted" style="text-align:center">atau masuk pakai password</p>'
      : '') +
    '<label>Password admin<input id="adminLoginPass" type="password" autocomplete="current-password" placeholder="Password admin"></label>' +
    (adminTotpEnabled ? '<label>Kode authenticator (6 digit)<input id="adminLoginTotp" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"></label>' : '') +
    '<p id="adminLoginErr" class="err" hidden></p>' +
    '<button type="button" class="btn btn-primary" onclick="doAdminLogin()">Masuk</button></div>';
  renderNav();
  hideSplash();
}
async function doAdminLogin() {
  var passEl = $('adminLoginPass');
  var totpEl = $('adminLoginTotp');
  var errEl = $('adminLoginErr');
  var password = passEl ? passEl.value : '';
  var totp = totpEl ? totpEl.value : '';
  if (!password) { if (errEl) { errEl.textContent = 'Isi password admin.'; errEl.hidden = false; } return; }
  try {
    var r = await api('/admin/login', { method: 'POST', body: { password: password, totp: totp } });
    setAdminToken(r.token);
    adminTotpEnabled = !!r.totpEnabled;
    adminAuthed = true;
    toast('Berhasil masuk.');
    render();
  } catch (e) {
    if (errEl) { errEl.textContent = e.message || 'Password atau kode salah.'; errEl.hidden = false; }
  }
}
async function doAdminLogout() {
  try { await api('/admin/logout', { method: 'POST', body: {} }); } catch (e) {}
  setAdminToken(null);
  adminAuthed = false;
  renderLogin();
}
// FITUR: Login sidik jari Admin 2026-12-20 — masuk Admin cukup sidik jari
// (passkey WebAuthn), tanpa isi password + kode authenticator. Sesi yang
// didapat sama seperti login password (30 hari).
async function doPasskeyLogin() {
  var errEl = $('adminLoginErr');
  var fail = function (m) { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
  try {
    var opts = await api('/admin/passkey/login/options', { method: 'POST', body: {} });
    var cred = await navigator.credentials.get({
      publicKey: {
        challenge: b64urlToBuf(opts.challenge),
        rpId: opts.rpId,
        allowCredentials: (opts.allowCredentials || []).map(function (c) { return { type: 'public-key', id: b64urlToBuf(c.id) }; }),
        userVerification: opts.userVerification || 'required',
        timeout: opts.timeout || 60000
      }
    });
    if (!cred) return fail('Sidik jari dibatalkan.');
    var r = await api('/admin/passkey/login/verify', {
      method: 'POST',
      body: {
        id: cred.id,
        rawId: bufToB64url(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufToB64url(cred.response.clientDataJSON),
          authenticatorData: bufToB64url(cred.response.authenticatorData),
          signature: bufToB64url(cred.response.signature),
          userHandle: cred.response.userHandle ? bufToB64url(cred.response.userHandle) : null
        }
      }
    });
    setAdminToken(r.token);
    adminAuthed = true;
    toast('Berhasil masuk.');
    render();
  } catch (e) {
    fail(e.message || 'Sidik jari tidak dikenali. Masuk pakai password saja.');
  }
}
// Daftarkan sidik jari HP ini (hanya bisa saat sudah login Admin).
async function registerPasskey() {
  try {
    var opts = await api('/admin/passkey/register/options', { method: 'POST', body: {} });
    var cred = await navigator.credentials.create({
      publicKey: {
        challenge: b64urlToBuf(opts.challenge),
        rp: opts.rp,
        user: { id: b64urlToBuf(opts.user.id), name: opts.user.name, displayName: opts.user.displayName },
        pubKeyCredParams: opts.pubKeyCredParams,
        authenticatorSelection: opts.authenticatorSelection,
        attestation: opts.attestation || 'none',
        timeout: opts.timeout || 60000,
        excludeCredentials: (opts.excludeCredentials || []).map(function (c) { return { type: 'public-key', id: b64urlToBuf(c.id) }; })
      }
    });
    if (!cred) { toast('Pendaftaran sidik jari dibatalkan.', false); return; }
    await api('/admin/passkey/register/verify', {
      method: 'POST',
      body: {
        id: cred.id,
        rawId: bufToB64url(cred.rawId),
        type: cred.type,
        response: {
          clientDataJSON: bufToB64url(cred.response.clientDataJSON),
          attestationObject: bufToB64url(cred.response.attestationObject)
        }
      }
    });
    adminPasskeyEnabled = true;
    toast('Sidik jari terdaftar. Berikutnya masuk Admin cukup sidik jari.');
    render();
  } catch (e) {
    toast('Gagal mendaftarkan sidik jari: ' + (e.message || e), false);
  }
}
function openPasskeyRemove() {
  openConfirmModal({
    title: 'Hapus sidik jari?',
    message: 'Setelah dihapus, masuk Admin kembali memakai password + authenticator. Sidik jari bisa didaftarkan lagi kapan pun dari kartu Keamanan.',
    confirmText: 'Ya, hapus sidik jari',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/admin/passkey/remove', { method: 'POST', body: {} });
        adminPasskeyEnabled = false;
        toast('Sidik jari dihapus.');
        render();
      } catch (e) { toast('Gagal menghapus sidik jari: ' + (e.message || e), false); }
    }
  });
}
// FITUR: Aplikasi Kasir terpisah 2026-12-20 — atur/ganti/nonaktifkan PIN
// kasir dari kartu Keamanan. Menonaktifkan menghapus PIN + semua sesi
// kasir + semua sidik jari kasir di server.
function openKasirPin() {
  openModal('<h2>' + (kasirPinSet ? 'Ganti PIN kasir' : 'Atur PIN kasir') + '</h2>' +
    '<p class="muted">PIN ini dipakai pegawai masuk aplikasi kasir (/kasir), hanya untuk menu kasir. Beri tahu PIN ini hanya ke pegawai kasir.</p>' +
    '<label>PIN kasir baru (4-12 karakter)<input id="kasirPinNew" type="password" autocomplete="new-password" maxlength="12"></label>' +
    '<label>Ulangi PIN kasir<input id="kasirPinNew2" type="password" autocomplete="new-password" maxlength="12"></label>' +
    '<p id="kasirPinErr" class="err" hidden></p>' +
    '<button type="button" class="btn btn-primary" onclick="doSetKasirPin()">Simpan PIN kasir</button>');
}
async function doSetKasirPin() {
  var nw = $('kasirPinNew'); var nw2 = $('kasirPinNew2'); var errEl = $('kasirPinErr');
  var fail = function (m) { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
  if (!nw || nw.value.length < 4 || nw.value.length > 12) return fail('PIN kasir harus 4-12 karakter.');
  if (nw.value !== (nw2 && nw2.value)) return fail('PIN kasir tidak sama dengan ulangannya.');
  try {
    await api('/admin/kasir/pin', { method: 'POST', body: { pin: nw.value } });
    kasirPinSet = true;
    closeModal();
    toast('PIN kasir tersimpan. Pegawai bisa masuk aplikasi kasir pakai PIN ini.');
    render();
  } catch (e) { fail(e.message || 'Gagal menyimpan PIN kasir.'); }
}
function openKasirPinDisable() {
  openConfirmModal({
    title: 'Nonaktifkan login kasir?',
    message: 'PIN kasir dihapus, semua sesi kasir dicabut, dan sidik jari kasir ikut dihapus. Pegawai tidak bisa masuk aplikasi kasir sampai PIN diatur lagi. Tab Kasir di Admin tetap bisa dipakai.',
    confirmText: 'Ya, nonaktifkan login kasir',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/admin/kasir/pin/disable', { method: 'POST', body: {} });
        kasirPinSet = false;
        toast('Login kasir dinonaktifkan.');
        render();
      } catch (e) { toast('Gagal menonaktifkan login kasir: ' + (e.message || e), false); }
    }
  });
}
// FITUR: Keamanan Admin — cetak struk memakai fetch + token (bukan
// window.open langsung, karena struk kini wajib sesi login); HTML struk
// dibuka lewat blob URL.
async function printStruk(id) {
  try {
    var res = await fetch(API + '/orders/' + id + '/struk', { headers: adminToken ? { 'Authorization': 'Bearer ' + adminToken } : {} });
    if (res.status === 401) { onUnauthorized(); return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var html = await res.text();
    var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(url, '_blank');
  } catch (e) { toast('Gagal membuka struk: ' + (e.message || e), false); }
}
async function openTotpSetup() {
  try {
    var r = await api('/admin/totp/setup', { method: 'POST', body: {} });
    openModal('<h2>Aktifkan authenticator</h2>' +
      '<p>1. Buka aplikasi authenticator di HP (Google Authenticator, Authy, atau 2FAS).</p>' +
      '<p>2. Pilih "Enter a setup key" / "Masukkan kunci penyiapan".</p>' +
      '<p>3. Nama akun: <b>tokoku admin</b><br>Kunci: <code id="totpSecretText">' + esc(r.secret) + '</code> ' +
      '<button type="button" class="btn btn-secondary btn-small" onclick="copyTotpSecret()">Salin kunci</button></p>' +
      '<p>4. Masukkan kode 6 digit dari aplikasi di bawah ini, lalu tekan Verifikasi.</p>' +
      '<label>Kode authenticator<input id="totpVerifyCode" type="text" inputmode="numeric" maxlength="6" placeholder="123456"></label>' +
      '<p id="totpVerifyErr" class="err" hidden></p>' +
      '<button type="button" class="btn btn-primary" onclick="doTotpVerify()">Verifikasi &amp; aktifkan</button>');
  } catch (e) { toast('Gagal: ' + (e.message || e), false); }
}
function copyTotpSecret() {
  var el = $('totpSecretText');
  if (!el) return;
  var txt = el.textContent;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(function () { toast('Kunci disalin.'); }, function () { toast('Gagal menyalin.', false); });
  } else { toast('Salin manual kunci di atas.', false); }
}
async function doTotpVerify() {
  var codeEl = $('totpVerifyCode'); var errEl = $('totpVerifyErr');
  try {
    await api('/admin/totp/verify', { method: 'POST', body: { code: codeEl ? codeEl.value : '' } });
    closeModal(); adminTotpEnabled = true; toast('Authenticator aktif. Login berikutnya wajib memasukkan kode.');
    render();
  } catch (e) { if (errEl) { errEl.textContent = e.message || 'Kode salah.'; errEl.hidden = false; } }
}
function openChangePassword() {
  openModal('<h2>Ubah password admin</h2>' +
    '<label>Password saat ini<input id="pwCurrent" type="password" autocomplete="current-password"></label>' +
    '<label>Password baru (minimal 8 karakter)<input id="pwNew" type="password" autocomplete="new-password"></label>' +
    '<label>Ulangi password baru<input id="pwNew2" type="password" autocomplete="new-password"></label>' +
    (adminTotpEnabled ? '<label>Kode authenticator<input id="pwTotp" type="text" inputmode="numeric" maxlength="6" placeholder="123456"></label>' : '') +
    '<p id="pwChangeErr" class="err" hidden></p>' +
    '<button type="button" class="btn btn-primary" onclick="doChangePassword()">Simpan password baru</button>');
}
async function doChangePassword() {
  var cur = $('pwCurrent'); var nw = $('pwNew'); var nw2 = $('pwNew2'); var tp = $('pwTotp'); var errEl = $('pwChangeErr');
  var fail = function (m) { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
  if (!cur || !cur.value) return fail('Isi password saat ini.');
  if (!nw || nw.value.length < 8) return fail('Password baru minimal 8 karakter.');
  if (nw.value !== (nw2 && nw2.value)) return fail('Password baru tidak sama dengan ulangannya.');
  try {
    await api('/admin/password/change', { method: 'POST', body: { currentPassword: cur.value, newPassword: nw.value, totp: tp ? tp.value : '' } });
    closeModal(); toast('Password admin berhasil diubah.');
  } catch (e) { fail(e.message || 'Gagal mengubah password.'); }
}
function openTotpDisable() {
  openModal('<h2>Nonaktifkan authenticator</h2>' +
    '<p>Setelah dinonaktifkan, login admin hanya memakai password. Pastikan kamu yakin.</p>' +
    '<label>Password admin<input id="totpOffPass" type="password" autocomplete="current-password"></label>' +
    (adminTotpEnabled ? '<label>Kode authenticator saat ini<input id="totpOffCode" type="text" inputmode="numeric" maxlength="6" placeholder="123456"></label>' : '') +
    '<p id="totpOffErr" class="err" hidden></p>' +
    '<button type="button" class="btn btn-primary" onclick="doTotpDisable()">Nonaktifkan</button>');
}
async function doTotpDisable() {
  var p = $('totpOffPass'); var c = $('totpOffCode'); var errEl = $('totpOffErr');
  try {
    await api('/admin/totp/disable', { method: 'POST', body: { password: p ? p.value : '', code: c ? c.value : '' } });
    closeModal(); adminTotpEnabled = false; toast('Authenticator dinonaktifkan.');
    render();
  } catch (e) { if (errEl) { errEl.textContent = e.message || 'Gagal menonaktifkan.'; errEl.hidden = false; } }
}

function isApproved(w) { if (!w) return false; var s = String(w.status || '').toLowerCase(); return s === 'approved' || s === 'verified' || s === 'active' || w.approved === 1 || w.approved === true || w.verified === 1; }
function isPending(w) { if (!w) return false; var s = String(w.status || '').toLowerCase(); return s === 'pending' || s === 'menunggu' || s === 'waiting'; }
function rejectReason(w) { return (w && (w.rejectReason || w.rejectionReason || w.reason)) || ''; }

function setTab(t) {
  var valid = false;
  for (var i = 0; i < ADMIN_TABS.length; i++) if (ADMIN_TABS[i][0] === t) valid = true;
  if (!valid) return;
  adminTab = t;
  try { sessionStorage.setItem(ADMIN_TAB_KEY, t); } catch (e) { /* abaikan */ }
  render();
}

// FITUR: lencana pesan belum dibaca (admin — total semua thread). Pakai
// loadThreads (lite) supaya tidak mengunduh ulang foto warga tiap render.
async function refreshUnread() {
  unreadAdminTotal = 0;
  try {
    var threads = await loadThreads();
    (threads || []).forEach(function (t) { unreadAdminTotal += Number(t.unreadAdmin) || 0; });
  } catch (e) {}
}

async function render() {
  // FITUR: Keamanan Admin — tanpa sesi login, tampilkan layar login dan
  // jangan memuat data admin apa pun.
  if (!adminAuthed) { renderLogin(); return; }
  // FITUR: Performa — tiga fetch independen dijalankan PARALEL; sebelumnya
  // berurutan sehingga satu klik menu menunggu 4-6 detik. Produk memakai
  // pola lite-dulu (loadProducts).
  var renderData = await Promise.all([loadSettings(), loadProducts(), refreshUnread(), loadWargaList()]);
  adminDeleteRequestCount = countDeleteRequests(renderData[3]);
  // FITUR: Kasir + Keuntungan — produk Admin kini dari endpoint wajib sesi;
  // bila sesi ditolak di tengah render, onUnauthorized sudah menampilkan
  // layar login — jangan timpa dengan isi tab.
  if (!adminAuthed) return;
  // Saklar saldo nonaktif: tab Top-up disembunyikan dan kasir kembali
  // ke tunai (pilihan Saldo warga tidak ditampilkan).
  if (adminTab === 'topup' && !isSaldoEnabled()) adminTab = 'beranda';
  if (kasirPay === 'saldo' && !isSaldoEnabled()) kasirPay = 'tunai';
  var ss = $('storeStatus');
  if (ss) { ss.textContent = isStoreOpen() ? 'Toko Buka' : 'Toko Tutup'; ss.classList.toggle('closed', !isStoreOpen()); }
  await refreshUnread();
  renderNav();
  var view = $('view');
  if (adminTab === 'beranda') await renderAdminHome(view);
  else if (adminTab === 'kasir') await renderAdminKasir(view);
  else if (adminTab === 'barang') renderAdminProducts(view);
  else if (adminTab === 'restok') renderAdminRestock(view);
  else if (adminTab === 'pesanan') await renderAdminOrders(view);
  else if (adminTab === 'warga') await renderAdminWarga(view);
  else if (adminTab === 'topup') await renderAdminTopup(view);
  else if (adminTab === 'keuntungan') await renderAdminProfit(view);
  else if (adminTab === 'chat') await renderAdminChat(view);
  // FITUR: Layar loading awal — sembunyikan splash hijau setelah render pertama.
  hideSplash();
  // FITUR: Live update tanpa refresh — catat snapshot data saat ini.
  // FITUR: Performa — snapshot produk memakai kunci murah (tanpa bytes gambar).
  lastLive.products = productsKey();
  lastLive.settings = JSON.stringify(settings);
  lastLive.unread = unreadAdminTotal;
}

// FITUR: Live update tanpa refresh — polling tiap 10 detik untuk data tab
// yang sedang dibuka. Hanya memperbarui tampilan bila data benar-benar
// berubah (banding JSON.stringify dengan snapshot terakhir); posisi scroll
// dijaga; input chat tidak disentuh (hanya kotak pesan yang diganti bila
// ada pesan baru); formulir yang sedang diisi tidak dibangun ulang.
// Tanpa WebSocket (server tidak mendukungnya).
function startLivePoll() {
  if (liveTimer) return;
  liveTimer = setInterval(pollLive, 10000);
}
async function pollLive() {
  if (!adminAuthed) return; // FITUR: Keamanan Admin — polling hanya setelah login
  // FITUR: Scan barcode kasir — jangan bangun ulang tampilan selama
  // overlay kamera terbuka (form barang/tab Kasir di bawahnya harus
  // utuh); siklus ini dilewati, polling berikut jalan lagi.
  if (scanOverlayOpen()) return;
  if (pollBusy) return; // FITUR: Performa — jangan tumpuk siklus polling bila siklus sebelumnya belum selesai
  pollBusy = true;
  try {
    // FITUR: Performa — settings + thread chat paralel (sebelumnya berurutan).
    var prefix = await Promise.all([
      api('/settings').catch(function () { return null; }),
      loadThreads().catch(function () { return []; }),
      // FITUR: Pengajuan hapus akun 2026-12-29 — badge tab Warga segar
      // di semua tab (daftar lite kecil, tanpa bytes foto).
      loadWargaList()
    ]);
    var delCount = countDeleteRequests(prefix[2]);
    if (delCount !== adminDeleteRequestCount) { adminDeleteRequestCount = delCount; renderNav(); }
    var ssLive = prefix[0];
    var threads = prefix[1] || [];
    // FITUR: Status toko live — poll /api/settings di SEMUA tab; bila
    // berubah, perbarui teks header tanpa refresh (dan saklar di Beranda
    // ikut diperbarui lewat kunci home di bawah, yang memakai settings
    // segar ini — sebelumnya kunci memakai settings basi dari render()).
    if (ssLive) {
      var ssKey = JSON.stringify(ssLive);
      if (ssKey !== lastLive.settings) {
        var wasSaldoEnabled = isSaldoEnabled();
        settings = ssLive;
        lastLive.settings = ssKey;
        if (isSaldoEnabled() !== wasSaldoEnabled) {
          if (adminTab === 'topup' && !isSaldoEnabled()) adminTab = 'beranda';
          if (kasirPay === 'saldo' && !isSaldoEnabled()) kasirPay = 'tunai';
          renderNav();
          if (!viewHasFormFocus()) { await render(); return; }
        }
        var ssEl = $('storeStatus');
        if (ssEl) { ssEl.textContent = isStoreOpen() ? 'Toko Buka' : 'Toko Tutup'; ssEl.classList.toggle('closed', !isStoreOpen()); }
      }
    }
    var un = 0;
    (threads || []).forEach(function (t) { un += Number(t.unreadAdmin) || 0; });
    if (un !== lastLive.unread) { unreadAdminTotal = un; lastLive.unread = un; renderNav(); }
    if (adminTab === 'beranda') {
      // FITUR: Performa — pesanan + top-up + warga paralel (sebelumnya berurutan).
      // FITUR: Stok menipis bisa diklik — produk ikut dimuat ulang supaya
      // jumlah + daftar stok menipis di Beranda terbarui tanpa refresh
      // (sebelumnya productsKey() di kunci memakai data produk lama).
      var homeData = await Promise.all([
        loadOrderList('/orders', ''),
        api('/topup/pending').catch(function () { return []; }),
        loadWargaList(),
        loadProducts()
      ]);
      var orders = homeData[0] || [];
      var topups = homeData[1] || [];
      var wargaList = homeData[2] || [];
      var key = JSON.stringify([ordersKey(orders), topupsKey(topups), wargaKey(wargaList), productsKey(), settings]);
      if (key !== lastLive.home) {
        lastLive.home = key;
        if (viewHasFormFocus()) return; // jangan hapus isian ongkir yang sedang diketik
        await preserveScroll(function () { return renderAdminHome($('view')); });
      }
    } else if (adminTab === 'barang') {
      await loadProducts();
      if (productsKey() !== lastLive.products) {
        lastLive.products = productsKey();
        if (productEditId) return; // sedang ubah barang — jangan bangun ulang form
        if (loadProductDraft()) return; // draft form barang belum disimpan — jangan timpa isian/pratinjau
        if (viewHasFormFocus()) return;
        await preserveScroll(function () { renderAdminProducts($('view')); });
      }
    } else if (adminTab === 'restok') {
      // FITUR: Menu Restok — daftar segar lewat polling, tetapi isian
      // "tambah berapa" hidup di state (restockInputs) jadi tidak
      // hilang; saat sedang mengetik di kotak isian/cari, render ulang
      // dilewati siklus ini (kunci tidak diperbarui, dicoba lagi
      // polling berikut) supaya fokus/kursor tidak terlempar.
      await loadProducts();
      if (productsKey() !== lastLive.products) {
        if (viewHasFormFocus()) return;
        lastLive.products = productsKey();
        renderNav(); // badge Restok mengikuti jumlah terbaru
        await preserveScroll(function () { renderAdminRestock($('view')); });
      }
    } else if (adminTab === 'pesanan') {
      var q = '';
      if (adminOrderFilter.date) q += (q ? '&' : '?') + 'date=' + encodeURIComponent(adminOrderFilter.date);
      if (adminOrderFilter.slot) q += (q ? '&' : '?') + 'slot=' + encodeURIComponent(adminOrderFilter.slot);
      var ords = await loadOrderList('/orders', q);
      var ok = ordersKey(ords);
      if (ok !== lastLive.orders) {
        lastLive.orders = ok;
        await preserveScroll(function () { return renderAdminOrders($('view')); });
      }
    } else if (adminTab === 'warga') {
      var wl = await loadWargaList();
      var wk = wargaKey(wl);
      if (wk !== lastLive.warga) {
        lastLive.warga = wk;
        await preserveScroll(function () { return renderAdminWarga($('view')); });
      }
    } else if (adminTab === 'topup') {
      var tp = await api('/topup/pending');
      var tk = topupsKey(tp);
      if (tk !== lastLive.topups) {
        lastLive.topups = tk;
        await preserveScroll(function () { return renderAdminTopup($('view')); });
      }
    } else if (adminTab === 'chat') {
      if (adminChatWargaId) {
        var d = await loadChat(adminChatWargaId);
        var key2 = (d.messages || []).map(function (m) { return m.id; }).join(',');
        if (key2 !== lastAdminChatKey) {
          lastAdminChatKey = key2;
          var box = $('chatBox');
          if (box) {
            var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
            box.innerHTML = chatBubblesHtml(d.messages || [], 'admin') || '<p class="muted">Belum ada pesan.</p>';
            if (nearBottom) box.scrollTop = box.scrollHeight;
          }
        }
      } else {
        var th = threadsKey(threads);
        if (th !== lastLive.threads) {
          lastLive.threads = th;
          await preserveScroll(function () { return renderAdminChat($('view')); });
        }
      }
    }
  } catch (e) { /* polling gagal sesaat — coba lagi 10 detik berikut */ }
  finally { pollBusy = false; }
}

function renderNav() {
  var nav = $('bottomNav'); if (!nav) return;
  nav.innerHTML = ADMIN_TABS.filter(function (t) { return t[0] !== 'topup' || isSaldoEnabled(); }).map(function (t) {
    var badge = '';
    if (t[0] === 'chat' && unreadAdminTotal > 0) badge = '<span class="badge">' + unreadAdminTotal + '</span>';
    if (t[0] === 'warga' && adminDeleteRequestCount > 0) badge = '<span class="badge">' + adminDeleteRequestCount + '</span>';
    // FITUR: Menu Restok — badge angka = jumlah barang perlu restok
    // (stok 0-1) dari data produk yang sudah dimuat.
    if (t[0] === 'restok') {
      var restockCount = lowStockProducts().length;
      if (restockCount > 0) badge = '<span class="badge">' + restockCount + '</span>';
    }
    return '<button type="button" class="' + (adminTab === t[0] ? 'active' : '') + '" onclick="setTab(\'' + t[0] + '\')">' + badge + esc(t[1]) + '</button>';
  }).join('');
  // FITUR: Menu Restok — 9 tab membuat nav bisa digeser horizontal;
  // pastikan tab aktif terlihat (geser nav-nya saja, bukan halaman).
  var activeBtn = nav.querySelector('button.active');
  if (activeBtn) {
    var target = activeBtn.offsetLeft - (nav.clientWidth - activeBtn.offsetWidth) / 2;
    nav.scrollLeft = Math.max(0, target);
  }
}

// FITUR: Stok menipis bisa diklik 2026-12-21 — ambang menurut pemilik:
// sisa 0 sampai 1 saja (stok ≤ 1, termasuk barang tersembunyi;
// menggantikan ambang lama ≤ 5 pada kartu Beranda),
// urut stok paling sedikit lalu nama. Data dari products yang sudah
// dimuat klien (endpoint Admin products lite), tanpa endpoint baru.
function lowStockProducts() {
  return products.filter(function (p) { return Number(p.stock || 0) <= 1; })
    .sort(function (a, b) {
      var d = Number(a.stock || 0) - Number(b.stock || 0);
      if (d) return d;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
}
// FITUR: Menu Restok 2026-12-31 — kartu stok menipis di Beranda kini
// membuka menu Restok (jauh lebih cepat daripada edit satu-satu:
// daftar stok 0-1, isi "tambah berapa" per barang, simpan semua
// sekaligus, plus daftar belanja untuk dibawa ke grosir).
function openLowStock() { setTab('restok'); }
function filteredRestockProducts() {
  var list = lowStockProducts();
  var query = String(restockSearch || '').trim().toLowerCase();
  if (!query) return list;
  var terms = query.split(/\s+/);
  return list.filter(function (p) {
    var haystack = [p.name || '', p.category || '', p.barcode || ''].join(' ').toLowerCase();
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  });
}
// Ringkasan isian yang valid (bilangan bulat positif) untuk label
// tombol simpan; isian tidak valid dihitung terpisah supaya Admin
// tahu ada yang harus dibetulkan sebelum simpan.
function restockSummary() {
  var items = 0, pcs = 0, invalid = 0;
  Object.keys(restockInputs).forEach(function (id) {
    var raw = String(restockInputs[id] == null ? '' : restockInputs[id]).trim();
    if (!raw) return;
    var n = Number(raw);
    if (Number.isInteger(n) && n > 0) { items++; pcs += n; }
    else invalid++;
  });
  return { items: items, pcs: pcs, invalid: invalid };
}
function restockSaveLabel() {
  var s = restockSummary();
  if (!s.items && !s.invalid) return 'Simpan semua restok';
  return 'Simpan semua restok (' + s.items + ' barang · ' + s.pcs + ' pcs' +
    (s.invalid ? ' · ' + s.invalid + ' isian tidak valid' : '') + ')';
}
function updateRestockSaveButton() {
  var btn = $('restockSaveBtn');
  if (btn) btn.textContent = restockSaving ? 'Menyimpan…' : restockSaveLabel();
}
function restockInputChanged(id, el) {
  restockInputs[id] = el.value;
  updateRestockSaveButton();
}
// Tombol cepat +5/+10/+20: menambah kotak isian barang itu.
function restockQuickAdd(id, amount) {
  var current = Number(String(restockInputs[id] == null ? '' : restockInputs[id]).trim());
  if (!Number.isInteger(current) || current < 0) current = 0;
  restockInputs[id] = String(current + amount);
  var input = $('restockQty-' + id);
  if (input) input.value = restockInputs[id];
  updateRestockSaveButton();
}
function restockListHtml() {
  var list = filteredRestockProducts();
  if (!list.length) {
    return '<div class="card"><p>' + (String(restockSearch || '').trim()
      ? 'Tidak ada barang perlu restok yang cocok.'
      : 'Tidak ada barang yang perlu direstok. Stok semua barang di atas 1.') + '</p></div>';
  }
  return list.map(function (p) {
    var img = photoSrc(p.imageHash, p.image);
    var hidden = (p.visible === 0 || p.visible === false);
    var value = restockInputs[p.id] == null ? '' : restockInputs[p.id];
    return '<div class="card restock-item">' +
      (img
        ? '<img class="low-stock-thumb" src="' + esc(img) + '" alt="" loading="lazy">'
        : '<span class="low-stock-thumb low-stock-thumb-empty">' + esc(String(p.name || '?').trim().charAt(0).toUpperCase() || '?') + '</span>') +
      '<div class="restock-info"><b>' + esc(p.name) + '</b>' +
      (hidden ? ' <span class="status-pill">Disembunyikan</span>' : '') +
      '<br><span class="low-stock-stock">Sisa ' + esc(p.stock) + '</span>' +
      ' <span class="muted">· ' + fmtRp(p.price) + (p.category ? ' · ' + esc(p.category) : '') + '</span>' +
      '<div class="restock-controls">' +
      '<input id="restockQty-' + p.id + '" class="restock-qty" type="number" inputmode="numeric" min="1" step="1" placeholder="Tambah" value="' + esc(value) + '" oninput="restockInputChanged(' + p.id + ', this)" aria-label="Tambah stok ' + esc(p.name) + '">' +
      '<button type="button" class="btn btn-secondary btn-small restock-quick" onclick="restockQuickAdd(' + p.id + ',5)">+5</button>' +
      '<button type="button" class="btn btn-secondary btn-small restock-quick" onclick="restockQuickAdd(' + p.id + ',10)">+10</button>' +
      '<button type="button" class="btn btn-secondary btn-small restock-quick" onclick="restockQuickAdd(' + p.id + ',20)">+20</button>' +
      '</div></div></div>';
  }).join('');
}
function updateRestockList() {
  var list = $('restockList');
  if (list) list.innerHTML = restockListHtml();
  var count = $('restockSearchCount');
  if (count) count.textContent = filteredRestockProducts().length + ' barang';
  var clear = $('restockSearchClear');
  if (clear) clear.hidden = !restockSearch;
}
function restockSearchInput(el) {
  restockSearch = el.value;
  updateRestockList();
}
function clearRestockSearch() {
  restockSearch = '';
  var input = $('restockSearch');
  if (input) { input.value = ''; input.focus(); }
  updateRestockList();
}
function renderAdminRestock(view) {
  var all = lowStockProducts();
  // Isian barang yang sudah tidak perlu restok (mis. baru direstok /
  // stoknya naik) dibuang supaya tidak ikut tersimpan diam-diam;
  // pencarian tidak membuang isian barang yang sedang tersaring.
  var validIds = {};
  all.forEach(function (p) { validIds[p.id] = true; });
  Object.keys(restockInputs).forEach(function (id) {
    if (!validIds[id]) delete restockInputs[id];
  });
  view.innerHTML = '<h1>Restok</h1>' +
    '<p class="muted"><b>' + all.length + ' barang</b> perlu direstok (stok 0–1, yang kosong paling atas). Isi jumlah tambahan tiap barang, lalu simpan semua sekaligus.</p>' +
    '<div class="product-search-row">' +
    '<input id="restockSearch" type="search" placeholder="Cari barang…" value="' + esc(restockSearch) + '" oninput="restockSearchInput(this)" aria-label="Cari barang perlu restok">' +
    '<button type="button" id="restockSearchClear" class="btn btn-secondary product-search-clear" onclick="clearRestockSearch()" aria-label="Hapus pencarian"' + (restockSearch ? '' : ' hidden') + '>×</button></div>' +
    '<p id="restockSearchCount" class="muted product-search-count">' + filteredRestockProducts().length + ' barang</p>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="openShoppingList()">Daftar belanja</button>' +
    '<div id="restockList">' + restockListHtml() + '</div>' +
    '<button type="button" id="restockSaveBtn" class="btn btn-block restock-save" onclick="saveRestock()">' + esc(restockSaveLabel()) + '</button>';
}
async function saveRestock() {
  if (restockSaving) return;
  var items = [];
  var invalid = 0;
  Object.keys(restockInputs).forEach(function (id) {
    var raw = String(restockInputs[id] == null ? '' : restockInputs[id]).trim();
    if (!raw) return;
    var n = Number(raw);
    if (Number.isInteger(n) && n > 0) items.push({ productId: Number(id), qty: n });
    else invalid++;
  });
  if (invalid) { toast('Ada ' + invalid + ' isian jumlah yang tidak valid. Isi bilangan bulat positif, atau kosongkan.', false); return; }
  if (!items.length) { toast('Isi dulu jumlah tambahan minimal satu barang.', false); return; }
  restockSaving = true;
  updateRestockSaveButton();
  try {
    var result = await api('/admin/restock', { method: 'POST', body: { items: items } });
    restockInputs = {};
    toast('Restok tersimpan: ' + result.totalItems + ' barang, total ' + result.totalQty + ' pcs.');
    await loadProducts();
    renderNav();
    renderAdminRestock($('view'));
  } catch (e) {
    toast('Gagal menyimpan restok: ' + (e.message || e), false);
  } finally {
    restockSaving = false;
    updateRestockSaveButton();
  }
}
// Daftar belanja teks dari daftar perlu restok (semua, bukan hanya
// hasil pencarian), dikelompokkan per kategori; jumlah beli mengikuti
// isian kotak tambah stok bila sudah diisi valid.
function shoppingListText() {
  var list = lowStockProducts();
  var groups = [];
  var byCategory = {};
  list.forEach(function (p) {
    var cat = String(p.category || '').trim() || 'Lainnya';
    if (!byCategory[cat]) { byCategory[cat] = []; groups.push(cat); }
    byCategory[cat].push(p);
  });
  groups.sort(function (a, b) {
    if (a === 'Lainnya') return 1;
    if (b === 'Lainnya') return -1;
    return a.localeCompare(b);
  });
  var lines = ['Daftar belanja tokoku', ''];
  if (!list.length) lines.push('Tidak ada barang yang perlu direstok.');
  groups.forEach(function (cat) {
    lines.push(cat);
    byCategory[cat].forEach(function (p) {
      var raw = String(restockInputs[p.id] == null ? '' : restockInputs[p.id]).trim();
      var n = Number(raw);
      var buy = (raw && Number.isInteger(n) && n > 0) ? String(n) : '___';
      lines.push('- ' + p.name + ' — sisa ' + p.stock + ' — beli: ' + buy);
    });
    lines.push('');
  });
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}
function openShoppingList() {
  openModal('<h2>Daftar belanja</h2>' +
    '<p class="muted">Salin untuk dikirim/dibawa, atau cetak. Jumlah beli mengikuti isian tambah stok yang sudah diisi.</p>' +
    '<textarea id="shoppingListText" class="shopping-list-text" rows="14" readonly>' + esc(shoppingListText()) + '</textarea>' +
    '<button type="button" class="btn btn-block" onclick="copyShoppingList()">Salin daftar belanja</button>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="printShoppingList()">Cetak daftar belanja</button>');
}
async function copyShoppingList() {
  var el = $('shoppingListText');
  var text = el ? el.value : shoppingListText();
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (el) {
      el.focus(); el.select();
      if (!document.execCommand('copy')) throw new Error('salin manual');
    } else {
      throw new Error('salin manual');
    }
    toast('Daftar belanja tersalin.');
  } catch (e) {
    // Fallback: teks tetap tampil terpilih supaya bisa disalin manual.
    if (el) { el.focus(); el.select(); }
    toast('Salin otomatis gagal — teks sudah dipilih, salin manual ya.', false);
  }
}
function printShoppingList() {
  var el = $('shoppingListText');
  var text = el ? el.value : shoppingListText();
  var html = '<!doctype html><html lang="id"><head><meta charset="utf-8">' +
    '<title>Daftar belanja tokoku</title>' +
    '<style>body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#111}pre{font:inherit;white-space:pre-wrap;line-height:1.6}</style>' +
    '</head><body><pre>' + esc(text) + '</pre>' +
    '<script>window.onload=function(){window.print();};<\/script></body></html>';
  var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  var win = window.open(url, '_blank');
  if (!win) toast('Jendela cetak diblokir browser. Izinkan pop-up, atau pakai tombol Salin.', false);
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
}

// FITUR: Beranda admin — antrean, ongkir, gratis ongkir saldo, toko buka/tutup
async function renderAdminHome(view) {
  var orders = [], topups = [], wargaList = [];
  // FITUR: Performa — tiga fetch independen paralel (sebelumnya berurutan).
  var homeData = await Promise.all([
    loadOrderList('/orders', ''),
    api('/topup/pending').catch(function () { return []; }),
    loadWargaList(),
    // FITUR: Aplikasi Kasir terpisah — status PIN kasir untuk kartu
    // Keamanan (gagal jaringan: pertahankan status terakhir).
    api('/admin/kasir/pin/status').catch(function () { return null; })
  ]);
  orders = homeData[0] || [];
  topups = homeData[1] || [];
  wargaList = homeData[2] || [];
  if (homeData[3]) kasirPinSet = !!homeData[3].pinSet;
  if (!Array.isArray(orders)) orders = [];
  if (!Array.isArray(topups)) topups = [];
  if (!Array.isArray(wargaList)) wargaList = [];
  // FITUR: Performa — kunci home memakai kunci murah (tanpa bytes gambar).
  lastLive.home = JSON.stringify([ordersKey(orders), topupsKey(topups), wargaKey(wargaList), productsKey(), settings]);
  var newOrders = orders.filter(function (o) { return orderStatusRaw(o.status) === 'baru'; }).length;
  var pendingWarga = wargaList.filter(function (w) { return isPending(w); }).length;
  var lowStock = lowStockProducts().length;
  // FITUR: Menu Restok 2026-12-31 — kartu stok menipis membuka menu
  // Restok (daftar + tambah stok cepat + daftar belanja), menggantikan
  // sub-tampilan daftar lama yang mengharuskan edit satu-satu.
  view.innerHTML = '<h1>Beranda Admin</h1>' +
    '<div class="grid-2">' +
    '<div class="card"><b style="font-size:24px">' + newOrders + '</b><br>Pesanan baru</div>' +
    (isSaldoEnabled() ? '<div class="card"><b style="font-size:24px">' + topups.length + '</b><br>Top-up menunggu</div>' : '') +
    '<div class="card"><b style="font-size:24px">' + pendingWarga + '</b><br>Verifikasi menunggu</div>' +
    '<button type="button" class="card stat-card" onclick="openLowStock()"><b style="font-size:24px">' + lowStock + '</b><br>Stok menipis (≤ 1)<br><span class="stat-card-hint">Restok sekarang ›</span></button></div>' +
    // FITUR: Saklar saldo warga 2026-12-31 — Admin bisa menonaktifkan
    // sementara fitur saldo tanpa menghapus saldo lama. Saat nonaktif:
    // menu Saldo/top-up/bayar saldo hilang dan ditolak server, harga
    // spesial tetap tampil ke warga sebagai penarik minat ("segera"),
    // checkout/kasir memakai harga normal tunai/QRIS.
    '<div class="card"><h2>Fitur saldo warga</h2>' +
    '<div class="switch-row"><span>Status: <b>' + (isSaldoEnabled() ? 'Aktif' : 'Nonaktif') + '</b></span>' +
    '<label class="switch"><input type="checkbox" ' + (isSaldoEnabled() ? 'checked' : '') + ' onchange="toggleSaldoEnabled(this.checked)"><span class="slider"></span></label></div>' +
    '<p class="muted">' + (isSaldoEnabled()
      ? 'Warga bisa top-up dan membayar pakai saldo dengan harga spesial.'
      : 'Menu Saldo, top-up, dan bayar pakai saldo dimatikan. Harga spesial tetap tampil di etalase warga sebagai penarik minat, tetapi belanja dibayar tunai/QRIS dengan harga normal. Saldo lama tersimpan dan kembali utuh saat fitur diaktifkan lagi.') + '</p></div>' +
    '<div class="card"><h2>Ongkir antar ke rumah</h2>' +
    '<label>Nominal ongkir (Rp)</label><input id="feeInput" type="number" min="0" step="500" value="' + Number(settings.deliveryFee || 0) + '">' +
    '<button type="button" class="btn btn-block" onclick="saveDeliveryFee()">Simpan ongkir</button>' +
    (isSaldoEnabled() ? '<div class="switch-row"><span>Gratis ongkir bila bayar pakai saldo</span><label class="switch"><input type="checkbox" ' + (settings.freeShippingBalance ? 'checked' : '') + ' onchange="toggleFreeShipping(this.checked)"><span class="slider"></span></label></div>' : '') +
    '<div class="switch-row"><span>Toko Buka / Tutup</span><label class="switch"><input type="checkbox" ' + (isStoreOpen() ? 'checked' : '') + ' onchange="toggleStoreOpen(this.checked)"><span class="slider"></span></label></div>' +
    '<p class="muted">Saat ini: <b>' + (isStoreOpen() ? 'Buka' : 'Tutup') + '</b>' +
    (isSaldoEnabled() ? ' · Gratis ongkir saldo: <b>' + (settings.freeShippingBalance ? 'Aktif' : 'Mati') + '</b>' : '') + '</p></div>' +
    // FITUR: Aturan saldo 2026-12-21 — minimal top-up + masa berlaku
    // harga spesial, diatur Admin di sini. 0 = aturan itu nonaktif.
    // Mengubah masa berlaku hanya memengaruhi top-up berikutnya.
    (isSaldoEnabled() ? '<div class="card"><h2>Aturan saldo</h2>' +
    '<label>Minimal top-up (Rp)</label><input id="minTopupInput" type="number" min="0" step="1000" value="' + Number(settings.minTopup != null ? settings.minTopup : 50000) + '">' +
    '<label>Masa berlaku harga spesial (hari)</label><input id="specialDaysInput" type="number" min="0" step="1" value="' + Number(settings.specialPriceDays != null ? settings.specialPriceDays : 30) + '">' +
    '<p class="muted">Harga spesial bayar saldo berlaku selama masa ini sejak top-up disetujui, selama saldo spesial warga menutup total belanja. Isi 0 untuk menonaktifkan aturan (tanpa minimal / harga spesial selalu berlaku). Mengubah masa berlaku hanya memengaruhi top-up berikutnya.</p>' +
    '<button type="button" class="btn btn-block" onclick="saveSaldoRules()">Simpan aturan saldo</button></div>' : '') +
    '<div class="card"><h2>Keamanan Admin</h2>' +
    '<p>Authenticator: <b>' + (adminTotpEnabled ? 'Aktif' : 'Belum aktif') + '</b></p>' +
    '<p class="muted">' + (adminTotpEnabled ? 'Login admin wajib memasukkan kode 6 digit dari aplikasi authenticator.' : 'Aktifkan authenticator supaya login admin memakai kode 6 digit dari aplikasi authenticator (Google Authenticator, Authy, atau 2FAS).') + '</p>' +
    (adminTotpEnabled
      ? '<button type="button" class="btn btn-secondary btn-block" onclick="openTotpDisable()">Nonaktifkan authenticator</button>'
      : '<button type="button" class="btn btn-secondary btn-block" onclick="openTotpSetup()">Aktifkan authenticator</button>') +
    '<button type="button" class="btn btn-secondary btn-block" onclick="openChangePassword()">Ubah password admin</button>' +
    // FITUR: Login sidik jari Admin 2026-12-20 — status + daftar/hapus
    // passkey. Daftar hanya bisa dari sini (sudah login); sesudah terdaftar
    // masuk Admin cukup sidik jari, password + authenticator jadi cadangan.
    '<p>Sidik jari: <b>' + (adminPasskeyEnabled ? 'Terdaftar' : 'Belum terdaftar') + '</b></p>' +
    (passkeySupported()
      ? '<p class="muted">' + (adminPasskeyEnabled
          ? 'Masuk Admin bisa cukup pakai sidik jari HP ini, tanpa isi password. Password + authenticator tetap bisa dipakai sebagai cadangan.'
          : 'Daftarkan sidik jari HP ini supaya berikutnya masuk Admin cukup sidik jari, tanpa isi password.') + '</p>' +
        '<button type="button" class="btn btn-secondary btn-block" onclick="registerPasskey()">Daftarkan sidik jari</button>' +
        (adminPasskeyEnabled
          ? '<button type="button" class="btn btn-secondary btn-block" onclick="openPasskeyRemove()">Hapus sidik jari</button>'
          : '')
      : '<p class="muted">Browser ini tidak mendukung sidik jari. Buka Admin dari Chrome di HP untuk mendaftarkan sidik jari.</p>') +
    // FITUR: Aplikasi Kasir terpisah 2026-12-20 — PIN kasir untuk pegawai:
    // masuk aplikasi kasir (/kasir) hanya bisa menu kasir, tidak bisa
    // keuntungan/saldo/pesanan/pengaturan/chat. Sidik jari perangkat
    // kasir didaftarkan dari aplikasi kasir setelah masuk pakai PIN.
    '<p>PIN Kasir: <b>' + (kasirPinSet ? 'Aktif' : 'Belum diatur') + '</b></p>' +
    '<p class="muted">' + (kasirPinSet
      ? 'Pegawai bisa masuk aplikasi kasir (alamat /kasir) pakai PIN ini, hanya untuk menu kasir. Setelah masuk pertama kali, sidik jari perangkat kasir bisa didaftarkan di sana.'
      : 'Atur PIN kasir supaya pegawai bisa masuk aplikasi kasir (alamat /kasir) hanya untuk menu kasir, tanpa akses Admin.') + '</p>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="openKasirPin()">' + (kasirPinSet ? 'Ganti PIN kasir' : 'Atur PIN kasir') + '</button>' +
    (kasirPinSet
      ? '<button type="button" class="btn btn-secondary btn-block" onclick="openKasirPinDisable()">Nonaktifkan login kasir</button>'
      : '') +
    '<button type="button" class="btn btn-secondary btn-block" onclick="doAdminLogout()">Keluar</button></div>';
}
async function saveSettingsPatch(patch) {
  try { var s = await api('/settings', { method: 'POST', body: patch }); if (s) settings = s; toast('Pengaturan tersimpan.'); render(); }
  catch (err) { toast('Gagal menyimpan pengaturan: ' + err.message, false); }
}
async function saveDeliveryFee() { var v = Number(($('feeInput') || {}).value); if (isNaN(v) || v < 0) { toast('Nominal ongkir tidak valid.', false); return; } await saveSettingsPatch({ deliveryFee: v }); }
async function saveSaldoRules() {
  var minTopup = Number(($('minTopupInput') || {}).value);
  var days = Number(($('specialDaysInput') || {}).value);
  if (isNaN(minTopup) || minTopup < 0) { toast('Minimal top-up tidak valid.', false); return; }
  if (isNaN(days) || days < 0) { toast('Masa berlaku harga spesial tidak valid.', false); return; }
  await saveSettingsPatch({ minTopup: Math.trunc(minTopup), specialPriceDays: Math.trunc(days) });
}
async function toggleFreeShipping(on) { await saveSettingsPatch({ freeShippingBalance: !!on }); }
async function toggleSaldoEnabled(on) {
  try {
    var s = await api('/settings', { method: 'POST', body: { saldoEnabled: on ? 1 : 0 } });
    if (s) settings = s;
    if (!on && kasirPay === 'saldo') kasirPay = 'tunai';
    toast(on ? 'Fitur saldo warga diaktifkan.' : 'Fitur saldo warga dinonaktifkan. Saldo lama tetap tersimpan.');
    render();
  } catch (err) { toast('Gagal mengubah fitur saldo: ' + err.message, false); render(); }
}
async function toggleStoreOpen(on) { await saveSettingsPatch({ storeOpen: on ? 1 : 0 }); }

// FITUR: Barang admin — +Barang (foto + pratinjau, harga spesial saldo), ubah/sembunyikan
// FITUR: Pencarian barang Admin — saring daftar yang sudah dimuat di klien
// berdasarkan nama, kategori, atau barcode (sebagian kata, tidak peka
// huruf besar/kecil). Barang tersembunyi tetap ikut. Filter ini hanya
// tampilan daftar; form +Barang/ubah dan draft tidak terpengaruh.
function filteredAdminProducts() {
  var query = String(adminProductSearch || '').trim().toLowerCase();
  if (!query) return products.slice();
  var terms = query.split(/\s+/);
  return products.filter(function (p) {
    var haystack = [p.name || '', p.category || '', p.barcode || ''].join(' ').toLowerCase();
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  });
}
function adminProductListHtml() {
  var filtered = filteredAdminProducts();
  if (!filtered.length) {
    return '<div class="card"><p>Tidak ada barang yang cocok.</p></div>';
  }
  return filtered.map(function (p) {
    return '<div class="card"><div class="row-between"><b>' + esc(p.name) + '</b><span class="status-pill">' + (p.visible === 0 || p.visible === false ? 'Disembunyikan' : 'Tampil') + '</span></div>' +
      '<p>' + fmtRp(p.price) + (p.specialPrice ? ' · Harga saldo: ' + fmtRp(p.specialPrice) : '') +
      // FITUR: Kasir + Keuntungan — harga modal tampil di daftar Admin
      // (atau penanda belum diisi supaya gampang dilengkapi).
      ' · Modal: ' + (p.costPrice != null ? fmtRp(p.costPrice) : '<b>belum diisi</b>') +
      ' · Stok: ' + esc(p.stock) + (p.category ? ' · ' + esc(p.category) : '') +
      // FITUR: Scan barcode kasir — barcode tampil kecil di daftar
      // Admin bila sudah diisi (penanda barang bisa di-scan di kasir).
      (p.barcode ? '<br><span class="muted">Barcode: ' + esc(p.barcode) + '</span>' : '') + '</p>' +
      '<div class="row"><button type="button" class="btn btn-secondary btn-small" onclick="editProduct(' + p.id + ')">Ubah</button>' +
      '<button type="button" class="btn btn-secondary btn-small" onclick="toggleProductVisible(' + p.id + ',' + (p.visible === 0 || p.visible === false ? 1 : 0) + ')">' + (p.visible === 0 || p.visible === false ? 'Tampilkan' : 'Sembunyikan') + '</button>' +
      // FITUR: Hapus barang permanen 2026-12-22 — tombol Hapus merah,
      // beda jelas dari Sembunyikan; selalu lewat modal konfirmasi.
      '<button type="button" class="btn btn-danger btn-small" onclick="confirmDeleteProduct(' + p.id + ')">Hapus</button></div></div>';
  }).join('');
}
function updateAdminProductList() {
  var list = $('productList');
  if (list) list.innerHTML = adminProductListHtml();
  var count = $('productSearchCount');
  if (count) count.textContent = filteredAdminProducts().length + ' barang';
  var clear = $('adminProductSearchClear');
  if (clear) clear.hidden = !adminProductSearch;
}
function adminProductSearchInput(el) {
  adminProductSearch = el.value;
  updateAdminProductList();
}
function clearAdminProductSearch() {
  adminProductSearch = '';
  var input = $('adminProductSearch');
  if (input) {
    input.value = '';
    input.focus();
  }
  updateAdminProductList();
}
function renderAdminProducts(view) {
  // PERBAIKAN draft form barang: pulihkan draft persisten (mis. setelah
  // halaman dimuat ulang Android seusai kamera) sebelum menentukan judul
  // dan isi form. Draft adalah sumber kebenaran isian yang belum disimpan.
  var draft = loadProductDraft();
  if (draft) {
    productEditId = draft.productEditId || null;
    pendingProductImage = draft.image || null;
  }
  var formTitle = productEditId ? 'Ubah Barang' : '+Barang';
  view.innerHTML = '<h1>Barang</h1><div class="card"><h2>' + formTitle + '</h2><form onsubmit="submitProduct(event)">' +
    '<label>Nama barang</label><input id="prodName" required oninput="saveProductDraft()">' +
    '<label>Harga (Rp)</label><input id="prodPrice" type="number" min="0" required oninput="saveProductDraft()">' +
    '<label>Harga spesial bayar pakai saldo (Rp, opsional)</label><input id="prodSpecial" type="number" min="0" placeholder="Kosongkan bila sama dengan harga normal" oninput="saveProductDraft()">' +
    // FITUR: Kasir + Keuntungan — harga modal untuk hitungan keuntungan;
    // boleh kosong (keuntungan barang itu dilaporkan belum terhitung).
    '<label>Harga modal (Rp, opsional)</label><input id="prodCost" type="number" min="0" placeholder="Harga beli dari supplier, untuk hitung keuntungan" oninput="saveProductDraft()">' +
    '<label>Stok</label><input id="prodStock" type="number" min="0" required oninput="saveProductDraft()">' +
    '<label>Kategori</label><input id="prodCategory" placeholder="cth. Sembako" oninput="saveProductDraft()">' +
    // FITUR: Scan barcode kasir 2026-12-20 — barcode kemasan opsional,
    // diisi sekali (scan tombol di sampingnya atau ketik) supaya kasir
    // bisa scan barang ini; harus unik antar barang (dicek server).
    '<label>Barcode (opsional)</label>' +
    '<div class="barcode-row"><input id="prodBarcode" placeholder="Scan atau ketik barcode kemasan" oninput="saveProductDraft()">' +
    '<button type="button" class="btn btn-secondary" onclick="scanProductBarcode()">Scan</button></div>' +
    '<p class="muted" style="margin:6px 0 0">Isi sekali dengan scan kemasan barang; sesudah itu kasir bisa scan barang ini. Kosongkan bila tidak ada barcode.</p>' +
    // FITUR: Ambil foto kamera 2026-12-20 — dua tombol foto barang:
    // "Ambil foto" membuka kamera HP langsung (capture environment),
    // "Pilih dari galeri" file picker biasa seperti sebelumnya.
    // Keduanya masuk onProductImageChange yang sama (downscale +
    // pratinjau), berlaku untuk +Barang maupun ubah barang.
    '<label>Foto barang</label>' +
    '<div class="photo-actions">' +
    '<label class="btn photo-btn" onclick="saveProductDraft()">📷 Ambil foto<input id="prodPhotoCamera" type="file" accept="image/*" capture="environment" hidden onchange="onProductImageChange(this)"></label>' +
    '<label class="btn btn-secondary photo-btn" onclick="saveProductDraft()">Pilih dari galeri<input id="prodPhotoGallery" type="file" accept="image/*" hidden onchange="onProductImageChange(this)"></label>' +
    '</div>' +
    '<div id="prodPreview" class="img-preview"></div>' +
    '<button type="submit" class="btn btn-block">Simpan</button>' +
    (productEditId ? '<button type="button" class="btn btn-secondary btn-block" onclick="cancelProductEdit()">Batal ubah</button>' : '') +
    '</form></div>' +
    // FITUR: Pencarian barang Admin — kotak cari di atas daftar (di bawah
    // form), hasil + jumlah diperbarui langsung tanpa render ulang tab.
    '<div class="card product-search-card"><h2>Daftar Barang</h2>' +
    '<div class="product-search-row">' +
    '<input id="adminProductSearch" type="search" placeholder="Cari barang…" value="' + esc(adminProductSearch) + '" oninput="adminProductSearchInput(this)" autocomplete="off">' +
    '<button id="adminProductSearchClear" type="button" class="btn btn-secondary product-search-clear" aria-label="Hapus pencarian" title="Hapus pencarian" onclick="clearAdminProductSearch()"' + (adminProductSearch ? '' : ' hidden') + '>×</button>' +
    '</div>' +
    '<p id="productSearchCount" class="muted product-search-count">' + filteredAdminProducts().length + ' barang</p></div>' +
    '<div id="productList">' + adminProductListHtml() + '</div>';
  if (draft) {
    $('prodName').value = draft.name;
    $('prodPrice').value = draft.price;
    $('prodSpecial').value = draft.specialPrice;
    $('prodCost').value = draft.costPrice;
    $('prodStock').value = draft.stock;
    $('prodCategory').value = draft.category;
    $('prodBarcode').value = draft.barcode;
    if (draft.image) {
      $('prodPreview').innerHTML = '<img src="' + esc(draft.image) + '" alt="Pratinjau foto barang">';
    } else if (productEditId) {
      var draftProduct = findProduct(productEditId);
      var draftPvImg = draftProduct ? photoSrc(draftProduct.imageHash, draftProduct.image) : '';
      if (draftPvImg) $('prodPreview').innerHTML = '<img src="' + esc(draftPvImg) + '" alt="Foto barang">';
    }
  } else if (productEditId) {
    var p = findProduct(productEditId);
    if (p) { $('prodName').value = p.name || ''; $('prodPrice').value = p.price || 0; $('prodSpecial').value = p.specialPrice || ''; $('prodCost').value = (p.costPrice != null ? p.costPrice : ''); $('prodStock').value = p.stock || 0; $('prodCategory').value = p.category || ''; $('prodBarcode').value = p.barcode || ''; var pvImg = photoSrc(p.imageHash, p.image); if (pvImg) $('prodPreview').innerHTML = '<img src="' + esc(pvImg) + '" alt="Foto barang">'; }
  }
}
function onProductImageChange(input) {
  var f = input.files && input.files[0]; if (!f) return;
  saveProductDraft();
  // FITUR: Foto diperkecil sebelum dikirim — lihat readImageFile.
  readImageFile(f, 1000, 0.85, function (dataUrl) {
    if (!dataUrl) { toast('Foto gagal diproses, coba ambil foto lagi.', false); return; }
    pendingProductImage = dataUrl;
    var pv = $('prodPreview'); if (pv) pv.innerHTML = '<img src="' + esc(pendingProductImage) + '" alt="Pratinjau foto barang">';
    saveProductDraft();
  });
}
function editProduct(id) {
  productEditId = id;
  pendingProductImage = null;
  // Klik Ubah mengganti draft lama dengan data barang yang dipilih, supaya
  // reload berikutnya memulihkan mode ubah barang ini (bukan draft lama).
  var p = findProduct(id);
  if (p) {
    writeProductDraft({
      productEditId: id,
      name: p.name || '',
      price: p.price == null ? '' : String(p.price),
      specialPrice: p.specialPrice == null ? '' : String(p.specialPrice),
      costPrice: p.costPrice == null ? '' : String(p.costPrice),
      stock: p.stock == null ? '' : String(p.stock),
      category: p.category || '',
      barcode: p.barcode || '',
      image: null
    });
  } else {
    clearProductDraft();
  }
  render();
}
// FITUR: Scan barcode kasir 2026-12-20 — tombol Scan di form barang:
// buka kamera (helper bersama common.js), hasil scan mengisi field
// Barcode lalu overlay tertutup; Admin tinggal menekan Simpan.
function scanProductBarcode() {
  saveProductDraft();
  openBarcodeScanner({
    title: 'Scan barcode barang',
    hint: 'Arahkan kamera ke barcode kemasan barang ini.',
    continuous: false,
    onCode: function (code) {
      var el = $('prodBarcode');
      if (el) el.value = code;
      saveProductDraft();
      toast('Barcode terisi: ' + code);
    }
  });
}
async function toggleProductVisible(id, visible) {
  try { await api('/products/' + id, { method: 'PUT', body: { visible: visible } }); toast(visible ? 'Barang ditampilkan.' : 'Barang disembunyikan.'); render(); }
  catch (err) { toast('Gagal mengubah barang: ' + err.message, false); }
}
// FITUR: Hapus barang permanen 2026-12-22 — konfirmasi modal custom
// (bukan confirm bawaan) menyebut nama + sisa stok + peringatan tidak
// bisa dikembalikan. Pesanan/penjualan lama aman karena snapshot.
function confirmDeleteProduct(id) {
  var p = findProduct(id);
  if (!p) { toast('Barang tidak ditemukan. Daftar dimuat ulang.', false); render(); return; }
  openConfirmModal({
    title: 'Hapus barang?',
    message: 'Barang "' + p.name + '" (sisa stok ' + p.stock + ') akan dihapus permanen dan tidak bisa dikembalikan. ' +
      'Pesanan dan penjualan lama tetap tersimpan. ' +
      'Kalau hanya ingin menyembunyikan sementara dari warga, pakai tombol Sembunyikan.',
    confirmText: 'Ya, hapus',
    cancelText: 'Batal',
    onConfirm: function () { return deleteProduct(id, p.name); }
  });
}
async function deleteProduct(id, name) {
  try {
    await api('/admin/products/' + id, { method: 'DELETE' });
    // Barang yang sedang diedit ikut terhapus: bersihkan form/draft
    // supaya tidak menyimpan perubahan ke barang yang sudah tidak ada.
    // Draft barang lain / +Barang tidak diganggu (render memulihkannya).
    var draft = loadProductDraft();
    if (Number(productEditId) === Number(id) || (draft && Number(draft.productEditId) === Number(id))) {
      productEditId = null;
      pendingProductImage = null;
      clearProductDraft();
    }
    // Keranjang kasir Admin jangan menyimpan barang yang sudah dihapus.
    if (kasirCart && kasirCart[id]) delete kasirCart[id];
    toast('Barang "' + name + '" berhasil dihapus.');
    render();
  } catch (err) { toast('Gagal menghapus barang: ' + err.message, false); }
}
async function submitProduct(e) {
  e.preventDefault();
  saveProductDraft();
  var body = {
    name: $('prodName').value.trim(),
    price: Number($('prodPrice').value) || 0,
    specialPrice: $('prodSpecial').value ? Number($('prodSpecial').value) : undefined,
    // FITUR: Kasir + Keuntungan — harga modal: kosong dikirim null supaya
    // bisa dikosongkan lagi saat mengubah barang.
    costPrice: $('prodCost').value ? Number($('prodCost').value) : null,
    stock: Number($('prodStock').value) || 0,
    category: $('prodCategory').value.trim() || undefined,
    // FITUR: Scan barcode kasir — barcode: kosong dikirim null supaya
    // bisa dikosongkan lagi saat mengubah barang; unik dicek server.
    barcode: $('prodBarcode').value.trim() || null,
    image: pendingProductImage || undefined
  };
  if (!body.name) { toast('Nama barang wajib diisi.', false); return; }
  try {
    if (productEditId) await api('/products/' + productEditId, { method: 'PUT', body: body });
    else await api('/products', { method: 'POST', body: body });
    toast(productEditId ? 'Barang berhasil diubah.' : 'Barang berhasil ditambahkan.');
    productEditId = null; pendingProductImage = null; clearProductDraft();
    // FITUR: Performa — foto barang mungkin berubah: muat ulang penuh sekali
    // supaya cache gambar diperbarui, baru render.
    await loadProducts(true); render();
  } catch (err) { toast('Gagal menyimpan barang: ' + err.message, false); }
}

// FITUR: Pesanan admin — cari tanggal & jam antar/ambil, ubah status, cetak struk
async function renderAdminOrders(view) {
  var q = '';
  if (adminOrderFilter.date) q += (q ? '&' : '?') + 'date=' + encodeURIComponent(adminOrderFilter.date);
  if (adminOrderFilter.slot) q += (q ? '&' : '?') + 'slot=' + encodeURIComponent(adminOrderFilter.slot);
  var orders = [];
  try { orders = await loadOrderList('/orders', q); } catch (e) { toast('Gagal memuat pesanan: ' + e.message, false); }
  if (!Array.isArray(orders)) orders = [];
  lastLive.orders = ordersKey(orders);
  view.innerHTML = '<h1>Pesanan</h1><div class="card"><h2>Pencarian</h2>' +
    '<label>Tanggal pesanan</label><input id="ordDate" type="date" value="' + esc(adminOrderFilter.date) + '">' +
    '<label>Jam antar / ambil</label><select id="ordSlot"><option value="">Semua jam</option>' + SLOTS.map(function (s) { return '<option ' + (adminOrderFilter.slot === s ? 'selected' : '') + '>' + s + '</option>'; }).join('') + '</select>' +
    '<button type="button" class="btn btn-block" onclick="applyOrderFilter()">Cari</button>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="adminOrderFilter={date:\'\',slot:\'\'};render()">Reset</button></div>' +
    (orders.length ? orders.map(function (o) {
      // PERBAIKAN: status server lowercase ('baru'); kirim lowercase ke server,
      // tampilkan label kapital (sebelumnya tombol Ubah status selalu ditolak server).
      var rawStatus = orderStatusRaw(o.status);
      var status = orderStatusLabel(rawStatus);
      // FITUR: Status "Sedang diantar" — hanya pesanan antar ke rumah:
      // Baru -> Diproses -> Sedang diantar -> Selesai. Ambil di toko
      // tetap Diproses -> Selesai tanpa tombol diantar.
      var next = rawStatus === 'baru' ? { send: 'diproses', label: 'Diproses' }
        : (rawStatus === 'diproses'
          ? (o.method === 'antar' ? { send: 'diantar', label: 'Sedang diantar' } : { send: 'selesai', label: 'Selesai' })
          : (rawStatus === 'diantar' ? { send: 'selesai', label: 'Selesai' } : null));
      // FITUR: Gambar barang di pesanan — dari snapshot di data pesanan
      // (orderItemsHtml), tetap tampil walau barang diubah/dihapus admin.
      return '<div class="card"><div class="row-between"><b>Pesanan #' + esc(o.id) + '</b><span class="status-pill status-' + esc(rawStatus) + '">' + esc(status) + '</span></div>' +
        '<p class="muted">' + fmtDate(o.createdAt || o.date) + ' · ' + esc(o.method === 'antar' ? 'Diantar' : 'Ambil') + ' · ' + esc(o.slot || '') + ' · ' + esc(o.payment === 'saldo' ? 'Saldo' : 'Tunai') + '</p>' +
        orderItemsHtml(o.items) + '<p><b>Total: ' + fmtRp(o.total) + '</b>' + (o.note ? '<br><span class="muted">Catatan: ' + esc(o.note) + '</span>' : '') + '</p>' +
        '<div class="row">' + (next ? '<button type="button" class="btn btn-small" onclick="setOrderStatus(' + o.id + ',\'' + next.send + '\')">Ubah ke ' + next.label + '</button>' : '') +
        '<button type="button" class="btn btn-secondary btn-small" onclick="printStruk(' + o.id + ')">Cetak struk</button></div></div>';
    }).join('') : '<div class="card"><p>Tidak ada pesanan untuk pencarian ini.</p></div>');
}
function applyOrderFilter() { adminOrderFilter = { date: ($('ordDate') || {}).value || '', slot: ($('ordSlot') || {}).value || '' }; render(); }
async function setOrderStatus(id, status) {
  try { await api('/orders/' + id + '/status', { method: 'POST', body: { status: status } }); toast('Status pesanan diubah ke ' + orderStatusLabel(status) + '.'); render(); }
  catch (err) { toast('Gagal mengubah status: ' + err.message, false); }
}

// FITUR: Warga admin — setujui/tolak (kotak alasan), riwayat transaksi
async function renderAdminWarga(view) {
  var list = [];
  try { list = await loadWargaList(); } catch (e) { toast('Gagal memuat warga: ' + e.message, false); }
  if (!Array.isArray(list)) list = [];
  adminWargaListCache = list;
  adminDeleteRequestCount = countDeleteRequests(list);
  lastLive.warga = wargaKey(list);
  view.innerHTML = '<h1>Warga</h1>' +
    (!isSaldoEnabled() ? '<div class="notice">Fitur saldo warga sedang <b>nonaktif</b>. Saldo lama tersimpan dan tidak ditampilkan.</div>' : '') +
    (list.length ? list.map(function (w) {
    var st = w.status || '';
    // FITUR: Foto profil warga — foto di daftar warga (termasuk yang
    // menunggu verifikasi); inisial bila warga belum pasang foto.
    return '<div class="card"><div class="warga-row">' + avatarHtml(w, 'avatar-sm') + '<div class="warga-info"><b>' + esc(w.name) + '</b> <span class="status-pill">' + esc(st) + '</span>' +
      // FITUR: Pengajuan hapus akun warga 2026-12-29 — penanda jelas;
      // tombol hapus HANYA muncul untuk warga yang mengajukan sendiri.
      (w.deleteRequestedAt ? ' <span class="delete-request-badge">Mengajukan hapus akun</span>' : '') +
      '<p class="muted">' + esc(w.phone) + ' · Blok ' + esc(w.blok) + ' No. ' + esc(w.houseNo) + (rejectReason(w) ? '<br>Alasan ditolak: ' + esc(rejectReason(w)) : '') +
      // FITUR: Aturan saldo — saldo + saldo harga spesial per warga
      // (disembunyikan saat saklar saldo nonaktif).
      (isSaldoEnabled()
        ? '<br>Saldo: <b>' + fmtRp(w.balance || 0) + '</b> · Saldo spesial: <b>' + fmtRp(w.specialBalance || 0) + '</b>' +
          (Number(w.specialBalance) > 0 && w.specialExpiresAt ? ' (sampai ' + esc(fmtDateOnly(w.specialExpiresAt)) + ')' : '')
        : '') +
      (w.deleteRequestedAt ? '<br>Pengajuan hapus akun: ' + esc(fmtDate(w.deleteRequestedAt)) : '') +
      '</p></div></div>' +
      '<div class="row">' +
      (isPending(w) ? '<button type="button" class="btn btn-small" onclick="approveWarga(' + w.id + ')">Setujui</button>' +
        '<button type="button" class="btn btn-danger btn-small" onclick="rejectWarga(' + w.id + ')">Tolak</button>' : '') +
      (isApproved(w) ? '<button type="button" class="btn btn-secondary btn-small" onclick="showWargaHistory(' + w.id + ')">Riwayat transaksi</button>' : '') +
      (w.deleteRequestedAt
        ? '<button type="button" class="btn btn-danger btn-small" onclick="approveDeleteWarga(' + w.id + ')">Setujui hapus</button>' +
          '<button type="button" class="btn btn-secondary btn-small" onclick="rejectDeleteWarga(' + w.id + ')">Tolak pengajuan</button>'
        : '') +
      '</div></div>';
  }).join('') : '<div class="card"><p>Belum ada warga terdaftar.</p></div>');
}
async function approveWarga(id) {
  try { await api('/admin/warga/' + id + '/approve', { method: 'POST', body: {} }); toast('Pendaftaran warga disetujui.'); render(); }
  catch (err) { toast('Gagal menyetujui: ' + err.message, false); }
}
function rejectWarga(id) {
  openReasonModal('Tolak pendaftaran warga', async function (reason) {
    try { await api('/admin/warga/' + id + '/reject', { method: 'POST', body: { reason: reason } }); toast('Pendaftaran warga ditolak.'); render(); }
    catch (err) { toast('Gagal menolak: ' + err.message, false); }
  });
}
// FITUR: Pengajuan hapus akun warga 2026-12-29 — setujui = akun
// terhapus permanen (server menolak bila saldo/top-up pending/pesanan
// belum selesai); tolak = pengajuan hilang, akun tetap aktif.
function findAdminWarga(id) {
  return adminWargaListCache.find(function (w) { return String(w.id) === String(id); }) || {};
}
function approveDeleteWarga(id) {
  var w = findAdminWarga(id);
  var balance = isSaldoEnabled() ? (Number(w.balance) || 0) : 0;
  var message = 'Akun ' + (w.name || ('Warga #' + id)) + ' (' + (w.phone || '') + ') akan terhapus permanen sesuai pengajuannya. ' +
    'Riwayat pesanan dan penjualan lama tetap tersimpan. Tindakan ini tidak bisa dibatalkan.';
  if (balance <= 0) {
    openConfirmModal({
      title: 'Setujui hapus akun?',
      message: message,
      confirmText: 'Ya, setujui hapus',
      cancelText: 'Tidak jadi',
      onConfirm: function () { return doApproveDeleteWarga(id, false); }
    });
    return;
  }
  // FITUR: Pengajuan hapus akun 2026-12-29 — sisa saldo bisa diambil
  // warga di tempat; tombol setujui baru aktif setelah Admin mencentang
  // konfirmasi saldo sudah diambil (server juga memvalidasi flag-nya).
  openModal('<h2>Setujui hapus akun?</h2>' +
    '<p>' + esc(message) + '</p>' +
    '<p>Sisa saldo warga ini: <b>' + fmtRp(balance) + '</b></p>' +
    '<label style="display:flex;gap:8px;align-items:flex-start">' +
    '<input type="checkbox" id="balanceTakenCheck" style="width:auto;margin-top:3px" ' +
    'onchange="document.getElementById(\'approveDeleteBtn\').disabled = !this.checked">' +
    '<span>Saldo sudah diambil warga di tempat</span></label>' +
    '<button type="button" class="btn btn-danger btn-block" id="approveDeleteBtn" disabled ' +
    'onclick="doApproveDeleteWarga(' + id + ', true)">Ya, setujui hapus</button>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="closeModal()">Tidak jadi</button>',
    { confirm: true, hideClose: true });
}
async function doApproveDeleteWarga(id, balanceTakenConfirmed) {
  closeModal();
  try {
    await api('/admin/warga/' + id + '/approve-delete', {
      method: 'POST', body: { balanceTakenConfirmed: !!balanceTakenConfirmed }
    });
    toast('Akun warga terhapus.');
    render();
  } catch (err) { toast('Belum bisa dihapus: ' + err.message, false); }
}
function rejectDeleteWarga(id) {
  var w = findAdminWarga(id);
  openConfirmModal({
    title: 'Tolak pengajuan hapus akun?',
    message: 'Pengajuan ' + (w.name || ('Warga #' + id)) + ' (' + (w.phone || '') + ') ditolak. Akunnya tetap aktif normal dan bisa mengajukan lagi nanti.',
    confirmText: 'Ya, tolak pengajuan',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/admin/warga/' + id + '/reject-delete', { method: 'POST', body: {} });
        toast('Pengajuan hapus akun ditolak.');
        render();
      } catch (err) { toast('Gagal menolak pengajuan: ' + err.message, false); }
    }
  });
}
async function showWargaHistory(id) {
  try {
    var h = await api('/admin/warga/' + id + '/history');
    var w = h.warga || {};
    var orders = h.orders || [], topups = h.topups || [];
    openModal('<h2>Riwayat — ' + esc(w.name || ('Warga #' + id)) + '</h2>' +
      // FITUR: Foto profil warga — foto (atau inisial) di riwayat warga.
      '<div class="warga-row">' + avatarHtml(w, 'avatar-lg') + '<div class="warga-info">' + esc(w.phone || '') + '<br>Blok ' + esc(w.blok || '') + ' No. ' + esc(w.houseNo || '') +
      (isSaldoEnabled()
        ? '<br>Saldo: <b>' + fmtRp(w.balance || 0) + '</b>' +
          '<br>Saldo spesial: <b>' + fmtRp(w.specialBalance || 0) + '</b>' +
          (Number(w.specialBalance) > 0 && w.specialExpiresAt ? ' (sampai ' + esc(fmtDateOnly(w.specialExpiresAt)) + ')' : '')
        : '<br><span class="muted">Fitur saldo nonaktif</span>') +
      '</div></div>' +
      '<p><b>Total belanja: ' + fmtRp(h.totalSpent) + '</b></p>' +
      '<h3>Pesanan (' + orders.length + ')</h3>' + (orders.length ? orders.map(function (o) { return '<div class="list-item">' + fmtDate(o.createdAt || o.date) + ' · ' + esc(orderStatusLabel(o.status)) + ' · <b>' + fmtRp(o.total) + '</b></div>'; }).join('') : '<p class="muted">Belum ada pesanan.</p>') +
      '<h3>Top-up (' + topups.length + ')</h3>' + (topups.length ? topups.map(function (t) {
        // FITUR: Bukti pembayaran — tautan "Lihat bukti" bila ada (foto
        // lewat /api/img/:hash, cache HP).
        var pr = photoSrc(t.proofHash, t.proof);
        if (pr) lastTopupProofs[t.id] = pr;
        return '<div class="list-item">' + fmtDate(t.createdAt) + ' · ' + fmtRp(t.amount) + ' · ' + esc(t.method || '') + ' · ' + esc(t.status || '') + (pr ? ' · <button type="button" class="linklike" onclick="showTopupProof(' + t.id + ')">Lihat bukti</button>' : '') + '</div>';
      }).join('') : '<p class="muted">Belum ada top-up.</p>'));
  } catch (err) { toast('Gagal memuat riwayat: ' + err.message, false); }
}

// FITUR: Top-up admin — setujui/tolak pengajuan menunggu (penolakan pakai alasan)
// FITUR: Foto profil warga di kartu verifikasi + bukti pembayaran (2026-11-08)
async function renderAdminTopup(view) {
  if (!isSaldoEnabled()) {
    view.innerHTML = '<h1>Top-up</h1><div class="card"><p>Fitur saldo warga sedang <b>nonaktif</b>. Pengajuan top-up yang sudah ada tetap tersimpan dan bisa diproses setelah fitur diaktifkan lagi dari Beranda.</p></div>';
    return;
  }
  var list = [];
  try { list = await api('/topup/pending'); } catch (e) { toast('Gagal memuat top-up: ' + e.message, false); }
  if (!Array.isArray(list)) list = [];
  lastLive.topups = topupsKey(list);
  view.innerHTML = '<h1>Top-up Menunggu</h1>' + (list.length ? list.map(function (t) {
    // FITUR: Skala 2026-11-14 — bukti + foto warga lewat /api/img/:hash.
    var pr = photoSrc(t.proofHash, t.proof);
    if (pr) lastTopupProofs[t.id] = pr;
    return '<div class="card"><div class="warga-row">' + avatarHtml({ name: t.wargaName, photo: t.wargaPhoto, wargaPhotoHash: t.wargaPhotoHash }, 'avatar-sm') + '<div class="warga-info"><b>' + fmtRp(t.amount) + '</b> <span class="status-pill">' + esc(t.method || '') + '</span>' +
      '<p class="muted">' + esc(t.wargaName || t.name || ('Warga #' + t.wargaId)) + ' · ' + fmtDate(t.createdAt) + '</p></div></div>' +
      (pr ? '<div class="proof-thumb"><img src="' + esc(pr) + '" alt="Bukti pembayaran" loading="lazy" onclick="showTopupProof(' + t.id + ')"></div><p class="muted">Ketuk gambar untuk ukuran penuh.</p>' : '<p class="muted">Tanpa bukti pembayaran.</p>') +
      '<div class="row"><button type="button" class="btn btn-small" onclick="approveTopup(' + t.id + ')">Setujui</button>' +
      '<button type="button" class="btn btn-danger btn-small" onclick="rejectTopup(' + t.id + ')">Tolak</button></div></div>';
  }).join('') : '<div class="card"><p>Tidak ada pengajuan top-up yang menunggu.</p></div>');
}
// FITUR: Bukti pembayaran — tampilkan gambar bukti ukuran penuh di modal.
function showTopupProof(id) {
  var proof = lastTopupProofs[id];
  if (!proof) { toast('Bukti pembayaran tidak ditemukan.', false); return; }
  openModal('<h2>Bukti pembayaran</h2><img src="' + esc(proof) + '" alt="Bukti pembayaran" style="max-width:100%;border-radius:8px">');
}
async function approveTopup(id) {
  try { await api('/topup/' + id + '/approve', { method: 'POST', body: {} }); toast('Top-up disetujui, saldo warga bertambah.'); render(); }
  catch (err) { toast('Gagal menyetujui top-up: ' + err.message, false); }
}
function rejectTopup(id) {
  openReasonModal('Tolak top-up', async function (reason) {
    try { await api('/topup/' + id + '/reject', { method: 'POST', body: { reason: reason } }); toast('Top-up ditolak.'); render(); }
    catch (err) { toast('Gagal menolak top-up: ' + err.message, false); }
  });
}

// FITUR: Chat admin — daftar percakapan + lencana belum dibaca, kirim teks/gambar
async function renderAdminChat(view) {
  if (adminChatWargaId) { await renderAdminChatThread(view, adminChatWargaId); return; }
  var threads = [];
  try { threads = await loadThreads(); } catch (e) { toast('Gagal memuat chat: ' + e.message, false); }
  if (!Array.isArray(threads)) threads = [];
  lastLive.threads = threadsKey(threads);
  view.innerHTML = '<h1>Chat Warga</h1>' + (threads.length ? threads.map(function (t) {
    // PERBAIKAN: lastMessage dari API berupa objek {text,image,...}, bukan string.
    var lm = t.lastMessage;
    var preview = !lm ? '' : (lm.text ? lm.text : (lm.image ? '📷 Gambar' : ''));
    // FITUR: Foto profil warga — foto (atau inisial) di daftar chat admin.
    return '<div class="card" style="cursor:pointer" onclick="adminChatWargaId=' + t.wargaId + ';render()"><div class="warga-row">' + avatarHtml({ name: t.wargaName, photo: t.wargaPhoto, wargaPhotoHash: t.wargaPhotoHash }, 'avatar-sm') + '<div class="warga-info"><div class="row-between"><b>' + esc(t.wargaName || ('Warga #' + t.wargaId)) + '</b>' +
      (Number(t.unreadAdmin) > 0 ? '<span class="badge-inline">' + t.unreadAdmin + '</span>' : '') + '</div>' +
      '<p class="muted">' + esc(preview) + '</p></div></div></div>';
  }).join('') : '<div class="card"><p>Belum ada percakapan.</p></div>');
}
async function renderAdminChatThread(view, wargaId) {
  var data = { messages: [] };
  var name = '';
  var threadPhoto = null;
  var threadPhotoHash = null;
  // FITUR: Performa — pesan + daftar thread paralel (sebelumnya berurutan).
  var threadData = await Promise.all([
    loadChat(wargaId).catch(function () { return { messages: [] }; }),
    loadThreads().catch(function () { return []; })
  ]);
  data = threadData[0] || { messages: [] };
  var threads = threadData[1] || [];
  var th = (threads || []).find(function (t) { return String(t.wargaId) === String(wargaId); });
  if (th) { name = th.wargaName || ''; threadPhoto = th.wargaPhoto || null; threadPhotoHash = th.wargaPhotoHash || null; }
  var msgs = data.messages || [];
  lastAdminChatKey = msgs.map(function (m) { return m.id; }).join(',');
  view.innerHTML = '<button type="button" class="btn btn-secondary btn-small" onclick="adminChatWargaId=null;render()">← Semua chat</button>' +
    '<div class="warga-row" style="margin:10px 0">' + avatarHtml({ name: name, photo: threadPhoto, wargaPhotoHash: threadPhotoHash }, 'avatar-sm') + '<h1 style="margin:0">Chat — ' + esc(name || ('Warga #' + wargaId)) + '</h1></div><div class="card"><div class="chat-box" id="chatBox">' +
    (msgs.length ? chatBubblesHtml(msgs, 'admin') : '<p class="muted">Belum ada pesan.</p>') + '</div>' +
    '<div id="chatPreview" class="img-preview"></div>' +
    '<div class="chat-input-row"><label class="btn btn-secondary btn-small" style="padding:9px 12px">📎<input type="file" accept="image/*" hidden onchange="onChatImageChange(this)"></label>' +
    '<input type="text" id="chatText" placeholder="Tulis balasan..." onkeydown="if(event.key===\'Enter\')sendAdminChat()">' +
    '<button type="button" class="btn" onclick="sendAdminChat()">Kirim</button></div></div>';
  try { await api('/chat/' + wargaId + '/read', { method: 'POST', body: { by: 'admin' } }); unreadAdminTotal = 0; renderNav(); } catch (e) {}
  // FITUR: Live update tanpa refresh — polling chat ditangani polling global
  // 10 detik (pollLive): hanya kotak pesan yang diganti bila ada pesan baru,
  // input ketik tidak disentuh.
}
async function sendAdminChat() { if (adminChatWargaId) await sendChat('admin', adminChatWargaId); }

// FITUR: Kasir toko 2026-12-20 — penjualan langsung di toko oleh Admin,
// katalog + stok sama dengan tokoku (stok berkurang otomatis, katalog
// warga ikut akurat). Keranjang disimpan di state JS (kasirCart); polling
// TIDAK membangun ulang tab ini supaya penjualan yang sedang disusun
// tidak hilang. Harga di layar mengikuti cara bayar (saldo = harga
// spesial); harga akhir selalu dihitung ulang server dari database.
// FITUR: Aturan saldo 2026-12-21 — harga spesial kasir hanya bila saldo
// spesial warga terpilih menutup total harga spesial keranjang; selain
// itu harga normal untuk semuanya, sama seperti hitungan server.
function kasirSelectedWarga() {
  return kasirWargaList.find(function (x) { return String(x.id) === String(kasirWargaId); }) || null;
}
function kasirSpecialTotal() {
  return Object.keys(kasirCart).reduce(function (sum, id) {
    var p = findProduct(id);
    if (!p) return sum;
    var unit = p.specialPrice != null ? Number(p.specialPrice) : (Number(p.price) || 0);
    return sum + unit * (kasirCart[id] || 0);
  }, 0);
}
function kasirUseSpecial() {
  if (!isSaldoEnabled() || kasirPay !== 'saldo') return false;
  var w = kasirSelectedWarga();
  if (!w) return false;
  return (Number(w.specialBalance) || 0) >= kasirSpecialTotal();
}
function kasirUnitPrice(p) {
  if (kasirUseSpecial() && p.specialPrice != null) return Number(p.specialPrice);
  return Number(p.price) || 0;
}
function kasirCartLines() {
  return Object.keys(kasirCart).map(function (id) {
    var p = findProduct(id);
    if (!p) return null;
    var qty = kasirCart[id];
    var unit = kasirUnitPrice(p);
    return { product: p, qty: qty, unit: unit, subtotal: unit * qty };
  }).filter(Boolean);
}
function kasirTotal() {
  return kasirCartLines().reduce(function (s, ln) { return s + ln.subtotal; }, 0);
}
function kasirPayLabel(m) {
  return m === 'saldo' ? 'Saldo warga' : (m === 'qris' ? 'QRIS' : 'Tunai');
}
function kasirGridHtml() {
  var q = kasirSearch.trim().toLowerCase();
  var list = products.filter(function (p) {
    if (!q) return true;
    return (p.name || '').toLowerCase().indexOf(q) >= 0 ||
      (p.category || '').toLowerCase().indexOf(q) >= 0;
  });
  if (!list.length) return '<p class="muted">Tidak ada barang yang cocok.</p>';
  return list.map(function (p) {
    var inCart = kasirCart[p.id] || 0;
    var stock = Number(p.stock) || 0;
    var imgSrc = photoSrc(p.imageHash, p.image);
    var hidden = (p.visible === 0 || p.visible === false);
    return '<div class="kasir-item' + (stock <= 0 ? ' stock-empty' : '') + '">' +
      (imgSrc ? '<img src="' + esc(imgSrc) + '" alt="' + esc(p.name) + '" loading="lazy" onerror="this.style.display=\'none\'">' : '<span class="kasir-thumb-empty"></span>') +
      '<div class="kasir-item-info"><b>' + esc(p.name) + '</b>' +
      (hidden ? ' <span class="status-pill">Disembunyikan</span>' : '') +
      (stock <= 0 ? ' <span class="stock-empty-badge">Stok habis</span>' : '') +
      '<br><span class="product-price">' + fmtRp(kasirUnitPrice(p)) + '</span>' +
      (kasirUseSpecial() && p.specialPrice != null ? ' <span class="muted"><s>' + fmtRp(p.price) + '</s> harga saldo</span>' : '') +
      '<br><span class="muted">Stok: ' + stock + (inCart ? ' · di keranjang: ' + inCart : '') + '</span></div>' +
      '<button type="button" class="btn btn-small" ' + (stock <= 0 || inCart >= stock ? 'disabled' : '') +
      ' onclick="kasirAdd(' + p.id + ')">+ Tambah</button></div>';
  }).join('');
}
function kasirCanSubmit() {
  var lines = kasirCartLines();
  if (!lines.length || kasirBusy) return false;
  var total = kasirTotal();
  if (kasirPay === 'tunai') {
    var paid = Number(kasirPaid);
    return kasirPaid !== '' && isFinite(paid) && paid >= total;
  }
  if (kasirPay === 'saldo') {
    if (!isSaldoEnabled()) return false;
    var w = kasirWargaList.find(function (x) { return String(x.id) === String(kasirWargaId); });
    return !!w && Number(w.balance) >= total;
  }
  return true; // qris: Admin menandai lunas setelah pembayaran masuk
}
function kasirCartHtml() {
  if (!isSaldoEnabled() && kasirPay === 'saldo') kasirPay = 'tunai';
  var lines = kasirCartLines();
  var total = kasirTotal();
  var html = '<h2>Keranjang</h2>';
  if (!lines.length) {
    html += '<p class="muted">Keranjang kosong. Ketuk "+ Tambah" pada barang di tab Barang.</p>';
  } else {
    html += lines.map(function (ln) {
      return '<div class="kasir-line"><div class="kasir-item-info"><b>' + esc(ln.product.name) + '</b>' +
        '<br><span class="muted">' + fmtRp(ln.unit) + ' × ' + ln.qty + '</span></div>' +
        '<div class="qty-row" style="margin:0;padding:0">' +
        '<button type="button" onclick="kasirSetQty(' + ln.product.id + ',' + (ln.qty - 1) + ')">−</button>' +
        '<b>' + ln.qty + '</b>' +
        '<button type="button" onclick="kasirSetQty(' + ln.product.id + ',' + (ln.qty + 1) + ')">+</button></div>' +
        '<b class="kasir-line-total">' + fmtRp(ln.subtotal) + '</b></div>';
    }).join('');
  }
  html += '<div class="row-between" style="margin-top:10px"><b>Total</b><b style="font-size:18px">' + fmtRp(total) + '</b></div>';
  html += '<label>Cara bayar</label><div class="cat-row" style="padding-bottom:4px">' +
    (isSaldoEnabled() ? ['tunai', 'qris', 'saldo'] : ['tunai', 'qris']).map(function (m) {
      return '<button type="button" class="cat-chip' + (kasirPay === m ? ' active' : '') +
        '" onclick="kasirSetPay(\'' + m + '\')">' + kasirPayLabel(m) + '</button>';
    }).join('') + '</div>';
  if (kasirPay === 'tunai') {
    var paid = Number(kasirPaid);
    var change = (kasirPaid !== '' && isFinite(paid)) ? paid - total : null;
    html += '<label>Uang dibayar (Rp)</label>' +
      '<input id="kasirPaidInput" type="number" min="0" inputmode="numeric" placeholder="cth. 50000" value="' + esc(kasirPaid) + '" oninput="kasirPaidInput(this)">' +
      '<div class="cat-row" style="padding:8px 2px 2px">' +
      '<button type="button" class="cat-chip" onclick="kasirQuickPaid(\'pas\')">Uang pas</button>' +
      [5000, 10000, 20000, 50000, 100000].map(function (n) {
        return '<button type="button" class="cat-chip" onclick="kasirQuickPaid(' + n + ')">' + fmtRp(n) + '</button>';
      }).join('') + '</div>' +
      '<p id="kasirChangeText" style="margin:8px 0 0">' +
      (change === null ? '<span class="muted">Isi uang dibayar untuk melihat kembalian.</span>'
        : (change >= 0 ? 'Kembalian: <b>' + fmtRp(change) + '</b>'
          : '<span class="err">Uang dibayar kurang ' + fmtRp(-change) + '.</span>')) + '</p>';
  } else if (kasirPay === 'qris') {
    html += '<img src="qris.jpg" alt="QRIS tokoku" class="qris-img" onerror="this.style.display=\'none\'">' +
      '<p class="muted" style="text-align:center">Tampilkan QRIS ini ke pembeli. Tekan "Tandai lunas" setelah pembayaran masuk.</p>';
  } else {
    var w = kasirWargaList.find(function (x) { return String(x.id) === String(kasirWargaId); });
    html += '<label>Warga yang membayar</label><select id="kasirWargaSelect" onchange="kasirWargaChange(this)">' +
      '<option value="">— Pilih warga —</option>' +
      kasirWargaList.map(function (x) {
        return '<option value="' + x.id + '"' + (String(x.id) === String(kasirWargaId) ? ' selected' : '') + '>' +
          esc(x.name) + ' — saldo ' + fmtRp(x.balance) + ' · spesial ' + fmtRp(x.specialBalance || 0) + '</option>';
      }).join('') + '</select>' +
      (w ? '<p style="margin:8px 0 0">Saldo ' + esc(w.name) + ': <b>' + fmtRp(w.balance) + '</b>' +
        ' · Saldo spesial: <b>' + fmtRp(w.specialBalance || 0) + '</b>' +
        (Number(w.balance) < total ? ' <span class="err">— tidak cukup untuk total ini.</span>' : '') + '</p>' +
        (kasirUseSpecial()
          ? '<div class="notice ok">Harga spesial saldo berlaku untuk penjualan ini.</div>'
          : (kasirSpecialTotal() < Object.keys(kasirCart).reduce(function (sum, id) { var p = findProduct(id); return sum + (p ? (Number(p.price) || 0) * (kasirCart[id] || 0) : 0); }, 0)
            ? '<div class="warn-box"><b>Harga normal berlaku.</b> Saldo spesial ' + esc(w.name) + ' ' + fmtRp(w.specialBalance || 0) +
              ', kurang dari total harga spesial ' + fmtRp(kasirSpecialTotal()) + '. Sarankan top-up lagi untuk mendapat harga spesial.</div>'
            : ''))
        : '<p class="muted" style="margin:8px 0 0">Pilih warga untuk melihat saldo spesialnya. Harga spesial berlaku bila saldo spesial menutup total belanja.</p>');
  }
  html += '<button type="button" id="kasirSubmitBtn" class="btn btn-block" ' +
    (kasirCanSubmit() ? '' : 'disabled') + ' onclick="kasirSubmit()">' +
    (kasirPay === 'qris' ? 'Tandai lunas' : 'Selesaikan penjualan') + '</button>';
  return html;
}
function kasirHistoryHtml() {
  var data = kasirSales || { sales: [], totals: { count: 0, omzet: 0, cancelledCount: 0, byMethod: { tunai: 0, qris: 0, saldo: 0 } } };
  var t = data.totals || {};
  var bm = t.byMethod || {};
  var html = '<h2>Riwayat penjualan kasir</h2>' +
    '<label>Tanggal</label><input type="date" value="' + esc(kasirDate) + '" onchange="kasirDateChange(this)">' +
    '<p style="margin:10px 0 0"><b>' + (t.count || 0) + ' penjualan · Total ' + fmtRp(t.omzet || 0) + '</b>' +
    '<br><span class="muted">Tunai ' + fmtRp(bm.tunai || 0) + ' · QRIS ' + fmtRp(bm.qris || 0) +
    ' · Saldo ' + fmtRp(bm.saldo || 0) +
    (t.cancelledCount ? ' · ' + t.cancelledCount + ' dibatalkan (tidak masuk total)' : '') + '</span></p>';
  if (!data.sales || !data.sales.length) {
    return html + '<p class="muted">Belum ada penjualan kasir pada tanggal ini.</p>';
  }
  return html + data.sales.map(function (s) {
    var batal = s.status === 'batal';
    return '<div class="list-item"><div class="row-between"><b>Penjualan #' + esc(s.id) + '</b>' +
      (batal ? '<span class="status-pill status-Dibatalkan">Batal</span>' : '<span class="status-pill status-Selesai">Selesai</span>') + '</div>' +
      '<p class="muted" style="margin:4px 0">' + fmtDate(s.createdAt) + ' · ' + kasirPayLabel(s.paymentMethod) +
      (s.wargaName ? ' · ' + esc(s.wargaName) : '') + '</p>' +
      (s.items || []).map(function (it) {
        return '<div class="row-between"><span>' + esc(it.name) + ' <span class="muted">× ' + it.qty + '</span></span><span>' + fmtRp(it.price * it.qty) + '</span></div>';
      }).join('') +
      '<div class="row-between" style="margin-top:4px"><b>Total</b><b>' + fmtRp(s.total) + '</b></div>' +
      (s.paymentMethod === 'tunai' && !batal
        ? '<p class="muted" style="margin:2px 0">Dibayar ' + fmtRp(s.paidAmount) + ' · Kembalian ' + fmtRp(s.changeAmount) + '</p>' : '') +
      '<div class="row" style="margin-top:6px">' +
      '<button type="button" class="btn btn-secondary btn-small" onclick="printSaleStruk(' + s.id + ')">Cetak struk</button>' +
      (!batal ? '<button type="button" class="btn btn-danger btn-small" onclick="kasirCancelSale(' + s.id + ')">Batalkan penjualan</button>' : '') +
      '</div></div>';
  }).join('');
}
async function renderAdminKasir(view) {
  if (!kasirDate) kasirDate = todayWibStr();
  // Warga terverifikasi (untuk bayar saldo) + riwayat tanggal terpilih,
  // paralel. Gagal jaringan: pakai data lama, jangan kosongkan tampilan.
  var data = await Promise.all([
    loadWargaList().catch(function () { return kasirWargaList; }),
    api('/sales?date=' + encodeURIComponent(kasirDate)).catch(function () { return kasirSales; })
  ]);
  kasirWargaList = (data[0] || []).filter(function (w) { return isApproved(w); });
  if (data[1]) kasirSales = data[1];
  view.innerHTML = '<div id="kasirBox">' + kasirViewHtml() + '</div>';
}
// FITUR: Tab kasir 2026-12-20 — pilih barang, keranjang, riwayat
// tidak lagi satu frame scroll panjang. Pindah tab hanya membangun
// ulang isi #kasirBox dari state yang sudah ada (tanpa fetch), jadi
// keranjang/cara bayar/uang dibayar/warga/pencarian/tanggal riwayat
// utuh; render()/polling juga memakai kasirSubTab yang sama.
function kasirCartCount() {
  return Object.keys(kasirCart).reduce(function (s, id) { return s + (kasirCart[id] || 0); }, 0);
}
function kasirTabsHtml() {
  var tabs = [['barang', 'Barang'], ['keranjang', 'Keranjang'], ['riwayat', 'Riwayat']];
  var count = kasirCartCount();
  return '<div class="kasir-tabs" role="tablist">' + tabs.map(function (t) {
    return '<button type="button" role="tab" data-kasir-tab="' + t[0] + '" class="kasir-tab' +
      (kasirSubTab === t[0] ? ' active' : '') + '" onclick="kasirSetSubTab(\'' + t[0] + '\')">' + t[1] +
      (t[0] === 'keranjang'
        ? ' <span id="kasirCartBadge" class="kasir-tab-badge"' + (count ? '' : ' hidden') + '>' + count + '</span>'
        : '') +
      '</button>';
  }).join('') + '</div>';
}
function kasirSetSubTab(t) {
  kasirSubTab = t;
  var box = $('kasirBox');
  if (box) {
    box.innerHTML = kasirViewHtml();
    var y = box.getBoundingClientRect().top + window.scrollY - 8;
    window.scrollTo(0, Math.max(0, y));
  }
}
function kasirNewSale() { kasirLastSale = null; kasirSetSubTab('barang'); }
function kasirViewHtml() {
  var html = '<h1>Kasir</h1>' + kasirTabsHtml();
  if (kasirSubTab === 'keranjang') {
    if (kasirLastSale) {
      html += '<div class="notice ok"><b>Penjualan #' + esc(kasirLastSale.id) + ' selesai</b> — ' +
        kasirPayLabel(kasirLastSale.paymentMethod) + ' · Total ' + fmtRp(kasirLastSale.total) +
        (kasirLastSale.paymentMethod === 'tunai' ? ' · Kembalian ' + fmtRp(kasirLastSale.changeAmount) : '') +
        '<div class="row" style="margin-top:8px">' +
        '<button type="button" class="btn btn-small" onclick="printSaleStruk(' + kasirLastSale.id + ')">Cetak struk</button>' +
        '<button type="button" class="btn btn-secondary btn-small" onclick="kasirNewSale()">Penjualan baru</button></div></div>';
    }
    html += '<div class="card" id="kasirCartBox">' + kasirCartHtml() + '</div>';
  } else if (kasirSubTab === 'riwayat') {
    html += '<div class="card">' + kasirHistoryHtml() + '</div>';
  } else {
    html += '<div class="card"><h2>Pilih barang</h2>' +
      // FITUR: Scan barcode kasir 2026-12-20 — tombol scan kamera yang
      // jelas terlihat; hasil scan dicocokkan ke daftar barang yang sudah
      // dimuat (termasuk hidden) dan langsung masuk keranjang.
      '<button type="button" class="btn btn-block" style="margin:0 0 10px" onclick="kasirScan()">Scan barang</button>' +
      '<input type="search" placeholder="Cari barang..." value="' + esc(kasirSearch) + '" oninput="kasirSearchInput(this)">' +
      '<div id="kasirGrid" style="margin-top:10px">' + kasirGridHtml() + '</div></div>';
  }
  return html;
}

function kasirRefresh() {
  var g = $('kasirGrid'); if (g) g.innerHTML = kasirGridHtml();
  var c = $('kasirCartBox'); if (c) c.innerHTML = kasirCartHtml();
  // FITUR: Tab kasir — penanda jumlah item di tab Keranjang ikut
  // diperbarui tanpa pindah tab (tambah dari grid/scan, ubah qty).
  var b = $('kasirCartBadge');
  if (b) { var n = kasirCartCount(); b.textContent = n; b.hidden = !n; }
  // Daftar di layar scan ikut segar bila jumlah diubah dari sana.
  if (typeof updateScanPanel === 'function') updateScanPanel();
}
function kasirSearchInput(el) {
  kasirSearch = el.value;
  var g = $('kasirGrid'); if (g) g.innerHTML = kasirGridHtml();
}
function kasirAdd(id) {
  var p = findProduct(id);
  if (!p) return false;
  var cur = kasirCart[id] || 0;
  if (cur >= (Number(p.stock) || 0)) { toast('Stok "' + p.name + '" tidak cukup.', false); return false; }
  kasirCart[id] = cur + 1;
  kasirRefresh();
  return true;
}
// FITUR: Scan barcode kasir 2026-12-20 — buka kamera (helper bersama di
// common.js), cocokkan barcode ke daftar barang yang sudah dimuat
// (termasuk barang hidden). Ketemu -> tambah 1 ke keranjang (stok
// dihormati kasirAdd), kamera tetap terbuka untuk barang berikutnya
// dengan jeda anti-dobel dari helper. Tidak ketemu -> pesan di overlay,
// kamera tetap terbuka. Browser tanpa BarcodeDetector / izin kamera
// ditolak -> pesan jelas dari helper, kasir manual tetap jalan.
function kasirScan() {
  openBarcodeScanner({
    title: 'Scan barang',
    hint: 'Arahkan kamera ke barcode kemasan. Barang yang terbaca langsung masuk keranjang.',
    continuous: true,
    // FITUR: Daftar scan langsung 2026-12-31 — isi keranjang tampil di
    // bawah kamera dan segar tiap scan; Selesai menutup kamera lalu
    // membuka tab Keranjang, Tutup kembali ke tab Barang.
    panelHtml: kasirScanPanelHtml,
    onDone: function () { kasirSetSubTab('keranjang'); },
    onCode: function (code) {
      var p = products.find(function (x) { return x.barcode && String(x.barcode) === code; });
      if (!p) return 'Barcode tidak dikenal: ' + code;
      if (!kasirAdd(p.id)) return 'Stok "' + p.name + '" habis/tidak cukup, tidak ditambah.';
      toast(p.name + ' masuk keranjang (' + (kasirCart[p.id] || 0) + ').');
      return {
        message: p.name + ' masuk keranjang (' + (kasirCart[p.id] || 0) + '). Scan barang berikutnya atau tekan Selesai.',
        lastId: p.id
      };
    }
  });
}
function kasirSetQty(id, qty) {
  var p = findProduct(id);
  if (qty <= 0) delete kasirCart[id];
  else {
    if (p && qty > (Number(p.stock) || 0)) { toast('Stok "' + p.name + '" tidak cukup (tersisa ' + p.stock + ').', false); return; }
    kasirCart[id] = qty;
  }
  kasirRefresh();
}
function kasirSetPay(m) { kasirPay = (m === 'saldo' && !isSaldoEnabled()) ? 'tunai' : m; kasirRefresh(); }
function kasirWargaChange(el) {
  kasirWargaId = el.value ? Number(el.value) : null;
  kasirRefresh();
}
function kasirPaidInput(el) {
  kasirPaid = el.value;
  var total = kasirTotal();
  var paid = Number(kasirPaid);
  var change = (kasirPaid !== '' && isFinite(paid)) ? paid - total : null;
  var ct = $('kasirChangeText');
  if (ct) {
    ct.innerHTML = change === null
      ? '<span class="muted">Isi uang dibayar untuk melihat kembalian.</span>'
      : (change >= 0 ? 'Kembalian: <b>' + fmtRp(change) + '</b>'
        : '<span class="err">Uang dibayar kurang ' + fmtRp(-change) + '.</span>');
  }
  var btn = $('kasirSubmitBtn');
  if (btn) btn.disabled = !kasirCanSubmit();
}
function kasirQuickPaid(amount) {
  kasirPaid = String(amount === 'pas' ? kasirTotal() : amount);
  var input = $('kasirPaidInput');
  if (input) { input.value = kasirPaid; kasirPaidInput(input); }
}
async function kasirSubmit() {
  if (!kasirCanSubmit()) return;
  var items = Object.keys(kasirCart).map(function (id) {
    return { productId: Number(id), qty: kasirCart[id] };
  });
  var body = { items: items, paymentMethod: kasirPay };
  if (kasirPay === 'tunai') body.paidAmount = Number(kasirPaid);
  if (kasirPay === 'saldo') body.wargaId = kasirWargaId;
  kasirBusy = true;
  kasirRefresh();
  try {
    var r = await api('/sales', { method: 'POST', body: body });
    kasirLastSale = r.sale;
    kasirCart = {};
    kasirPaid = '';
    kasirDate = todayWibStr();
    toast('Penjualan selesai. Total ' + fmtRp(r.sale.total) +
      (r.sale.paymentMethod === 'tunai' ? ', kembalian ' + fmtRp(r.sale.changeAmount) : '') + '.');
    kasirBusy = false;
    kasirSubTab = 'keranjang'; // FITUR: Tab kasir — kartu sukses di tab Keranjang
    render(); // muat ulang stok + riwayat + saldo warga
  } catch (err) {
    kasirBusy = false;
    kasirRefresh();
    toast('Gagal menyimpan penjualan: ' + err.message, false);
  }
}
function kasirCancelSale(id) {
  openConfirmModal({
    title: 'Batalkan penjualan #' + id + '?',
    message: 'Stok barang dikembalikan. Bila dibayar pakai saldo, saldo warga juga dikembalikan.',
    confirmText: 'Ya, batalkan penjualan',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/sales/' + id + '/cancel', { method: 'POST', body: {} });
        if (kasirLastSale && String(kasirLastSale.id) === String(id)) kasirLastSale = null;
        toast('Penjualan dibatalkan, stok dikembalikan.');
        render();
      } catch (err) { toast('Gagal membatalkan penjualan: ' + err.message, false); }
    }
  });
}
function kasirDateChange(el) {
  kasirDate = el.value || todayWibStr();
  render();
}
// FITUR: Struk kasir — fetch + token lalu blob URL (pola struk pesanan).
async function printSaleStruk(id) {
  try {
    var res = await fetch(API + '/sales/' + id + '/struk', { headers: adminToken ? { 'Authorization': 'Bearer ' + adminToken } : {} });
    if (res.status === 401) { onUnauthorized(); return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var html = await res.text();
    var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(url, '_blank');
  } catch (e) { toast('Gagal membuka struk: ' + (e.message || e), false); }
}

// FITUR: Keuntungan 2026-12-20 — keuntungan per hari (kasir vs pesanan
// online, ongkir tidak dihitung) + per barang. Baris tanpa harga modal
// dilaporkan jelas sebagai belum terhitung (bukan nol diam-diam).
function fmtProfit(n) {
  n = Number(n) || 0;
  return n < 0 ? '-' + fmtRp(-n) : fmtRp(n);
}
// FITUR: Keuntungan per bulan 2026-12-31 — nama bulan kalender dari
// kunci 'YYYY-MM' kiriman server (mis. '2026-12' -> 'Desember 2026').
function fmtMonthLong(monthKey) {
  var months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  var parts = String(monthKey || '').split('-');
  if (parts.length !== 2) return String(monthKey || '');
  return (months[Number(parts[1]) - 1] || parts[1]) + ' ' + parts[0];
}
function fmtDateShort(dateStr) {
  var months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  var parts = String(dateStr || '').split('-');
  if (parts.length !== 3) return String(dateStr || '');
  return Number(parts[2]) + ' ' + (months[Number(parts[1]) - 1] || parts[1]);
}
async function renderAdminProfit(view) {
  if (!profitDate) profitDate = todayWibStr();
  try {
    profitData = await api('/profit?date=' + encodeURIComponent(profitDate));
  } catch (e) {
    toast('Gagal memuat keuntungan: ' + e.message, false);
  }
  view.innerHTML = profitHtml();
}
function profitHtml() {
  var d = profitData;
  var html = '<h1>Keuntungan</h1>';
  if (!d) return html + '<div class="card"><p>Data keuntungan belum bisa dimuat.</p></div>';
  var day = d.day || { kasir: {}, online: {}, total: {}, unknownItems: [] };
  function aggRow(label, agg, bold) {
    var tag = bold ? 'b' : 'span';
    return '<tr><td><' + tag + '>' + label + '</' + tag + '></td>' +
      '<td class="kanan">' + fmtRp(agg.omzet || 0) + '</td>' +
      '<td class="kanan"><b>' + fmtProfit(agg.profit || 0) + '</b></td></tr>';
  }
  // FITUR: Keuntungan per bulan 2026-12-31 — kartu total bulan kalender
  // berjalan di paling atas (itu yang dicari Andrik), lalu daftar ringkas
  // 6 bulan terakhir. Baris tanpa harga modal tetap dilaporkan sebagai
  // belum terhitung, sama seperti kartu per hari.
  var monthly = d.monthly || [];
  var curMonth = monthly.length ? monthly[monthly.length - 1] : null;
  if (curMonth) {
    html += '<div class="card"><h2>Keuntungan bulan ini</h2>' +
      '<p class="muted" style="margin:2px 0">' + esc(fmtMonthLong(curMonth.month)) + '</p>' +
      '<div style="font-size:26px;font-weight:800;color:var(--green-dark)">' +
      fmtProfit((curMonth.total || {}).profit || 0) + '</div>' +
      '<table class="tbl"><thead><tr><th>Sumber</th><th class="kanan">Omzet</th><th class="kanan">Keuntungan</th></tr></thead><tbody>' +
      aggRow('Kasir', curMonth.kasir || {}) +
      aggRow('Pesanan online', curMonth.online || {}) +
      aggRow('Total', curMonth.total || {}, true) +
      '</tbody></table>' +
      '<p class="muted">Total satu bulan kalender. Ongkir pesanan online tidak dihitung. Penjualan/pesanan yang dibatalkan tidak dihitung.</p>';
    if (curMonth.total && curMonth.total.unknownLines > 0) {
      html += '<div class="warn-box">Ada ' + curMonth.total.unknownLines + ' baris penjualan senilai ' +
        fmtRp(curMonth.total.unknownOmzet) + ' bulan ini yang keuntungannya <b>belum terhitung</b> karena harga modalnya belum diisi: ' +
        (curMonth.unknownItems || []).map(function (u) { return esc(u.name) + ' × ' + u.qty; }).join(', ') +
        '. Isi harga modalnya di menu Barang.</div>';
    }
    html += '</div>';

    html += '<div class="card"><h2>Keuntungan per bulan</h2>' +
      '<table class="tbl"><thead><tr><th>Bulan</th><th class="kanan">Kasir</th><th class="kanan">Online</th><th class="kanan">Total</th></tr></thead><tbody>' +
      monthly.slice().reverse().map(function (e) {
        var isCur = e.month === curMonth.month;
        return '<tr' + (isCur ? ' class="tbl-selected"' : '') + '>' +
          '<td>' + esc(fmtMonthLong(e.month)) + (isCur ? ' (bulan ini)' : '') +
          ((e.total && e.total.unknownLines) ? ' <span class="muted" title="Ada baris belum terhitung">*</span>' : '') + '</td>' +
          '<td class="kanan">' + fmtProfit((e.kasir || {}).profit || 0) + '</td>' +
          '<td class="kanan">' + fmtProfit((e.online || {}).profit || 0) + '</td>' +
          '<td class="kanan"><b>' + fmtProfit((e.total || {}).profit || 0) + '</b></td></tr>';
      }).join('') + '</tbody></table>' +
      '<p class="muted">6 bulan terakhir. Tanda * = ada baris yang keuntungannya belum terhitung (harga modal kosong).</p></div>';
  }

  html += '<div class="card"><h2>Keuntungan per hari</h2>' +
    '<label>Tanggal</label><input type="date" value="' + esc(profitDate) + '" onchange="profitDateChange(this)">' +
    '<table class="tbl"><thead><tr><th>Sumber</th><th class="kanan">Omzet</th><th class="kanan">Keuntungan</th></tr></thead><tbody>' +
    aggRow('Kasir', day.kasir || {}) +
    aggRow('Pesanan online', day.online || {}) +
    aggRow('Total', day.total || {}, true) +
    '</tbody></table>' +
    '<p class="muted">Ongkir pesanan online tidak dihitung. Penjualan/pesanan yang dibatalkan tidak dihitung.</p>';
  if (day.total && day.total.unknownLines > 0) {
    html += '<div class="warn-box">Ada ' + day.total.unknownLines + ' baris penjualan senilai ' +
      fmtRp(day.total.unknownOmzet) + ' yang keuntungannya <b>belum terhitung</b> karena harga modalnya belum diisi: ' +
      (day.unknownItems || []).map(function (u) { return esc(u.name) + ' × ' + u.qty; }).join(', ') +
      '. Isi harga modalnya di menu Barang.</div>';
  }
  html += '</div>';

  var daily = (d.daily || []).slice(-profitDailyDays).slice().reverse();
  html += '<div class="card"><h2>Keuntungan harian</h2>' +
    '<div class="cat-row" style="padding-bottom:4px">' +
    [7, 30].map(function (n) {
      return '<button type="button" class="cat-chip' + (profitDailyDays === n ? ' active' : '') +
        '" onclick="profitDailyDays=' + n + ';render()">' + n + ' hari</button>';
    }).join('') + '</div>' +
    '<table class="tbl"><thead><tr><th>Tanggal</th><th class="kanan">Kasir</th><th class="kanan">Online</th><th class="kanan">Total</th></tr></thead><tbody>' +
    daily.map(function (e) {
      return '<tr' + (e.date === profitDate ? ' class="tbl-selected"' : '') +
        ' onclick="profitDate=\'' + e.date + '\';render()" style="cursor:pointer">' +
        '<td>' + fmtDateShort(e.date) + (e.date === d.today ? ' (hari ini)' : '') +
        (e.unknownLines ? ' <span class="muted" title="Ada baris belum terhitung">*</span>' : '') + '</td>' +
        '<td class="kanan">' + fmtProfit(e.kasirProfit) + '</td>' +
        '<td class="kanan">' + fmtProfit(e.onlineProfit) + '</td>' +
        '<td class="kanan"><b>' + fmtProfit(e.totalProfit) + '</b></td></tr>';
    }).join('') + '</tbody></table>' +
    '<p class="muted">Ketuk tanggal untuk melihat rinciannya. Tanda * = ada baris yang keuntungannya belum terhitung (harga modal kosong).</p></div>';

  var periodItems = (d.items && d.items[profitPeriod]) || [];
  html += '<div class="card"><h2>Keuntungan per barang</h2>' +
    '<div class="cat-row" style="padding-bottom:4px">' +
    [['today', 'Hari ini'], ['d7', '7 hari'], ['d30', '30 hari']].map(function (p) {
      return '<button type="button" class="cat-chip' + (profitPeriod === p[0] ? ' active' : '') +
        '" onclick="profitPeriod=\'' + p[0] + '\';render()">' + p[1] + '</button>';
    }).join('') + '</div>' +
    (periodItems.length
      ? '<table class="tbl"><thead><tr><th>Barang</th><th class="kanan">Terjual</th><th class="kanan">Omzet</th><th class="kanan">Keuntungan</th></tr></thead><tbody>' +
        periodItems.map(function (it) {
          return '<tr><td>' + esc(it.name) + '</td>' +
            '<td class="kanan">' + it.qty + '</td>' +
            '<td class="kanan">' + fmtRp(it.omzet) + '</td>' +
            '<td class="kanan">' + (it.profit === null
              ? '<span class="muted">belum terhitung</span>'
              : '<b>' + fmtProfit(it.profit) + '</b>' +
                (it.unknownQty > 0 ? '<br><span class="muted">sebagian belum terhitung</span>' : '')) +
            '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p class="muted">Belum ada penjualan pada periode ini.</p>') +
    '</div>';

  if (d.missingCostProducts && d.missingCostProducts.length) {
    html += '<div class="warn-box"><b>Harga modal belum diisi</b> untuk ' + d.missingCostProducts.length +
      ' barang: ' + d.missingCostProducts.map(function (p) { return esc(p.name); }).join(', ') +
      '. Keuntungan barang-barang ini belum terhitung — isi harga modalnya di menu Barang.</div>';
  }
  return html;
}
function profitDateChange(el) {
  profitDate = el.value || todayWibStr();
  render();
}

// ---------- Start ----------
// FITUR: Keamanan Admin — cek sesi dulu (login bila belum ada), baru render.
// FITUR: Live update tanpa refresh — polling global tiap 10 detik.
document.addEventListener('DOMContentLoaded', initAdminAuth);
initAdminAuth();
startLivePoll();
