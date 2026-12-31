/* tokoku — aplikasi WARGA (vanilla JS, tanpa framework / CDN).
   Hanya fitur warga: daftar/log in, belanja, keranjang, pesanan, saldo /
   top-up + QRIS, chat, akun. Tidak ada menu Admin di sini.
   Semua pemanggilan fetch mengikuti kontrak API di /api (lihat server).
   Komentar "// FITUR: ..." menandai blok fitur agar mudah di-porting. */
'use strict';

var WARGA_TABS = [['belanja', 'Belanja'], ['keranjang', 'Keranjang'], ['pesanan', 'Pesanan'], ['saldo', 'Saldo'], ['chat', 'Chat'], ['akun', 'Akun']];

// ---------- State ----------
var warga = null; // {id,name,phone,blok,houseNo,status,rejectReason,...}
var cart = [];    // [{productId, qty}]
var wargaTab = 'belanja';
var authView = 'login'; // 'login' | 'register'
var unreadWarga = 0;
var lastChatKey = '';
// FITUR: Live update tanpa refresh — polling 10 detik, snapshot terakhir
// tiap tab; tampilan hanya diperbarui bila data benar-benar berubah.
var liveTimer = null;
// FITUR: Performa 2026-11-14 — penjaga tumpang-tindih polling: bila satu
// siklus polling belum selesai (server lambat), siklus berikutnya dilewati
// supaya request tidak menumpuk di server.
var pollBusy = false;
var lastLive = { orders: '', balance: null, specialBalance: null, topupPending: null, warga: '', products: '', settings: '', unread: null };
var detailProductId = null;
var detailQty = 1;
// FITUR: Menu kategori di Belanja warga — kategori yang sedang dipilih
// ('Semua' = semua barang); dipertahankan saat etalase diperbarui polling
// maupun saat buka/tutup detail produk; keranjang tidak terpengaruh.
var shopCategory = 'Semua';
// FITUR: Pencarian barang warga 2026-12-20 — kata pencarian Belanja
// disimpan di state (bukan hanya di DOM) supaya render ulang/polling tidak
// mengosongkannya. Mengetik hanya memperbarui daftar + jumlah hasil, bukan
// seluruh tab, sehingga fokus dan posisi kursor tetap di kotak cari.
var wargaProductSearch = '';
// FITUR: Foto profil warga — foto yang dipilih saat daftar / di Akun,
// dikirim sebagai snapshot data URL (seperti foto barang/chat).
var pendingRegPhoto = null;
var pendingAccountPhoto = null;
// FITUR: Bukti pembayaran top-up — foto bukti yang dipilih di form
// top-up (opsional), dikirim bersama pengajuan.
var pendingTopupProof = null;

try {
  warga = JSON.parse(localStorage.getItem('tokoku_warga') || 'null');
  cart = JSON.parse(localStorage.getItem('tokoku_cart') || '[]');
} catch (e) { warga = null; cart = []; }
function saveLocal() {
  try {
    localStorage.setItem('tokoku_warga', JSON.stringify(warga));
    localStorage.setItem('tokoku_cart', JSON.stringify(cart));
  } catch (e) {}
}

// FITUR: Aturan saldo 2026-12-21 — saldo spesial warga yang sedang masuk
// (lot top-up yang belum kedaluwarsa, dihitung server dan dikirim pada
// respons login/polling). Harga spesial hanya berlaku bila saldo spesial
// menutup total harga spesial; selain itu harga normal untuk semuanya.
function wargaSpecialBalance() { return Number(warga && warga.specialBalance) || 0; }
function specialPriceNote() {
  var days = specialPriceDays();
  return days > 0
    ? 'Harga spesial berlaku ' + days + ' hari sejak top-up disetujui.'
    : 'Harga spesial berlaku untuk bayar pakai saldo.';
}
function isApproved(w) { if (!w) return false; var s = String(w.status || '').toLowerCase(); return s === 'approved' || s === 'verified' || s === 'active' || w.approved === 1 || w.approved === true || w.verified === 1; }
function isPending(w) { if (!w) return false; var s = String(w.status || '').toLowerCase(); return s === 'pending' || s === 'menunggu' || s === 'waiting'; }
function isRejected(w) { if (!w) return false; var s = String(w.status || '').toLowerCase(); return s === 'rejected' || s === 'ditolak'; }
function rejectReason(w) { return (w && (w.rejectReason || w.rejectionReason || w.reason)) || ''; }

// FITUR: segarkan data warga dari server tiap render — supaya status yang
// berubah di sisi admin (disetujui/ditolak) langsung terlihat tanpa log in ulang.
async function refreshWarga() {
  if (!warga || !warga.phone) return;
  try {
    var r = await api('/login', { method: 'POST', body: { phone: warga.phone } });
    if (r.found && r.warga) { warga = r.warga; saveLocal(); }
    // FITUR: Pengajuan hapus akun 2026-12-29 — akun sudah terhapus
    // (pengajuan disetujui Admin): keluar dari HP ini juga.
    else if (r && r.found === false) { warga = null; cart = []; saveLocal(); }
  } catch (e) {}
}

function setTab(t) {
  // Saklar saldo nonaktif: menu Saldo tidak ada; paksa kembali Belanja.
  wargaTab = (t === 'saldo' && !isSaldoEnabled()) ? 'belanja' : t;
  render();
}

// FITUR: lencana pesan belum dibaca (warga) — pakai loadChat (lite) supaya
// tidak mengunduh ulang gambar chat hanya untuk menghitung yang belum dibaca.
async function refreshUnread() {
  unreadWarga = 0;
  try {
    if (warga && warga.id) {
      var c = await loadChat(warga.id);
      unreadWarga = (c && c.unreadWarga) || 0;
    }
  } catch (e) {}
}

// FITUR: Live update tanpa refresh — polling tiap 10 detik untuk data
// tab yang sedang dibuka. Hanya memperbarui tampilan bila data
// benar-benar berubah (banding JSON.stringify dengan snapshot terakhir);
// posisi scroll dijaga; input chat tidak disentuh (hanya kotak pesan yang
// diganti bila ada pesan baru); formulir yang sedang diisi tidak dibangun
// ulang. Tanpa WebSocket (server tidak mendukungnya).
function startLivePoll() {
  if (liveTimer) return;
  liveTimer = setInterval(pollLive, 10000);
}
async function pollLive() {
  if (pollBusy) return; // FITUR: Performa — jangan tumpuk siklus polling bila siklus sebelumnya belum selesai
  if (!warga || !warga.phone) return;
  pollBusy = true;
  try {
    // FITUR: Performa — tiga fetch independen (status warga, chat, settings)
    // dijalankan PARALEL; sebelumnya berurutan dan masing-masing ~1 detik.
    var results = await Promise.all([
      api('/login', { method: 'POST', body: { phone: warga.phone } }).catch(function () { return null; }),
      loadChat(warga.id).catch(function () { return { messages: [], unreadWarga: 0 }; }),
      api('/settings').catch(function () { return null; })
    ]);
    var r = results[0];
    var c = results[1] || { messages: [], unreadWarga: 0 };
    var ssLive = results[2];
    // Status warga (disetujui/ditolak admin) — berlaku di semua tab.
    if (r && r.found && r.warga) {
      var wk = wargaKey([r.warga]);
      if (wk !== lastLive.warga) { warga = r.warga; saveLocal(); lastLive.warga = wk; render(); return; }
    } else if (r && r.found === false) {
      // FITUR: Pengajuan hapus akun 2026-12-29 — akun terhapus: keluar lokal.
      warga = null; cart = []; saveLocal(); render(); return;
    }
    if (!isApproved(warga)) return;
    // Lencana chat belum dibaca.
    var un = (c && c.unreadWarga) || 0;
    if (un !== lastLive.unread) { unreadWarga = un; lastLive.unread = un; renderNav(); }
    // FITUR: Status toko live — poll /api/settings di SEMUA tab (bukan
    // hanya Belanja); bila berubah, perbarui teks header + etalase /
    // keranjang tanpa refresh.
    if (ssLive) {
      var ssKey = JSON.stringify(ssLive);
      if (ssKey !== lastLive.settings) {
        var wasOpen = isStoreOpen();
        var wasSaldoEnabled = isSaldoEnabled();
        settings = ssLive;
        lastLive.settings = ssKey;
        // Saklar saldo berubah dari Admin: nav/harga/checkout/Akun harus
        // mengikuti tanpa refresh. Isian checkout yang sedang diketik
        // tidak ditimpa; server tetap menolak bayar saldo saat nonaktif.
        if (isSaldoEnabled() !== wasSaldoEnabled) {
          if (wargaTab === 'saldo' && !isSaldoEnabled()) wargaTab = 'belanja';
          if (!viewHasFormFocus()) { await render(); return; }
          renderNav();
        }
        var ssEl = $('storeStatus');
        if (ssEl) { ssEl.textContent = isStoreOpen() ? 'Toko Buka' : 'Toko Tutup'; ssEl.classList.toggle('closed', !isStoreOpen()); }
        if (isStoreOpen() !== wasOpen) {
          if (wargaTab === 'belanja') {
            await preserveScroll(function () { renderShop($('view')); updateCartBar(); });
          } else if (wargaTab === 'keranjang') {
            if (!viewHasFormFocus()) await preserveScroll(function () { renderCartView($('view')); });
          }
          updateCartBar();
        }
      }
    }
    if (wargaTab === 'belanja') {
      await loadProducts();
      if (productsKey() !== lastLive.products) {
        lastLive.products = productsKey();
        await preserveScroll(function () { renderShop($('view')); updateCartBar(); });
      }
    } else if (wargaTab === 'pesanan') {
      var orders = await loadOrderList('/warga/' + warga.id + '/orders', '');
      var ok = ordersKey(orders);
      if (ok !== lastLive.orders) {
        lastLive.orders = ok;
        await preserveScroll(function () { return renderWargaOrders($('view')); });
      }
    } else if (wargaTab === 'saldo') {
      // FITUR: Performa — saldo + status top-up paralel.
      var bs = await Promise.all([
        api('/warga/' + warga.id + '/balance').catch(function () { return null; }),
        api('/warga/' + warga.id + '/topup-status').catch(function () { return null; })
      ]);
      var bal = (bs[0] && bs[0].balance) || 0;
      var specBal = (bs[0] && bs[0].specialBalance) || 0;
      var pend = !!(bs[1] && bs[1].hasPending);
      if (bal !== lastLive.balance || specBal !== lastLive.specialBalance || pend !== lastLive.topupPending) {
        lastLive.balance = bal; lastLive.specialBalance = specBal; lastLive.topupPending = pend;
        if (viewHasFormFocus()) return; // jangan hapus isian top-up yang sedang diketik
        await preserveScroll(function () { return renderSaldo($('view')); });
      }
    } else if (wargaTab === 'chat') {
      var key = (c.messages || []).map(function (m) { return m.id; }).join(',');
      if (key !== lastChatKey) {
        lastChatKey = key;
        var box = $('chatBox');
        if (box) {
          var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
          box.innerHTML = chatBubblesHtml(c.messages || [], 'warga') || '<p class="muted">Belum ada pesan. Sapa toko di bawah.</p>';
          if (nearBottom) box.scrollTop = box.scrollHeight;
        }
      }
    } else if (wargaTab === 'keranjang') {
      await loadProducts();
      if (productsKey() !== lastLive.products) {
        lastLive.products = productsKey();
        if (viewHasFormFocus()) return;
        await preserveScroll(function () { renderCartView($('view')); });
      }
    }
  } catch (e) { /* polling gagal (mis. offline sesaat) — coba lagi 10 detik berikut */ }
  finally { pollBusy = false; }
}

async function render() {
  // FITUR: Performa — empat fetch independen dijalankan PARALEL; sebelumnya
  // berurutan sehingga satu klik menu menunggu 4-6 detik (settings + produk
  // 2,1 MB + login + chat). Produk memakai pola lite-dulu (loadProducts).
  await Promise.all([loadSettings(), loadProducts(), refreshWarga(), refreshUnread()]);
  var ss = $('storeStatus');
  if (ss) { ss.textContent = isStoreOpen() ? 'Toko Buka' : 'Toko Tutup'; ss.classList.toggle('closed', !isStoreOpen()); }
  await refreshUnread();
  if (wargaTab === 'saldo' && !isSaldoEnabled()) wargaTab = 'belanja';
  renderNav();
  var view = $('view');
  if (!warga || !isApproved(warga)) { renderAuth(view); }
  else if (wargaTab === 'belanja') renderShop(view);
  else if (wargaTab === 'keranjang') renderCartView(view);
  else if (wargaTab === 'pesanan') await renderWargaOrders(view);
  else if (wargaTab === 'saldo') await renderSaldo(view);
  else if (wargaTab === 'chat') await renderWargaChat(view);
  else if (wargaTab === 'akun') renderAccount(view);
  updateCartBar();
  // FITUR: Layar loading awal — sembunyikan splash hijau setelah render
  // pertama selesai (render berikutnya tidak berpengaruh).
  hideSplash();
  // FITUR: Live update tanpa refresh — catat snapshot data saat ini supaya
  // polling 10 detik hanya membangun ulang bila ada yang berubah.
  // (orders/saldo dicatat di renderWargaOrders/renderSaldo.)
  // FITUR: Performa — snapshot memakai kunci murah (tanpa bytes gambar).
  lastLive.warga = wargaKey(warga ? [warga] : []);
  lastLive.products = productsKey();
  lastLive.settings = JSON.stringify(settings);
  lastLive.unread = unreadWarga;
}

function renderNav() {
  var nav = $('bottomNav'); if (!nav) return;
  nav.innerHTML = WARGA_TABS.filter(function (t) { return t[0] !== 'saldo' || isSaldoEnabled(); }).map(function (t) {
    var badge = '';
    if (t[0] === 'chat' && unreadWarga > 0) badge = '<span class="badge">' + unreadWarga + '</span>';
    if (t[0] === 'keranjang' && cart.length > 0) badge = '<span class="badge">' + cart.reduce(function (a, c) { return a + c.qty; }, 0) + '</span>';
    return '<button type="button" class="' + (wargaTab === t[0] ? 'active' : '') + '" onclick="setTab(\'' + t[0] + '\')">' + badge + esc(t[1]) + '</button>';
  }).join('');
}

// FITUR: log in / daftar warga (blok placeholder "mawar", nomor rumah "AA01")
function renderAuth(view) {
  var html = '';
  if (warga && isPending(warga)) {
    html = '<div class="card"><h1>Menunggu verifikasi</h1><p>Halo, <b>' + esc(warga.name) + '</b>. Pendaftaranmu sedang menunggu verifikasi admin toko. Silakan cek lagi nanti.</p>' +
      '<p class="muted">Nomor HP: ' + esc(warga.phone) + ' · Blok ' + esc(warga.blok) + ' No. ' + esc(warga.houseNo) + '</p>' +
      '<button type="button" class="btn btn-secondary btn-block" onclick="logout()">Keluar / ganti nomor</button></div>';
  } else if (warga && isRejected(warga)) {
    html = '<div class="card"><h1>Pendaftaran ditolak</h1><div class="notice error">Alasan: ' + esc(rejectReason(warga) || 'Tidak ada keterangan.') + '</div>' +
      '<p>Silakan daftar ulang dengan data yang benar, atau hubungi toko.</p>' +
      '<button type="button" class="btn btn-block" onclick="logout()">Daftar ulang</button></div>';
  } else if (authView === 'register') {
    html = '<div class="card"><h1>Daftar sebagai Warga Perum GKR</h1>' +
      '<form onsubmit="doRegister(event)">' +
      '<label>Nama</label><input id="regName" required placeholder="Nama lengkap">' +
      '<label>Nomor HP</label><input id="regPhone" required inputmode="tel" placeholder="cth. 0812xxxxxxx">' +
      '<label>Blok</label><input id="regBlok" required placeholder="mawar">' +
      '<label>Nomor rumah</label><input id="regHouse" required placeholder="AA01">' +
      '<label>Foto profil (opsional)</label><input type="file" accept="image/*" onchange="onRegPhotoChange(this)">' +
      '<div id="regPhotoPreview" class="img-preview"></div>' +
      '<button type="submit" class="btn btn-block">Kirim Pendaftaran</button></form>' +
      '<p style="text-align:center"><button type="button" class="linklike" onclick="authView=\'login\';render()">Sudah terdaftar? Log In</button></p></div>';
  } else {
    html = '<div class="card"><h1>Log In Warga</h1><p class="muted">Masuk dengan nomor HP yang sudah terdaftar &amp; terverifikasi.</p>' +
      // FITUR: Login sidik jari Warga — tombol tampil bila browser mendukung
      // WebAuthn (passkey dicari di HP ini); form nomor HP tetap cadangan.
      (passkeySupported()
        ? '<button type="button" class="btn btn-primary btn-block" onclick="doWargaPasskeyLogin()">Masuk dengan sidik jari</button>' +
          '<p class="muted" style="text-align:center">atau masuk pakai nomor HP</p>'
        : '') +
      '<form onsubmit="doLogin(event)"><label>Nomor HP</label><input id="loginPhone" required inputmode="tel" placeholder="cth. 0812xxxxxxx">' +
      '<button type="submit" class="btn btn-block">Masuk</button></form>' +
      '<p style="text-align:center"><button type="button" class="linklike" onclick="authView=\'register\';render()">Belum terdaftar? Daftar di sini</button></p></div>';
  }
  view.innerHTML = html;
  updateCartBar();
}

async function doLogin(e) {
  e.preventDefault();
  var phone = $('loginPhone').value.trim();
  if (!phone) return;
  try {
    var r = await api('/login', { method: 'POST', body: { phone: phone } });
    if (!r.found || !r.warga) { toast('Nomor belum terdaftar. Silakan daftar dulu.', false); authView = 'register'; render(); return; }
    warga = r.warga; saveLocal();
    if (isApproved(warga)) { toast('Selamat datang, ' + warga.name + '!'); wargaTab = 'belanja'; }
    else if (isPending(warga)) toast('Pendaftaranmu masih menunggu verifikasi admin.');
    else if (isRejected(warga)) toast('Pendaftaran ditolak: ' + rejectReason(warga), false);
    render();
  } catch (err) { toast('Gagal log in: ' + err.message, false); }
}

async function doRegister(e) {
  e.preventDefault();
  var body = { name: $('regName').value.trim(), phone: $('regPhone').value.trim(), blok: $('regBlok').value.trim(), houseNo: $('regHouse').value.trim(), photo: pendingRegPhoto || undefined };
  if (!body.name || !body.phone || !body.blok || !body.houseNo) { toast('Lengkapi semua data pendaftaran.', false); return; }
  try {
    var r = await api('/register', { method: 'POST', body: body });
    // FITUR: nomor sudah terdaftar → "Masuk sebagai [nama]"
    if (r.alreadyRegistered && r.warga) {
      warga = r.warga; saveLocal();
      toast('Nomor ini sudah terdaftar. Masuk sebagai ' + r.warga.name + '.');
      render(); return;
    }
    warga = r.warga || body; saveLocal();
    pendingRegPhoto = null;
    toast('Pendaftaran terkirim. Menunggu verifikasi admin.');
    render();
  } catch (err) { toast('Gagal mendaftar: ' + err.message, false); }
}

// FITUR: Foto profil warga — pilih foto saat daftar (pratinjau) / di Akun.
// FITUR: Foto diperkecil sebelum dikirim (max 800px) — lihat readImageFile.
function onRegPhotoChange(input) {
  var f = input.files && input.files[0]; if (!f) return;
  readImageFile(f, 800, 0.82, function (dataUrl) {
    if (!dataUrl) return;
    pendingRegPhoto = dataUrl; var pv = $('regPhotoPreview'); if (pv) pv.innerHTML = '<img src="' + esc(pendingRegPhoto) + '" alt="Pratinjau foto profil">';
  });
}
function onAccountPhotoChange(input) {
  var f = input.files && input.files[0]; if (!f) return;
  readImageFile(f, 800, 0.82, function (dataUrl) {
    if (!dataUrl) return;
    pendingAccountPhoto = dataUrl; var pv = $('accountPhotoPreview'); if (pv) pv.innerHTML = '<img src="' + esc(pendingAccountPhoto) + '" alt="Pratinjau foto profil">';
  });
}
async function saveProfilePhoto() {
  if (!pendingAccountPhoto) { toast('Pilih foto dulu.', false); return; }
  try {
    var r = await api('/warga/' + warga.id + '/profile', { method: 'PUT', body: { photo: pendingAccountPhoto } });
    warga = r; saveLocal(); pendingAccountPhoto = null;
    toast('Foto profil tersimpan.');
    render();
  } catch (err) { toast('Gagal menyimpan foto: ' + err.message, false); }
}
async function removeProfilePhoto() {
  try {
    var r = await api('/warga/' + warga.id + '/profile', { method: 'PUT', body: { photo: null } });
    warga = r; saveLocal(); pendingAccountPhoto = null;
    toast('Foto profil dihapus.');
    render();
  } catch (err) { toast('Gagal menghapus foto: ' + err.message, false); }
}

function logout() { warga = null; cart = []; saveLocal(); authView = 'login'; wargaTab = 'belanja'; render(); toast('Kamu sudah keluar.'); }

// FITUR: Login sidik jari Warga 2026-12-20 — passkey WebAuthn per warga.
// Daftar sekali dari menu Akun setelah masuk pakai nomor HP; sesudah itu
// masuk cukup sidik jari (discoverable credential di HP ini), tanpa isi
// nomor. Login nomor HP tetap jadi cadangan. Status terdaftar datang dari
// field passkeyEnabled pada respons /api/login.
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
async function doWargaPasskeyLogin() {
  var guidance = 'Sidik jari belum terdaftar di HP ini. Masuk pakai nomor HP dulu, lalu daftarkan di menu Akun.';
  try {
    var opts = await api('/warga/passkey/login/options', { method: 'POST', body: {} });
    var cred = await navigator.credentials.get({
      publicKey: {
        challenge: b64urlToBuf(opts.challenge),
        rpId: opts.rpId,
        userVerification: opts.userVerification || 'required',
        timeout: opts.timeout || 60000
      }
    });
    if (!cred) { toast(guidance, false); return; }
    var r = await api('/warga/passkey/login/verify', {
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
    if (!r.found || !r.warga) { toast(guidance, false); return; }
    warga = r.warga; saveLocal();
    if (isApproved(warga)) { toast('Selamat datang, ' + warga.name + '!'); wargaTab = 'belanja'; }
    else if (isPending(warga)) toast('Pendaftaranmu masih menunggu verifikasi admin.');
    else if (isRejected(warga)) toast('Pendaftaran ditolak: ' + rejectReason(warga), false);
    render();
  } catch (e) {
    // Tidak ada passkey di HP / dibatalkan / credential tidak dikenal server
    // -> arahkan masuk nomor HP dulu. Kunci rate-limit ditampilkan apa adanya.
    if (e && /Terlalu banyak/.test(e.message || '')) toast(e.message, false);
    else toast(guidance, false);
  }
}
// Daftarkan sidik jari HP ini untuk akun warga yang sedang masuk.
async function registerWargaPasskey() {
  try {
    var opts = await api('/warga/' + warga.id + '/passkey/register/options', { method: 'POST', body: {} });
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
    await api('/warga/' + warga.id + '/passkey/register/verify', {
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
    warga.passkeyEnabled = true; saveLocal();
    toast('Sidik jari terdaftar. Berikutnya masuk cukup sidik jari.');
    render();
  } catch (e) {
    if (e && e.name === 'InvalidStateError') {
      // HP ini sudah punya passkey untuk akun ini (excludeCredentials).
      warga.passkeyEnabled = true; saveLocal();
      toast('Sidik jari HP ini sudah terdaftar.');
      render();
    } else if (e && e.name === 'NotAllowedError') {
      toast('Pendaftaran sidik jari dibatalkan.', false);
    } else {
      toast('Gagal mendaftarkan sidik jari: ' + ((e && e.message) || e), false);
    }
  }
}
function openWargaPasskeyRemove() {
  openConfirmModal({
    title: 'Hapus sidik jari?',
    message: 'Setelah dihapus, masuk kembali memakai nomor HP. Sidik jari bisa didaftarkan lagi kapan pun dari menu Akun.',
    confirmText: 'Ya, hapus sidik jari',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/warga/' + warga.id + '/passkey/remove', { method: 'POST', body: {} });
        warga.passkeyEnabled = false; saveLocal();
        toast('Sidik jari dihapus.');
        render();
      } catch (e) { toast('Gagal menghapus sidik jari: ' + e.message, false); }
    }
  });
}

// FITUR: katalog Belanja + toko tutup + harga saldo
// FITUR: Pencarian barang warga — saring etalase yang sudah dimuat di
// klien berdasarkan nama atau kategori (sebagian kata, beberapa kata,
// tidak peka huruf besar/kecil), bekerja bersama chip kategori terpilih
// (hasil harus cocok pencarian DAN kategori). Hanya barang tampil yang
// disaring — barang tersembunyi tidak pernah muncul. Barcode memang
// tidak ada di payload warga dan tidak ditambahkan untuk pencarian ini.
function shopCategoryOf(p) { return (p.category || '').trim() || 'Lainnya'; }
function filteredShopProducts() {
  var all = visibleProducts();
  var list = shopCategory === 'Semua' ? all : all.filter(function (p) { return shopCategoryOf(p) === shopCategory; });
  var query = String(wargaProductSearch || '').trim().toLowerCase();
  if (!query) return list;
  var terms = query.split(/\s+/);
  return list.filter(function (p) {
    var haystack = [p.name || '', shopCategoryOf(p)].join(' ').toLowerCase();
    return terms.every(function (term) { return haystack.indexOf(term) !== -1; });
  });
}
function shopListHtml() {
  var list = filteredShopProducts();
  if (!list.length) {
    return '<div class="card"><p>' + (String(wargaProductSearch || '').trim()
      ? 'Tidak ada barang yang cocok.'
      : 'Tidak ada barang di kategori ini.') + '</p></div>';
  }
  var cards = list.map(function (p) {
    var inCart = cart.find(function (c) { return String(c.productId) === String(p.id); });
    var qty = inCart ? inCart.qty : 0;
    // FITUR: Aturan saldo — E>0: harga spesial seperti biasa. E=0: harga
    // normal yang berlaku, harga spesial hanya catatan kecil.
    var special = '';
    if (p.specialPrice != null && Number(p.specialPrice) > 0) {
      // Saklar saldo nonaktif: harga spesial TETAP ditampilkan sebagai
      // penarik minat (permintaan Andrik), dengan keterangan jujur
      // "segera" karena top-up/bayar saldo belum bisa dipakai.
      special = !isSaldoEnabled()
        ? '<div class="product-special">Harga spesial saldo — segera: ' + fmtRp(p.specialPrice) + '</div>'
        : (wargaSpecialBalance() > 0
          ? '<div class="product-special">Harga saldo: ' + fmtRp(p.specialPrice) + '</div>'
          : '<div class="muted" style="font-size:12px">Harga spesial saldo: ' + fmtRp(p.specialPrice) +
            (specialPriceDays() > 0 ? ' (saldo ' + specialPriceDays() + ' hari terakhir)' : ' (bayar pakai saldo)') + '</div>');
    }
    var cardImg = photoSrc(p.imageHash, p.image);
    var stockEmpty = Number(p.stock || 0) <= 0;
    return '<div class="product-card' + (stockEmpty ? ' stock-empty' : '') + '">' +
      // FITUR: Klik gambar produk — buka detail produk (foto besar, harga,
      // stok, pilih jumlah, tambah ke keranjang). Tombol +/- cepat tetap ada.
      // FITUR: Skala 2026-11-14 — foto lewat /api/img/:hash (cache HP) +
      // loading="lazy" (baru diunduh saat di-scroll ke layar).
      (cardImg ? '<img src="' + esc(cardImg) + '" alt="' + esc(p.name) + '" class="clickable" loading="lazy" onclick="openProductDetail(' + JSON.stringify(p.id) + ')" onerror="this.style.display=\'none\'">' : '') +
      '<div class="product-name" style="cursor:pointer" onclick="openProductDetail(' + JSON.stringify(p.id) + ')">' + esc(p.name) + '</div>' +
      '<div class="product-price">' + fmtRp(p.price) + '</div>' + special +
      (stockEmpty ? '<div><span class="stock-empty-badge">Stok habis</span></div>' : '') +
      (p.category ? '<div class="muted" style="font-size:12px">' + esc(p.category) + '</div>' : '') +
      '<div class="qty-row"><button type="button" onclick="changeQty(' + JSON.stringify(p.id) + ',-1)" aria-label="Kurangi">−</button><b>' + qty + '</b>' +
      '<button type="button"' + (stockEmpty ? ' disabled' : '') + ' onclick="changeQty(' + JSON.stringify(p.id) + ',1)" aria-label="Tambah">+</button>' +
      '<button type="button" class="btn btn-small" style="margin-left:auto"' + (stockEmpty ? ' disabled' : '') + ' onclick="changeQty(' + JSON.stringify(p.id) + ',1)">+ Keranjang</button></div></div>';
  }).join('');
  return '<div class="product-grid">' + cards + '</div>';
}
function updateShopList() {
  var list = $('shopList');
  if (list) list.innerHTML = shopListHtml();
  var count = $('shopSearchCount');
  if (count) count.textContent = filteredShopProducts().length + ' barang';
  var clear = $('wargaProductSearchClear');
  if (clear) clear.hidden = !wargaProductSearch;
}
function wargaProductSearchInput(el) {
  wargaProductSearch = el.value;
  updateShopList();
}
function clearWargaProductSearch() {
  wargaProductSearch = '';
  var input = $('wargaProductSearch');
  if (input) {
    input.value = '';
    input.focus();
  }
  updateShopList();
}
function renderShop(view) {
  if (!isStoreOpen()) {
    view.innerHTML = '<div class="shop-wrap"><div class="card"><h1>Maaf, tokoku sedang tutup</h1><p>Toko sedang tutup. Etalase dan pemesanan tidak tersedia saat ini. Silakan kembali lagi saat toko buka.</p></div></div>';
    return;
  }
  // FITUR: Pencarian barang warga — render ulang penuh (polling data
  // berubah / ganti kategori / tambah keranjang) tidak boleh merebut
  // fokus dari kotak cari yang sedang diketik: catat fokus + posisi
  // kursor sebelum innerHTML diganti, pulihkan sesudahnya.
  var active = document.activeElement;
  var searchFocus = null;
  if (active && active.id === 'wargaProductSearch') {
    searchFocus = { start: active.selectionStart, end: active.selectionEnd };
  }
  var all = visibleProducts();
  // FITUR: Menu kategori di Belanja warga (2026-11-08) — chip per kategori
  // dari barang yang tampil + jumlah barangnya. Daftar diambil otomatis
  // dari data (kategori baru muncul sendiri, kategori yang barangnya sudah
  // tidak ada hilang sendiri); barang tanpa kategori masuk "Lainnya".
  // Hanya barang yang tampil yang dihitung — barang tersembunyi tidak
  // memunculkan kategori.
  var counts = {};
  var cats = [];
  all.forEach(function (p) {
    var c = shopCategoryOf(p);
    if (counts[c] == null) { counts[c] = 0; cats.push(c); }
    counts[c]++;
  });
  // Bila kategori yang dipilih sudah tidak ada barangnya (mis. Admin
  // menyembunyikan semuanya), kembali ke "Semua" supaya grid tidak kosong.
  if (shopCategory !== 'Semua' && counts[shopCategory] == null) shopCategory = 'Semua';
  var chips = '<div class="cat-row">' +
    '<button type="button" class="cat-chip' + (shopCategory === 'Semua' ? ' active' : '') + '" onclick="setShopCategory(\'Semua\')">Semua (' + all.length + ')</button>' +
    cats.map(function (c) {
      return '<button type="button" class="cat-chip' + (shopCategory === c ? ' active' : '') + '" onclick="setShopCategory(' + jsQuote(c) + ')">' + esc(c) + ' (' + counts[c] + ')</button>';
    }).join('') + '</div>';
  // FITUR: Pencarian barang warga — kotak cari di atas chip kategori,
  // jumlah hasil di bawah chip; nilai input dipulihkan dari state.
  view.innerHTML = '<div class="shop-wrap"><h1>Belanja</h1>' +
    '<div class="product-search-row shop-search-row">' +
    '<input id="wargaProductSearch" type="search" placeholder="Cari barang…" value="' + esc(wargaProductSearch) + '" oninput="wargaProductSearchInput(this)" autocomplete="off">' +
    '<button id="wargaProductSearchClear" type="button" class="btn btn-secondary product-search-clear" aria-label="Hapus pencarian" title="Hapus pencarian" onclick="clearWargaProductSearch()"' + (wargaProductSearch ? '' : ' hidden') + '>×</button>' +
    '</div>' + chips +
    '<p id="shopSearchCount" class="muted product-search-count shop-search-count">' + filteredShopProducts().length + ' barang</p>' +
    '<div id="shopList">' + shopListHtml() + '</div></div>';
  if (searchFocus) {
    var input = $('wargaProductSearch');
    if (input) {
      input.focus();
      try { input.setSelectionRange(searchFocus.start, searchFocus.end); } catch (e) {}
    }
  }
}
// FITUR: Menu kategori — pilih kategori lalu gambar ulang etalase.
// Keranjang tidak disentuh; pilihan tersimpan di shopCategory sehingga
// tetap saat polling memperbarui etalase maupun saat buka/tutup detail.
function setShopCategory(c) { shopCategory = c; render(); }
// Kutip string untuk atribut onclick="...('...')" — JSON.stringify tidak
// bisa dipakai di sini karena tanda petik gandanya memutus atribut HTML.
function jsQuote(s) { return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; }

function changeQty(productId, delta) {
  var p = findProduct(productId); if (!p) return;
  var item = cart.find(function (c) { return String(c.productId) === String(productId); });
  var cur = item ? item.qty : 0;
  var next = cur + delta;
  if (next > Number(p.stock || 0)) { toast('Stok ' + p.name + ' tidak cukup.', false); return; }
  if (next <= 0) cart = cart.filter(function (c) { return String(c.productId) !== String(productId); });
  else if (item) item.qty = next; else cart.push({ productId: productId, qty: next });
  saveLocal(); render();
}

// FITUR: Detail produk — klik gambar/nama di katalog membuka modal berisi
// foto besar, nama, harga normal + harga spesial saldo, stok, kategori,
// pilihan jumlah, lalu tombol "Tambah ke keranjang" dengan jumlah itu.
// Tombol +/- cepat di kartu produk tetap berfungsi seperti biasa.
function openProductDetail(productId) {
  var p = findProduct(productId); if (!p) return;
  detailProductId = p.id;
  var inCart = cart.find(function (c) { return String(c.productId) === String(p.id); });
  detailQty = inCart ? inCart.qty : 1;
  if (detailQty < 1) detailQty = 1;
  if (detailQty > Number(p.stock || 0)) detailQty = Math.max(Number(p.stock || 0), 0);
  renderProductDetail();
}
function renderProductDetail() {
  var p = findProduct(detailProductId); if (!p) { closeModal(); return; }
  var stock = Number(p.stock || 0);
  var special = '';
  if (p.specialPrice != null && Number(p.specialPrice) > 0) {
    special = !isSaldoEnabled()
      ? '<div class="product-detail-special">Harga spesial saldo — segera: ' + fmtRp(p.specialPrice) + '</div>' +
        '<p class="muted">Fitur saldo belum aktif; saat ini bayar tunai/QRIS memakai harga normal.</p>'
      : (wargaSpecialBalance() > 0
        ? '<div class="product-detail-special">Harga spesial bayar pakai saldo: ' + fmtRp(p.specialPrice) + '</div>'
        : '<p class="muted">Harga spesial bayar pakai saldo: ' + fmtRp(p.specialPrice) + '. ' + esc(specialPriceNote()) + '</p>');
  }
  var detailImg = photoSrc(p.imageHash, p.image);
  openModal('<h2>' + esc(p.name) + '</h2>' +
    (detailImg ? '<img src="' + esc(detailImg) + '" alt="' + esc(p.name) + '" class="product-detail-img" onerror="this.style.display=\'none\'">' : '') +
    '<div class="product-detail-price">' + fmtRp(p.price) + '</div>' + special +
    (stock <= 0 ? '<div><span class="stock-empty-badge">Stok habis</span></div>' : '') +
    (p.category ? '<p class="muted">Kategori: ' + esc(p.category) + '</p>' : '') +
    '<div class="detail-qty-row"><button type="button"' + (stock <= 0 ? ' disabled' : '') + ' onclick="detailChangeQty(-1)" aria-label="Kurangi jumlah">−</button><b id="detailQtyVal">' + detailQty + '</b>' +
    '<button type="button"' + (stock <= 0 ? ' disabled' : '') + ' onclick="detailChangeQty(1)" aria-label="Tambah jumlah">+</button></div>' +
    '<button type="button" class="btn btn-block"' + (stock <= 0 ? ' disabled' : '') + ' onclick="detailAddToCart()">Tambah ke keranjang</button>');
}
function detailChangeQty(delta) {
  var p = findProduct(detailProductId); if (!p) return;
  var next = detailQty + delta;
  if (next < 1) next = 1;
  if (next > Number(p.stock || 0)) { toast('Stok ' + p.name + ' tidak cukup.', false); return; }
  detailQty = next;
  var el = $('detailQtyVal'); if (el) el.textContent = detailQty;
}
function detailAddToCart() {
  var p = findProduct(detailProductId); if (!p) return;
  var item = cart.find(function (c) { return String(c.productId) === String(p.id); });
  if (detailQty > Number(p.stock || 0)) { toast('Stok ' + p.name + ' tidak cukup.', false); return; }
  if (item) item.qty = detailQty; else cart.push({ productId: p.id, qty: detailQty });
  saveLocal(); closeModal();
  toast(p.name + ' × ' + detailQty + ' masuk keranjang.');
  render();
}

function cartLines(payment, useSpecial) {
  // useSpecial: harga spesial benar-benar berlaku (saldo spesial menutup
  // total harga spesial). Tanpa itu bayar saldo memakai harga normal,
  // sama seperti hitungan server.
  var pricePayment = (isSaldoEnabled() && payment === 'saldo' && useSpecial) ? 'saldo' : 'tunai';
  return cart.map(function (c) {
    var p = findProduct(c.productId); if (!p) return null;
    return { p: p, qty: c.qty, price: effPrice(p, pricePayment), sub: effPrice(p, pricePayment) * c.qty };
  }).filter(Boolean);
}
function cartSubtotal(payment, useSpecial) {
  return cartLines(payment, useSpecial).reduce(function (a, l) { return a + l.sub; }, 0);
}
function deliveryFeeFor(method, payment) {
  if (method !== 'antar') return 0;
  if (isSaldoEnabled() && payment === 'saldo' && settings.freeShippingBalance) return 0;
  return Number(settings.deliveryFee) || 0;
}

// FITUR: bilah keranjang melayang (safe-area, di atas nav bawah)
function updateCartBar() {
  var bar = $('cartBar'); if (!bar) return;
  if (!warga || !isApproved(warga) || wargaTab !== 'belanja' || cart.length === 0 || !isStoreOpen()) { bar.hidden = true; bar.innerHTML = ''; return; }
  var total = cartLines('tunai').reduce(function (a, l) { return a + l.sub; }, 0);
  var count = cart.reduce(function (a, c) { return a + c.qty; }, 0);
  bar.hidden = false;
  bar.innerHTML = '<div><b>' + count + ' barang</b><br><span>' + fmtRp(total) + '</span></div>' +
    '<button type="button" class="btn" onclick="setTab(\'keranjang\')">Lihat Keranjang</button>';
}

// FITUR: Keranjang — antar/ambil + slot jam + catatan + saldo/tunai + ongkir
// FITUR: Harga spesial saldo di keranjang (2026-11-08) — baris barang
// memakai harga sesuai cara bayar yang dipilih: bila bayar pakai saldo dan
// barang punya harga spesial, tampil harga spesial (harga normal dicoret)
// + catatan "Harga spesial saldo". Sebelumnya baris barang selalu memakai
// harga normal walau total ringkasan sudah memakai harga spesial.
function cartItemsHtml(payment, useSpecial) {
  var lines = cartLines(payment, useSpecial);
  return lines.map(function (l) {
    var hasSpecial = isSaldoEnabled() && payment === 'saldo' && useSpecial && l.p.specialPrice != null && Number(l.p.specialPrice) > 0;
    var priceTxt = hasSpecial
      ? '<s class="muted">' + fmtRp(l.p.price) + '</s> ' + fmtRp(l.price)
      : fmtRp(l.price);
    var note = hasSpecial ? '<br><span class="product-special">Harga spesial saldo (normal ' + fmtRp(l.p.price) + ')</span>' : '';
    return '<div class="list-item row-between"><div><b>' + esc(l.p.name) + '</b><br><span class="muted">' + priceTxt + ' × ' + l.qty + '</span>' + note + '</div>' +
      '<div class="row"><button type="button" class="btn btn-secondary btn-small" onclick="changeQty(' + JSON.stringify(l.p.id) + ',-1)">−</button><b>' + l.qty + '</b>' +
      '<button type="button" class="btn btn-secondary btn-small" onclick="changeQty(' + JSON.stringify(l.p.id) + ',1)">+</button></div></div>';
  }).join('');
}
function renderCartView(view) {
  if (!isStoreOpen()) { view.innerHTML = '<div class="card"><h1>Maaf, tokoku sedang tutup</h1><p>Pemesanan tidak tersedia saat toko tutup.</p></div>'; return; }
  if (!cart.length || !cartLines('tunai').length) { view.innerHTML = '<div class="card"><h1>Keranjang</h1><p>Keranjangmu masih kosong. Yuk belanja dulu.</p><button type="button" class="btn btn-block" onclick="setTab(\'belanja\')">Ke Belanja</button></div>'; return; }
  view.innerHTML = '<div class="card"><h1>Keranjang</h1><div id="cartItems"></div></div>' +
    '<div class="card"><h2>Pengiriman</h2>' +
    '<label><input type="radio" name="method" value="antar" checked style="width:auto"> Diantar ke rumah</label>' +
    '<label><input type="radio" name="method" value="ambil" style="width:auto"> Ambil di toko (gratis ongkir)</label>' +
    '<label>Jam antar / ambil (wajib pilih)</label><select id="slotSel">' + SLOTS.map(function (s) { return '<option>' + s + '</option>'; }).join('') + '</select>' +
    '<label>Catatan untuk toko</label><input id="orderNote" placeholder="cth. Tolong di taruh di kranjang paket">' +
    '<h2>Pembayaran</h2>' +
    (isSaldoEnabled()
      ? '<label><input type="radio" name="payment" value="saldo" checked style="width:auto"> Bayar pakai saldo</label>' +
        '<label><input type="radio" name="payment" value="tunai" style="width:auto"> Bayar tunai</label>'
      : '<label><input type="radio" name="payment" value="tunai" checked style="width:auto"> Bayar tunai</label>') +
    '<div id="tunaiNote" class="notice" hidden>Mohon bayar dengan uang pas</div>' +
    '<div id="cartSummary"></div>' +
    '<button type="button" class="btn btn-block" onclick="submitOrder()">Pesan Sekarang</button></div>';
  // Perbarui baris barang + ringkasan + catatan tunai sesuai pilihan saat ini
  var upd = function () {
    var method = (document.querySelector('input[name="method"]:checked') || {}).value || 'antar';
    var payment = (document.querySelector('input[name="payment"]:checked') || {}).value || (isSaldoEnabled() ? 'saldo' : 'tunai');
    var fee = deliveryFeeFor(method, payment);
    // FITUR: Aturan saldo — harga spesial hanya bila saldo spesial
    // menutup total harga spesial (termasuk ongkir), sama seperti server.
    var specialSub = cartSubtotal('saldo', true);
    var normalSub = cartSubtotal('tunai', false);
    var useSpecial = isSaldoEnabled() && payment === 'saldo' && wargaSpecialBalance() >= specialSub + fee;
    var itemsEl = $('cartItems');
    if (itemsEl) itemsEl.innerHTML = cartItemsHtml(payment, useSpecial);
    var sub = useSpecial ? specialSub : normalSub;
    var freeNote = (method === 'antar' && isSaldoEnabled() && payment === 'saldo' && settings.freeShippingBalance) ? 'GRATIS (bayar pakai saldo)' : fmtRp(fee);
    var tn = $('tunaiNote'); if (tn) tn.hidden = payment !== 'tunai';
    var warn = '';
    if (isSaldoEnabled() && payment === 'saldo') {
      var bal = Number(warga && warga.balance) || 0;
      if (useSpecial) {
        warn = '<div class="notice ok">Harga spesial saldo berlaku. Saldo harga spesial Kamu ' + fmtRp(wargaSpecialBalance()) + '.</div>';
      } else if (specialSub < normalSub) {
        warn = '<div class="warn-box"><b>Harga normal berlaku.</b> Saldo harga spesial Kamu ' +
          fmtRp(wargaSpecialBalance()) + ', kurang dari total harga spesial ' + fmtRp(specialSub + fee) + '. ' +
          esc(specialPriceNote()) + ' Top-up lagi untuk mendapat harga spesial.' +
          (bal < normalSub + fee ? '<br>Saldo Kamu ' + fmtRp(bal) + ' juga kurang untuk total ini.' : '') + '</div>';
      }
    }
    var sum = $('cartSummary');
    if (sum) sum.innerHTML = warn +
      '<div class="row-between" style="margin-top:10px"><span>Subtotal</span><b>' + fmtRp(sub) + '</b></div>' +
      '<div class="row-between"><span>Ongkir</span><b>' + freeNote + '</b></div>' +
      '<div class="row-between"><span>Total</span><b>' + fmtRp(sub + fee) + '</b></div>' +
      (isSaldoEnabled() && payment === 'saldo'
        ? '<p class="muted">Saldo: ' + fmtRp(Number(warga && warga.balance) || 0) +
          ' · Saldo harga spesial: ' + fmtRp(wargaSpecialBalance()) + '</p>'
        : '');
  };
  document.querySelectorAll('input[name="method"],input[name="payment"]').forEach(function (el) { el.addEventListener('change', upd); });
  upd();
}

async function submitOrder() {
  if (!warga) { toast('Silakan log in dulu.', false); return; }
  var method = (document.querySelector('input[name="method"]:checked') || {}).value;
  var payment = (document.querySelector('input[name="payment"]:checked') || {}).value;
  var slot = ($('slotSel') || {}).value || '';
  var note = ($('orderNote') || {}).value || '';
  if (!method) { toast('Pilih Diantar ke rumah atau Ambil di toko.', false); return; }
  if (!slot) { toast('Pilih jam antar/ambil.', false); return; }
  if (!payment) { toast('Pilih cara bayar.', false); return; }
  if (!cart.length) { toast('Keranjang masih kosong.', false); return; }
  try {
    var r = await api('/orders', { method: 'POST', body: { wargaId: warga.id, items: cart.map(function (c) { return { productId: c.productId, qty: c.qty }; }), method: method, slot: slot, payment: payment, note: note } });
    cart = []; saveLocal();
    toast('Pesanan berhasil dibuat' + (r.order && r.order.id ? ' (#' + r.order.id + ')' : '') + '.');
    wargaTab = 'pesanan'; render();
  } catch (err) { toast('Gagal membuat pesanan: ' + err.message, false); }
}

// FITUR: Pesanan warga — batalkan hanya bila status Baru
async function renderWargaOrders(view) {
  var orders = [];
  try { orders = await loadOrderList('/warga/' + warga.id + '/orders', ''); } catch (e) { toast('Gagal memuat pesanan: ' + e.message, false); }
  if (!Array.isArray(orders)) orders = [];
  lastLive.orders = ordersKey(orders);
  var html = '<h1>Pesanan Saya</h1>';
  if (!orders.length) html += '<div class="card"><p>Belum ada pesanan.</p></div>';
  orders.forEach(function (o) {
    // PERBAIKAN: status server lowercase ('baru'); bandingkan lowercase,
    // tampilkan label kapital (sebelumnya tombol Batalkan tidak pernah muncul).
    var rawStatus = orderStatusRaw(o.status);
    var status = orderStatusLabel(rawStatus);
    // FITUR: Gambar barang di pesanan — dari snapshot di data pesanan
    // (orderItemsHtml), tetap tampil walau barang diubah/dihapus admin.
    html += '<div class="card"><div class="row-between"><b>Pesanan #' + esc(o.id) + '</b><span class="status-pill status-' + esc(rawStatus) + '">' + esc(status) + '</span></div>' +
      '<p class="muted">' + fmtDate(o.createdAt || o.date) + ' · ' + esc(o.method === 'antar' ? 'Diantar' : 'Ambil di toko') + ' · ' + esc(o.slot || '') + ' · ' + esc(o.payment === 'saldo' ? 'Saldo' : 'Tunai') + '</p>' +
      orderItemsHtml(o.items) + '<p><b>Total: ' + fmtRp(o.total) + '</b></p>' +
      (rawStatus === 'baru' ? '<button type="button" class="btn btn-danger btn-small" onclick="cancelOrder(' + o.id + ')">Batalkan pesanan</button>' : '') +
      (rawStatus === 'diproses' ? '<p class="muted">Pesanan sedang diproses, tidak bisa dibatalkan.</p>' : '') +
      (rawStatus === 'diantar' ? '<p class="muted">Pesanan sedang diantar ke rumah.</p>' : '') + '</div>';
  });
  view.innerHTML = html;
}
// FITUR: Batalkan pesanan — modal konfirmasi buatan sendiri (openConfirmModal),
// bukan confirm() bawaan browser (layar gelap + "tokoku-a642.onrender.com menyatakan").
async function cancelOrder(orderId) {
  openConfirmModal({
    title: 'Batalkan pesanan?',
    message: 'Stok dikembalikan dan saldo (bila dibayar pakai saldo) dikembalikan.',
    confirmText: 'Ya, batalkan pesanan',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/orders/' + orderId + '/cancel', { method: 'POST', body: { wargaId: warga.id } });
        toast('Pesanan dibatalkan.');
        render();
      } catch (err) { toast('Gagal membatalkan: ' + err.message, false); }
    }
  });
}

// FITUR: Saldo — peringatan tidak bisa diuangkan, QRIS, form top-up / pengajuan menunggu
async function renderSaldo(view) {
  if (!isSaldoEnabled()) { wargaTab = 'belanja'; renderShop(view); return; }
  var balance = 0, specialBalance = 0, specialExpiresAt = null, hasPending = false;
  // FITUR: Performa — saldo + status top-up paralel (sebelumnya berurutan).
  var bs = await Promise.all([
    api('/warga/' + warga.id + '/balance').catch(function () { return null; }),
    api('/warga/' + warga.id + '/topup-status').catch(function () { return null; })
  ]);
  balance = (bs[0] && bs[0].balance) || 0;
  specialBalance = (bs[0] && bs[0].specialBalance) || 0;
  specialExpiresAt = (bs[0] && bs[0].specialExpiresAt) || null;
  hasPending = !!(bs[1] && bs[1].hasPending);
  lastLive.balance = balance; lastLive.specialBalance = specialBalance; lastLive.topupPending = hasPending;
  // FITUR: Aturan saldo — tampilkan saldo + saldo harga spesial beserta
  // masa berlakunya supaya warga paham kapan harga spesialnya habis.
  var specialLine = specialBalance > 0
    ? '<p style="margin:8px 0 0">Saldo harga spesial: <b>' + fmtRp(specialBalance) + '</b>' +
      (specialExpiresAt ? ' (berlaku sampai ' + esc(fmtDateOnly(specialExpiresAt)) + ')' : '') + '</p>'
    : '<p class="muted" style="margin:8px 0 0">Saldo harga spesial: <b>' + fmtRp(0) + '</b>. ' +
      esc(specialPriceNote()) + ' Top-up untuk mendapat harga spesial.</p>';
  var html = '<h1>Saldo Saya</h1><div class="card"><div class="muted">Saldo tokoku</div><h1 id="saldoValue" style="font-size:28px">' + fmtRp(balance) + '</h1>' + specialLine + '</div>' +
    // FITUR: Peringatan saldo — teks PERSIS seperti yang diminta, di bawah
    // angka saldo dan di atas formulir top-up, sebagai kotak peringatan.
    '<div class="warn-box">Saldo tokoku tidak dapat di uangkan kembali. Saldo hanya bisa di pakai untuk belanja di tokoku, jadi isi secukupnya sesuai kebutuhan belanja Kamu</div>' +
    '<div class="card"><h2>Bayar top-up dengan QRIS</h2>' +
    '<img src="qris.jpg" alt="QRIS Toko Khayla" class="qris-img" onerror="this.style.display=\'none\'">' +
    '<p><b>QRIS Toko Khayla</b><br>NMID: ID1022215364889 · A01<br><span class="muted">Scan pakai aplikasi bank / e-wallet.</span></p></div>';
  if (hasPending) {
    html += '<div class="notice"><b>Ada pengajuan top-up yang menunggu persetujuan admin.</b><br>Kamu belum bisa mengajukan top-up baru sampai pengajuan sebelumnya disetujui atau ditolak.</div>';
  } else {
    var minTopup = Number(settings.minTopup) || 0;
    html += '<div class="card"><h2>Isi saldo</h2><form onsubmit="submitTopup(event)">' +
      '<label>Nominal (Rp)</label><input id="topupAmount" type="number" min="' + (minTopup > 0 ? minTopup : 1000) + '" step="1000" required placeholder="cth. 50000">' +
      // FITUR: Aturan saldo — keterangan minimal top-up + masa berlaku
      // harga spesial, mengikuti pengaturan Admin.
      '<p class="muted">' + (minTopup > 0 ? 'Minimal top-up ' + fmtRp(minTopup) + '. ' : '') +
      esc(specialPriceNote()) + '</p>' +
      '<label>Metode</label><select id="topupMethod" onchange="toggleTopupProof(this.value)"><option value="qris">QRIS</option><option value="transfer">Transfer</option><option value="tunai">Tunai</option></select>' +
      // FITUR: Bukti pembayaran top-up — lampirkan foto bukti transfer /
      // struk (opsional) supaya verifikasi admin lebih cepat; tidak
      // diperlukan bila bayar tunai di toko. Foto diperkecil otomatis.
      '<div id="topupProofWrap"><label>Bukti pembayaran (opsional)</label><input type="file" accept="image/*" onchange="onTopupProofChange(this)">' +
      '<div id="topupProofPreview" class="img-preview"></div></div>' +
      '<button type="submit" class="btn btn-block">Ajukan top-up</button></form></div>';
  }
  view.innerHTML = html;
}
function toggleTopupProof(method) {
  var w = $('topupProofWrap'); if (w) w.style.display = method === 'tunai' ? 'none' : '';
  if (method === 'tunai') { pendingTopupProof = null; var pv = $('topupProofPreview'); if (pv) pv.innerHTML = ''; }
}
function onTopupProofChange(input) {
  var f = input.files && input.files[0]; if (!f) return;
  readImageFile(f, 1200, 0.85, function (dataUrl) {
    if (!dataUrl) return;
    pendingTopupProof = dataUrl; var pv = $('topupProofPreview'); if (pv) pv.innerHTML = '<img src="' + esc(pendingTopupProof) + '" alt="Pratinjau bukti pembayaran"><br><button type="button" class="btn btn-secondary btn-small" onclick="pendingTopupProof=null;document.getElementById(\'topupProofPreview\').innerHTML=\'\'">Hapus bukti</button>';
  });
}
async function submitTopup(e) {
  e.preventDefault();
  if (!isSaldoEnabled()) { toast('Fitur saldo warga sedang nonaktif.', false); return; }
  var amount = Number(($('topupAmount') || {}).value) || 0;
  var method = ($('topupMethod') || {}).value || 'qris';
  if (amount <= 0) { toast('Masukkan nominal top-up yang benar.', false); return; }
  var minTopup = Number(settings.minTopup) || 0;
  if (minTopup > 0 && amount < minTopup) {
    toast('Minimal top-up ' + fmtRp(minTopup) + '.', false);
    return;
  }
  try {
    await api('/topup', { method: 'POST', body: { wargaId: warga.id, amount: amount, method: method, proof: pendingTopupProof || undefined } });
    pendingTopupProof = null;
    toast('Pengajuan top-up terkirim. Menunggu persetujuan admin.');
    render();
  } catch (err) { toast('Gagal mengajukan top-up: ' + err.message, false); }
}

// FITUR: Chat warga — teks + gambar (lampirkan, pratinjau, gelembung), lencana belum dibaca
async function renderWargaChat(view) {
  var data = { messages: [], unreadWarga: 0 };
  try { data = await loadChat(warga.id); } catch (e) { toast('Gagal memuat chat: ' + e.message, false); }
  var msgs = data.messages || [];
  lastChatKey = msgs.map(function (m) { return m.id; }).join(',');
  view.innerHTML = '<h1>Chat Toko</h1><div class="card"><div class="chat-box" id="chatBox">' +
    (msgs.length ? chatBubblesHtml(msgs, 'warga') : '<p class="muted">Belum ada pesan. Sapa toko di bawah.</p>') + '</div>' +
    '<div id="chatPreview" class="img-preview"></div>' +
    '<div class="chat-input-row"><label class="btn btn-secondary btn-small" style="padding:9px 12px">📎<input type="file" accept="image/*" hidden onchange="onChatImageChange(this)"></label>' +
    '<input type="text" id="chatText" placeholder="Tulis pesan..." onkeydown="if(event.key===\'Enter\')sendWargaChat()">' +
    '<button type="button" class="btn" onclick="sendWargaChat()">Kirim</button></div></div>';
  try { await api('/chat/' + warga.id + '/read', { method: 'POST', body: { by: 'warga' } }); unreadWarga = 0; renderNav(); } catch (e) {}
  // FITUR: Live update tanpa refresh — polling chat ditangani polling global
  // 10 detik (pollLive): hanya kotak pesan yang diganti bila ada pesan baru,
  // input ketik tidak disentuh.
}
async function sendWargaChat() { await sendChat('warga', warga.id); }

function renderAccount(view) {
  // FITUR: Foto profil warga — foto besar di Akun (atau inisial bila belum
  // pasang foto); ganti/hapus foto dari sini, tersimpan ke server.
  view.innerHTML = '<h1>Akun Saya</h1><div class="card">' +
    '<div class="warga-row">' + avatarHtml(warga, 'avatar-lg') + '<div class="warga-info"><b>' + esc(warga.name) + '</b><br>' + esc(warga.phone) + '<br>Blok ' + esc(warga.blok) + ' No. ' + esc(warga.houseNo) + '<br>Status: ' + esc(warga.status || 'terverifikasi') + '</div></div>' +
    // FITUR: Aturan saldo — saldo + saldo harga spesial di Akun
    // (disembunyikan saat saklar saldo nonaktif; data tetap tersimpan).
    (isSaldoEnabled()
      ? '<p>Saldo: <b>' + fmtRp(Number(warga.balance) || 0) + '</b><br>Saldo harga spesial: <b>' + fmtRp(wargaSpecialBalance()) + '</b>' +
        (wargaSpecialBalance() > 0 && warga.specialExpiresAt
          ? ' (berlaku sampai ' + esc(fmtDateOnly(warga.specialExpiresAt)) + ')'
          : (wargaSpecialBalance() > 0 ? '' : '. ' + esc(specialPriceNote()))) + '</p>'
      : '') +
    '<label>Foto profil</label><input type="file" accept="image/*" onchange="onAccountPhotoChange(this)">' +
    '<div id="accountPhotoPreview" class="img-preview"></div>' +
    '<div class="row"><button type="button" class="btn btn-small" onclick="saveProfilePhoto()">Simpan foto profil</button>' +
    ((warga.photo || warga.photoHash) ? '<button type="button" class="btn btn-secondary btn-small" onclick="removeProfilePhoto()">Hapus foto</button>' : '') + '</div>' +
    // FITUR: Login sidik jari Warga — status + daftar/hapus passkey HP ini.
    // Daftar hanya bisa dari sini (sudah masuk nomor HP); sesudah terdaftar
    // masuk cukup sidik jari, nomor HP tetap jadi cadangan.
    '<p>Sidik jari: <b>' + (warga.passkeyEnabled ? 'Terdaftar' : 'Belum terdaftar') + '</b></p>' +
    (passkeySupported()
      ? '<p class="muted">' + (warga.passkeyEnabled
          ? 'Masuk bisa cukup pakai sidik jari HP ini, tanpa isi nomor HP. Nomor HP tetap bisa dipakai sebagai cadangan.'
          : 'Daftarkan sidik jari HP ini supaya berikutnya masuk cukup sidik jari, tanpa isi nomor HP.') + '</p>' +
        '<button type="button" class="btn btn-secondary btn-block" onclick="registerWargaPasskey()">Daftarkan sidik jari</button>' +
        (warga.passkeyEnabled
          ? '<button type="button" class="btn btn-secondary btn-block" onclick="openWargaPasskeyRemove()">Hapus sidik jari</button>'
          : '')
      : '<p class="muted">Browser ini tidak mendukung sidik jari</p>') +
    // FITUR: Pengajuan hapus akun warga 2026-12-29 — hanya warga sendiri
    // yang bisa mengajukan dari sini; Admin menyetujui/menolaknya.
    (warga.deleteRequestedAt
      ? '<div class="notice error">Pengajuan hapus akun menunggu persetujuan Admin (diajukan ' +
        esc(fmtDate(warga.deleteRequestedAt)) + '). Akun masih aktif sampai Admin menyetujui.' +
        (isSaldoEnabled() && Number(warga.balance) > 0
          ? ' Sisa saldomu sebesar <b>' + fmtRp(Number(warga.balance)) + '</b> bisa diambil di toko sebelum akun dihapus.'
          : '') + '</div>' +
        '<button type="button" class="btn btn-secondary btn-block" onclick="cancelDeleteAccountRequest()">Batalkan pengajuan</button>'
      : '<button type="button" class="btn btn-danger btn-block" onclick="openDeleteAccountRequest()">Ajukan hapus akun</button>') +
    '<button type="button" class="btn btn-secondary btn-block" onclick="logout()">Log Out</button></div>';
}

// FITUR: Pengajuan hapus akun warga 2026-12-29
function openDeleteAccountRequest() {
  var balance = Number(warga.balance) || 0;
  openConfirmModal({
    title: 'Ajukan hapus akun?',
    message: 'Pengajuan ini dikirim ke Admin. Setelah disetujui Admin, akunmu terhapus permanen dan tidak bisa dipakai lagi (nomor HP bisa didaftarkan ulang sebagai akun baru).' +
      (isSaldoEnabled() && balance > 0
        ? ' Sisa saldomu sebesar ' + fmtRp(balance) + ' bisa diambil di toko sebelum akun dihapus.'
        : ''),
    confirmText: 'Ya, ajukan hapus akun',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        var r = await api('/warga/' + warga.id + '/delete-request', { method: 'POST', body: {} });
        warga.deleteRequestedAt = r.deleteRequestedAt; saveLocal();
        toast('Pengajuan hapus akun terkirim. Menunggu persetujuan Admin.');
        render();
      } catch (err) { toast('Gagal mengajukan: ' + err.message, false); }
    }
  });
}
async function cancelDeleteAccountRequest() {
  try {
    await api('/warga/' + warga.id + '/delete-request/cancel', { method: 'POST', body: {} });
    warga.deleteRequestedAt = null; saveLocal();
    toast('Pengajuan hapus akun dibatalkan.');
    render();
  } catch (err) { toast('Gagal membatalkan pengajuan: ' + err.message, false); }
}

// ===== Tahun Baru 2027 — kembang api bergerak di banner warga =====
// Pilihan Andrik 2026-12-31 (desain "Malam Kembang Api" + "Kasih gambar
// kembang api yang bisa bergerak"). Animasi canvas ringan: roket naik
// lalu meledak jadi percikan warna-warni yang jatuh perlahan, berulang.
// Partikel dibatasi supaya HP tetap ringan; animasi jeda saat tab tidak
// terlihat / banner keluar layar; prefers-reduced-motion hanya bintang
// diam. Canvas pointer-events:none (style.css) jadi klik/scroll aman.
// Mencabut tema: hapus blok ini + banner/canvas/kelas ny2027 di
// warga.html + blok "Tahun Baru 2027" di style.css.
function initNyFireworks() {
  var canvas = document.getElementById('nyFireworks');
  if (!canvas || !canvas.getContext) return;
  var ctx = canvas.getContext('2d');
  var COLORS = ['#ffd75e', '#f5c542', '#7dd3fc', '#f9a8d4', '#c4b5fd', '#86efac', '#ffffff'];
  var MAX_PARTICLES = 220;
  var W = 0, H = 0, stars = [], rockets = [], particles = [];
  var rafId = null, lastLaunch = 0, nextLaunchIn = 250, lastFrame = 0;
  var bannerVisible = true;
  var motionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

  function makeStars() {
    stars = [];
    var n = Math.max(24, Math.min(70, Math.round(W / 7)));
    for (var i = 0; i < n; i++) {
      stars.push({
        x: Math.random() * W, y: Math.random() * H,
        r: Math.random() * 1.3 + 0.4, a: Math.random() * 0.55 + 0.3
      });
    }
  }
  function drawStars() {
    ctx.save();
    for (var i = 0; i < stars.length; i++) {
      ctx.globalAlpha = stars[i].a;
      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.arc(stars[i].x, stars[i].y, stars[i].r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
  // Keadaan diam untuk prefers-reduced-motion: bintang + dua ledakan
  // beku, digambar sekali tanpa animasi.
  function drawStill() {
    ctx.clearRect(0, 0, W, H);
    drawStars();
    [[0.24, 0.34, '#ffd75e'], [0.76, 0.26, '#f9a8d4']].forEach(function (b) {
      var cx = W * b[0], cy = H * b[1];
      ctx.save();
      ctx.strokeStyle = b[2]; ctx.globalAlpha = 0.85; ctx.lineWidth = 1.6;
      for (var i = 0; i < 18; i++) {
        var ang = (i / 18) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * 7, cy + Math.sin(ang) * 7);
        ctx.lineTo(cx + Math.cos(ang) * 24, cy + Math.sin(ang) * 24);
        ctx.stroke();
      }
      ctx.restore();
    });
  }
  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = rect.width; H = rect.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    makeStars();
    if (reducedMotion()) drawStill();
  }
  function reducedMotion() { return !!(motionQuery && motionQuery.matches); }
  function launch(now) {
    if (rockets.length >= 3) return;
    rockets.push({
      x: W * (0.12 + Math.random() * 0.76),
      y: H + 4,
      vy: -(H * 0.011 + Math.random() * H * 0.004),
      targetY: H * (0.16 + Math.random() * 0.3),
      color: COLORS[Math.floor(Math.random() * COLORS.length)]
    });
    lastLaunch = now;
    nextLaunchIn = 650 + Math.random() * 550;
  }
  function explode(r) {
    var count = 42 + Math.floor(Math.random() * 22);
    for (var i = 0; i < count && particles.length < MAX_PARTICLES; i++) {
      var ang = Math.random() * Math.PI * 2;
      var speed = 0.5 + Math.random() * 2.1;
      particles.push({
        x: r.x, y: r.y,
        vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed - 0.35,
        life: 1, decay: 0.008 + Math.random() * 0.01,
        r: Math.random() * 1.7 + 0.9,
        color: Math.random() < 0.75 ? r.color
          : COLORS[Math.floor(Math.random() * COLORS.length)]
      });
    }
  }
  function frame(now) {
    rafId = null;
    if (document.hidden || !bannerVisible || reducedMotion()) return;
    var dt = lastFrame ? Math.min((now - lastFrame) / 16.7, 3) : 1;
    lastFrame = now;
    if (!rockets.length || now - lastLaunch >= nextLaunchIn) launch(now);
    ctx.clearRect(0, 0, W, H);
    drawStars();
    rockets = rockets.filter(function (r) {
      r.y += r.vy * dt;
      ctx.save();
      ctx.globalAlpha = 0.95; ctx.fillStyle = r.color;
      ctx.beginPath(); ctx.arc(r.x, r.y, 2, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 0.4;
      ctx.beginPath(); ctx.arc(r.x, r.y + 7, 1.4, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      if (r.y <= r.targetY) { explode(r); return false; }
      return true;
    });
    particles = particles.filter(function (p) {
      p.vy += 0.035 * dt;           // gravitasi: percikan jatuh perlahan
      p.vx *= 0.985; p.vy *= 0.99;  // hambatan udara
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.life -= p.decay * dt;
      if (p.life <= 0) return false;
      ctx.save();
      ctx.globalAlpha = Math.max(p.life, 0);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
      return true;
    });
    rafId = requestAnimationFrame(frame);
  }
  function start() {
    if (rafId != null || document.hidden || !bannerVisible) return;
    if (reducedMotion()) { drawStill(); return; }
    lastFrame = 0;
    rafId = requestAnimationFrame(frame);
  }
  function stop() {
    if (rafId != null) cancelAnimationFrame(rafId);
    rafId = null;
  }
  resize();
  window.addEventListener('resize', resize);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stop(); else start();
  });
  if (window.IntersectionObserver) {
    new IntersectionObserver(function (entries) {
      bannerVisible = entries[0].isIntersecting;
      if (bannerVisible) start(); else stop();
    }).observe(canvas);
  }
  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', function () {
      stop();
      if (reducedMotion()) drawStill(); else start();
    });
  }
  start();
}

// ---------- Start ----------
// FITUR: Live update tanpa refresh — polling global tiap 10 detik.
document.addEventListener('DOMContentLoaded', render);
render();
initNyFireworks(); // Tahun Baru 2027: kembang api bergerak di banner warga
startLivePoll();
