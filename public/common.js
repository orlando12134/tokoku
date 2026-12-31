/* tokoku — kode bersama aplikasi Warga & Admin (dipakai kedua halaman).
   Berisi: panggilan API, util format, toast, modal, muat settings/produk,
   dan kirim chat (teks + gambar). Tidak ada logika mode di sini.
   Komentar "// FITUR: ..." menandai blok fitur agar mudah di-porting. */
'use strict';

var API = '/api';
var SLOTS = ['09.00-10.00', '11.00-12.00', '16.00-17.00', '19.00-20.00'];

// FITUR: PWA — daftarkan service worker minimal (tanpa cache) supaya
// syarat install "Tambahkan ke Layar utama" terpenuhi. Pendaftaran bersifat
// menjaga: hanya mendaftar bila berkas /sw.js benar-benar tersaji (cek HEAD
// dulu), dan gagal diam-diam bila tidak ada — aplikasi tetap jalan normal
// tanpa service worker.
(function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  fetch('/sw.js', { method: 'HEAD' }).then(function (r) {
    if (!r.ok) return;
    return navigator.serviceWorker.register('/sw.js');
  }).catch(function () { /* abaikan: aplikasi tetap jalan tanpa SW */ });
})();

// ---------- State bersama ----------
var settings = { deliveryFee: 2000, freeShippingBalance: false, storeOpen: 1, minTopup: 50000, specialPriceDays: 30, saldoEnabled: 1 };
var products = [];
var chatPoll = null;
var pendingChatImage = null;
var reasonCb = null;

// ---------- Util ----------
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmtRp(n) { n = Number(n) || 0; return 'Rp' + n.toLocaleString('id-ID'); }
function fmtDate(d) { try { return new Date(d).toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (e) { return String(d || ''); } }
// FITUR: Aturan saldo 2026-12-21 — tanggal saja (WIB) untuk masa berlaku
// harga spesial, mis. "berlaku sampai 20 Jan 2027".
function fmtDateOnly(d) {
  try {
    return new Date(d).toLocaleDateString('id-ID', {
      day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta'
    });
  } catch (e) { return String(d || ''); }
}
function specialPriceDays() {
  var d = Number(settings && settings.specialPriceDays);
  return isFinite(d) ? d : 30;
}
function $(id) { return document.getElementById(id); }
function isStoreOpen() { return settings.storeOpen === 1 || settings.storeOpen === true || settings.storeOpen === '1'; }
// FITUR: Saklar saldo warga 2026-12-31 — bawaan AKTIF (perilaku lama).
// Hanya nilai 0/false/'0' eksplisit dari server yang menonaktifkan;
// saldo lama tidak dihapus, hanya fitur top-up/bayar saldo dimatikan.
function isSaldoEnabled() {
  return !(settings && (settings.saldoEnabled === 0 || settings.saldoEnabled === false || settings.saldoEnabled === '0'));
}
// FITUR: daftar barang pesanan disimpan sebagai JSON string di SQLite —
// API mengembalikan apa adanya, jadi parse dulu sebelum dipakai.
// FITUR: status pesanan di server lowercase
// ('baru','diproses','diantar','selesai','dibatalkan');
// tampilkan labelnya di UI. "diantar" hanya untuk antar ke rumah.
var ORDER_STATUS_LABEL = { baru: 'Baru', diproses: 'Diproses', diantar: 'Sedang diantar', selesai: 'Selesai', dibatalkan: 'Dibatalkan' };
function orderStatusLabel(s) { return ORDER_STATUS_LABEL[String(s || '').toLowerCase()] || String(s || ''); }
function orderStatusRaw(s) { return String(s || 'baru').toLowerCase(); }
function parseItems(o) {
  if (Array.isArray(o)) return o;
  if (typeof o === 'string') { try { return JSON.parse(o); } catch (e) { return []; } }
  return [];
}

// FITUR: Perkecil foto sebelum dikirim (2026-11-08) — foto kamera HP
// ukuran penuh (3-4MB) melebihi batas body JSON server (~5MB setelah
// base64) sehingga gagal tersimpan dan foto profil tidak pernah muncul.
// Baca file, perkecil lewat canvas (sisi terpanjang maxDim, JPEG quality),
// lalu serahkan data URL hasilnya ke cb.
// PERBAIKAN draft form barang (2026-12-20): data mentah besar TIDAK PERNAH
// dikembalikan. Data asli hanya boleh lewat bila dimensi dan ukuran file
// sama-sama kecil. Bila decode/canvas gagal (atau hasil encode masih sangat
// besar), coba sekali lagi dengan sisi terpanjang 600px; bila tetap gagal
// cb(null) supaya pemanggil menampilkan pesan, bukan mengirim file mentah.
function readImageFile(file, maxDim, quality, cb) {
  if (!file) { cb(null); return; }
  var done = false;
  function finish(dataUrl) {
    if (done) return;
    done = true;
    cb(dataUrl || null);
  }
  var reader = new FileReader();
  reader.onload = function () {
    var src = reader.result;
    if (typeof src !== 'string' || !src) { finish(null); return; }
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (!w || !h) { finish(null); return; }
      // Gambar kecil boleh apa adanya (mis. PNG kecil tetap PNG). Batas
      // ukuran file ikut dicek: PNG 1000x1000 bisa tetap beberapa MB.
      if (Math.max(w, h) <= maxDim && Number(file.size || 0) <= 512 * 1024) {
        finish(src);
        return;
      }
      function encode(limit, retried) {
        try {
          var scale = Math.min(1, limit / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
          var cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          var ctx = cv.getContext('2d');
          if (!ctx) throw new Error('Canvas tidak tersedia');
          ctx.drawImage(img, 0, 0, cw, ch);
          var out = cv.toDataURL('image/jpeg', quality);
          if (!out || out.indexOf('data:image/') !== 0) throw new Error('Hasil foto kosong');
          // Foto sangat ramai kadang tetap besar; perkecil sekali lagi
          // daripada mengirim payload yang berisiko ditolak server.
          if (out.length > 2000000 && !retried && limit > 600) { encode(600, true); return; }
          finish(out);
        } catch (e) {
          if (!retried && limit > 600) encode(600, true);
          else finish(null);
        }
      }
      encode(maxDim, false);
    };
    img.onerror = function () { finish(null); };
    img.src = src;
  };
  reader.onerror = function () { finish(null); };
  try { reader.readAsDataURL(file); } catch (e) { finish(null); }
}

// FITUR: Foto profil warga — foto bila ada, kalau belum pasang foto
// tampilkan lingkaran berisi inisial nama (avatar bawaan).
function initialsOf(name) {
  var parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  var init = parts.slice(0, 2).map(function (p) { return p.charAt(0).toUpperCase(); }).join('');
  return init || '?';
}
function avatarHtml(w, cls) {
  var name = (w && (w.name || w.wargaName)) || '?';
  // FITUR: Skala 2026-11-14 — foto lewat /api/img/:hash (cache HP) bila
  // hash ada; kalau tidak, pakai data URL yang tersedia.
  var photo = photoSrc((w && (w.photoHash || w.wargaPhotoHash)), (w && (w.photo || w.wargaPhoto)));
  var c = 'avatar' + (cls ? ' ' + cls : '');
  if (photo) return '<img src="' + esc(photo) + '" alt="Foto ' + esc(name) + '" class="' + c + '">';
  return '<span class="' + c + ' avatar-initials" aria-hidden="true">' + esc(initialsOf(name)) + '</span>';
}

// FITUR: Layar loading awal — sembunyikan splash hijau setelah render
// pertama selesai (dipanggil sekali; pengaman 15 detik ada di HTML).
var splashHidden = false;
function hideSplash() {
  if (splashHidden) return;
  splashHidden = true;
  var s = $('splash');
  if (s) s.hidden = true;
}

// FITUR: Live update tanpa refresh — jalankan ulang fn sambil menjaga
// posisi scroll halaman (dipakai saat polling menemukan data berubah).
function preserveScroll(fn) {
  var y = window.scrollY || 0;
  var r = fn();
  if (r && typeof r.then === 'function') {
    return r.then(function (v) { window.scrollTo(0, y); return v; });
  }
  window.scrollTo(0, y);
  return r;
}

// FITUR: Live update tanpa refresh — lewati pembaruan tampilan bila pengguna
// sedang mengetik di formulir pada layar yang sedang dibuka (supaya isian
// tidak hilang saat polling).
function viewHasFormFocus() {
  var a = document.activeElement;
  if (!a) return false;
  var tag = (a.tagName || '').toLowerCase();
  if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
  var view = $('view');
  return !!(view && view.contains(a));
}

// FITUR: Gelembung chat — dipakai warga & admin; pembaruan polling hanya
// mengganti isi kotak chat ini, input ketik tidak disentuh.
function chatBubblesHtml(msgs, mySender) {
  return (msgs || []).map(function (m) {
    var mine = m.sender === mySender;
    var mImg = photoSrc(m.imageHash, m.image);
    return '<div class="bubble' + (mine ? ' mine' : '') + '">' + (m.text ? esc(m.text) : '') + (mImg ? '<img src="' + esc(mImg) + '" alt="Gambar chat" loading="lazy">' : '') +
      '<div class="muted" style="font-size:11px">' + fmtDate(m.createdAt) + '</div></div>';
  }).join('');
}

// FITUR: Baris barang pesanan — foto diambil dari SNAPSHOT di data pesanan
// (it.image, disimpan server saat pesanan dibuat), bukan dari katalog saat
// ini; jadi gambar tetap tampil walau barang diubah/dihapus admin.
// Pesanan lama tanpa snapshot tampil tanpa gambar.
function orderItemsHtml(items) {
  var list = parseItems(items);
  if (!list.length) return '';
  return '<div class="order-items">' + list.map(function (it) {
    var p = findProduct(it.productId);
    var name = it.name || (p ? p.name : 'Barang #' + it.productId);
    var imgSrc = photoSrc(it.imageHash, it.image);
    var img = imgSrc ? '<img src="' + esc(imgSrc) + '" alt="' + esc(name) + '" loading="lazy" onerror="this.style.display=\'none\'">' : '';
    return '<div class="order-item">' + img + '<div class="order-item-info"><b>' + esc(name) + '</b><br><span class="muted">' + fmtRp(it.price) + ' × ' + it.qty + '</span></div>' +
      '<span class="order-item-price">' + fmtRp((Number(it.price) || 0) * (Number(it.qty) || 0)) + '</span></div>';
  }).join('') + '</div>';
}

// FITUR: pesan hasil (toast) untuk semua aksi penting
var toastTimer = null;
function toast(msg, ok) {
  var el = $('toast'); if (!el) return;
  el.textContent = msg; el.hidden = false;
  el.style.background = ok === false ? '#b91c1c' : '#111827';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.hidden = true; }, 4000);
}

// FITUR: Keamanan Admin — token sesi admin (localStorage tokoku_admin_token).
// Diatur admin.js setelah login; api() mengirimkannya sebagai Bearer agar
// endpoint admin yang dilindungi bisa diakses. Warga tidak punya token,
// endpoint warga tetap publik.
var adminToken = null;
try { adminToken = localStorage.getItem('tokoku_admin_token'); } catch (e) { adminToken = null; }
function setAdminToken(t) {
  adminToken = t || null;
  try {
    if (t) localStorage.setItem('tokoku_admin_token', t);
    else localStorage.removeItem('tokoku_admin_token');
  } catch (e) {}
}
// FITUR: Aplikasi Kasir terpisah 2026-12-20 — halaman kasir (/kasir)
// memakai token sesi kasir sendiri (localStorage tokoku_kasir_token),
// BUKAN token Admin, walau dibuka di HP yang sama dengan Admin (satu
// origin, localStorage bersama). kasir.js mengisi apiTokenOverride
// (string kosong = jangan kirim token apa pun); halaman Warga/Admin
// tidak mengisinya (null) sehingga perilaku lama tidak berubah.
var apiTokenOverride = null;
// FITUR: helper API JSON — semua endpoint persis kontrak /api, tanpa endpoint karangan
async function api(path, opts) {
  opts = opts || {};
  var headers = { 'Content-Type': 'application/json' };
  var token = (apiTokenOverride !== null) ? apiTokenOverride : adminToken;
  if (token) headers['Authorization'] = 'Bearer ' + token;
  var res = await fetch(API + path, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  var data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  // FITUR: Keamanan Admin — sesi ditolak server (401): admin.js mendefinisikan
  // onUnauthorized (bersihkan token + tampilkan layar login). Endpoint login
  // sendiri (password + sidik jari) dikecualikan (form login yang menangani
  // errornya). PERHATIAN:
  // path di sini TANPA awalan /api (pemanggil memakai '/admin/login',
  // bukan '/api/admin/login') — salah tulis di sini membuat layar login
  // ter-render ulang dan pesan error login hilang.
  if (res.status === 401 && path !== '/admin/login' && path !== '/admin/passkey/login/verify' &&
      path !== '/kasir/login' && path !== '/kasir/passkey/login/verify' && typeof onUnauthorized === 'function') {
    try { onUnauthorized(); } catch (e) {}
  }
  if (!res.ok) throw new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
  if (data && data.ok === false) throw new Error(data.error || 'Permintaan gagal');
  return data;
}

// FITUR: modal umum + modal alasan penolakan + modal konfirmasi.
// Modal memakai atribut hidden; CSS "[hidden]{display:none!important}" di
// style.css memastikan display:flex .modal-overlay tidak mengalahkannya
// (bug 2026-11-07: modal kosong menutupi layar dan tidak bisa ditutup).
function openModal(html, opts) {
  $('modalBody').innerHTML = html;
  $('modal').hidden = false;
  // FITUR: Modal konfirmasi — sembunyikan tombol Tutup bawaan supaya hanya
  // ada tombol aksi konfirmasi ("Ya, ..." / "Tidak jadi"); overlay memakai
  // warna hijau lembut, bukan gelap (lihat .modal-confirm di style.css).
  var overlay = $('modal');
  var closeBtn = document.querySelector('.modal-close');
  if (opts && opts.confirm) overlay.classList.add('modal-confirm'); else overlay.classList.remove('modal-confirm');
  if (closeBtn) closeBtn.style.display = (opts && opts.hideClose) ? 'none' : '';
}
function closeModal() {
  $('modal').hidden = true;
  $('modal').classList.remove('modal-confirm');
  $('modalBody').innerHTML = '';
  var closeBtn = document.querySelector('.modal-close');
  if (closeBtn) closeBtn.style.display = '';
  reasonCb = null;
  confirmCb = null;
}

// FITUR: Modal konfirmasi buatan sendiri — PENGGANTI confirm() bawaan
// browser (yang menampilkan layar gelap + "tokoku-a642.onrender.com
// menyatakan"). Dipakai untuk batalkan pesanan dan semua konfirmasi lain;
// tidak ada lagi window.confirm di kode.
// opts: { title, message, confirmText, cancelText, onConfirm }
var confirmCb = null;
function openConfirmModal(opts) {
  opts = opts || {};
  confirmCb = opts.onConfirm || null;
  openModal('<h2>' + esc(opts.title || 'Konfirmasi') + '</h2>' +
    (opts.message ? '<p>' + esc(opts.message) + '</p>' : '') +
    '<button type="button" class="btn btn-danger btn-block" onclick="submitConfirm()">' + esc(opts.confirmText || 'Ya') + '</button>' +
    '<button type="button" class="btn btn-secondary btn-block" onclick="closeModal()">' + esc(opts.cancelText || 'Tidak jadi') + '</button>',
    { confirm: true, hideClose: true });
}
async function submitConfirm() {
  var cb = confirmCb; closeModal();
  if (cb) await cb();
}
function openReasonModal(title, cb) {
  reasonCb = cb;
  openModal('<h2>' + esc(title) + '</h2><label>Alasan penolakan (akan ditampilkan ke warga)</label>' +
    '<textarea id="reasonText" rows="3" placeholder="Tulis alasan penolakan..."></textarea>' +
    '<button type="button" class="btn btn-danger btn-block" onclick="submitReason()">Tolak dengan alasan ini</button>');
}
async function submitReason() {
  var reason = ($('reasonText') || {}).value || '';
  if (!reason.trim()) { toast('Alasan penolakan wajib diisi.', false); return; }
  var cb = reasonCb; closeModal();
  if (cb) await cb(reason.trim());
}

function stopChatPoll() { if (chatPoll) { clearInterval(chatPoll); chatPoll = null; } }

async function loadSettings() { try { var s = await api('/settings'); if (s) settings = s; } catch (e) {} }

// FITUR: Performa 2026-11-14 — cache gambar beralamat hash (satu peta untuk
// semua gambar: foto produk, foto profil warga, snapshot item pesanan,
// gambar chat). Server mengirim hash MD5 12 karakter dari string data-URL
// gambar; bytes gambar hanya diunduh sekali per sesi lewat endpoint penuh,
// lalu dipakai ulang dari cache untuk endpoint lite. Gambar yang berubah
// (hash baru) otomatis diunduh ulang karena hash-nya tidak ada di cache.
var imgCache = {};
function cacheImage(dataUrl, hash) {
  if (dataUrl && hash) imgCache[hash] = dataUrl;
}
function cachedImage(hash) {
  return (hash && imgCache[hash]) || null;
}
// FITUR: Skala 2026-11-14 — foto disajikan sebagai file terpisah per hash
// (/api/img/<hash>, header cache immutable). Browser mengunduh tiap foto
// sekali saja lalu memakai ulang dari cache HP (seperti Shopee/Tokopedia).
// photoSrc(hash, dataUrl): pakai URL bila hash ada, kalau tidak pakai data
// URL yang tersedia (pratinjau upload / data lama sebelum backfill).
function imgUrl(hash) {
  if (!hash || !/^[0-9a-f]{12}$/.test(hash)) return null;
  return '/api/img/' + hash;
}
function photoSrc(hash, dataUrl) {
  return imgUrl(hash) || dataUrl || null;
}
// Gabungkan bytes gambar dari cache ke baris lite (baris yang sudah membawa
// bytes dari endpoint penuh sekaligus disimpan ke cache). Kembalikan true
// bila ada gambar yang masih hilang dan perlu diambil lewat endpoint penuh.
function mergeProductImages(list) {
  var missing = false;
  (list || []).forEach(function (p) {
    if (p.image) { cacheImage(p.image, p.imageHash); return; }
    if (p.imageHash) {
      var c = cachedImage(p.imageHash);
      if (c) p.image = c; else missing = true;
    }
  });
  return missing;
}
function mergeWargaPhotos(list) {
  var missing = false;
  (list || []).forEach(function (w) {
    if (w.photo) { cacheImage(w.photo, w.photoHash); return; }
    if (w.photoHash) {
      var c = cachedImage(w.photoHash);
      if (c) w.photo = c; else missing = true;
    }
  });
  return missing;
}
function mergeOrderImages(orders) {
  var missing = false;
  (orders || []).forEach(function (o) {
    var items = parseItems(o.items);
    items.forEach(function (it) {
      if (it.image) { cacheImage(it.image, it.imageHash); return; }
      if (it.imageHash) {
        var c = cachedImage(it.imageHash);
        if (c) it.image = c; else missing = true;
      }
    });
    // Simpan sebagai array hasil parse agar render berikutnya tidak perlu
    // parse ulang string JSON yang sama (parseItems menangani array).
    o.items = items;
  });
  return missing;
}
function mergeThreadPhotos(threads) {
  var missing = false;
  (threads || []).forEach(function (t) {
    if (t.wargaPhoto) { cacheImage(t.wargaPhoto, t.wargaPhotoHash); return; }
    if (t.wargaPhotoHash) {
      var c = cachedImage(t.wargaPhotoHash);
      if (c) t.wargaPhoto = c; else missing = true;
    }
  });
  return missing;
}
function mergeChatImages(msgs) {
  var missing = false;
  (msgs || []).forEach(function (m) {
    if (m.image) { cacheImage(m.image, m.imageHash); return; }
    if (m.imageHash) {
      var c = cachedImage(m.imageHash);
      if (c) m.image = c; else missing = true;
    }
  });
  return missing;
}

// FITUR: Performa — kunci snapshot murah untuk deteksi perubahan polling.
// JANGAN stringify array yang membawa bytes gambar (2-4 MB per siklus);
// kunci hanya berisi field data + hash gambar.
function productsKey() {
  return JSON.stringify(products.map(function (p) {
    return [p.id, p.name, p.price, p.specialPrice, p.stock, p.category, p.visible, p.imageHash || null,
      (p.costPrice === undefined ? null : p.costPrice),
      (p.barcode === undefined ? null : p.barcode)];
  }));
}
function wargaKey(list) {
  return JSON.stringify((list || []).map(function (w) {
    return [w.id, w.name, w.phone, w.blok, w.houseNo, w.status, w.rejectReason || null, w.balance, w.photoHash || null,
      (w.specialBalance === undefined ? null : w.specialBalance), w.specialExpiresAt || null,
      // FITUR: Pengajuan hapus akun 2026-12-29 — perubahan status pengajuan
      // harus terdeteksi polling (menu Akun warga + daftar warga Admin).
      w.deleteRequestedAt || null];
  }));
}
function ordersKey(orders) {
  return JSON.stringify((orders || []).map(function (o) {
    return [o.id, o.wargaId, o.total, o.status, o.method, o.slot, o.createdAt,
      parseItems(o.items).map(function (it) { return [it.productId, it.name, it.qty, it.price, it.imageHash || null]; })];
  }));
}
function threadsKey(threads) {
  return JSON.stringify((threads || []).map(function (t) {
    return [t.wargaId, t.wargaName, t.unreadAdmin, t.wargaPhotoHash || null,
      t.lastMessage ? [t.lastMessage.text || '', t.lastMessage.sender || '', t.lastMessage.createdAt || ''] : null];
  }));
}
function topupsKey(list) {
  return JSON.stringify((list || []).map(function (t) {
    return [t.id, t.wargaId, t.amount, t.method, t.status, t.createdAt, t.wargaName || null, (t.proofHash || t.proof) ? 1 : 0];
  }));
}

// FITUR: Performa — pola lite-dulu: endpoint lite (kecil, tanpa bytes
// gambar) untuk data, endpoint penuh hanya bila ada gambar yang belum
// di-cache. Gagal jaringan mengembalikan data lama (produk) atau daftar
// kosong — tidak pernah mengosongkan tampilan yang sudah ada.
// FITUR: Kasir + Keuntungan 2026-12-20 — jalur daftar produk yang dimuat
// loadProducts(). Warga memakai katalog publik '/products/lite' (tanpa
// harga modal); admin.js menggantinya ke '/admin/products/lite' (wajib
// sesi, menyertakan costPrice) sebelum render pertama.
var productsPath = '/products/lite';
async function loadProducts(forceFull) {
  // FITUR: Skala 2026-11-14 — SELALU lite (hash saja); gambar diambil
  // browser lewat /api/img/:hash (cache HP), jadi endpoint penuh TIDAK
  // PERNAH lagi diunduh. forceFull dipertahankan demi pemanggil lama.
  try {
    var lite = await api(productsPath);
    if (!Array.isArray(lite)) lite = [];
    mergeProductImages(lite); // isi data URL dari cache bila ada (opsional)
    products = lite;
    return products;
  } catch (e) { return products; }
}
// FITUR: Performa — daftar warga (Admin) pola lite-dulu, seperti produk.
async function loadWargaList(forceFull) {
  // FITUR: Skala 2026-11-14 — SELALU lite (hash saja); foto warga lewat
  // /api/img/:hash (cache HP).
  try {
    var lite = await api('/admin/warga/lite');
    if (!Array.isArray(lite)) lite = [];
    mergeWargaPhotos(lite);
    return lite;
  } catch (e) { return []; }
}
// FITUR: Performa — daftar pesanan pola lite-dulu. path '/orders' atau
// '/warga/<id>/orders'; q '' atau '?date=..&slot=..'.
async function loadOrderList(path, q) {
  // FITUR: Skala 2026-11-14 — SELALU lite (hash saja); foto item pesanan
  // lewat /api/img/:hash (cache HP).
  try {
    var lite = await api(path + '/lite' + (q || ''));
    if (!Array.isArray(lite)) lite = [];
    mergeOrderImages(lite);
    return lite;
  } catch (e) { return []; }
}
// FITUR: Performa — pesan chat pola lite-dulu; kembalikan {messages, unreadWarga}.
async function loadChat(wargaId) {
  // FITUR: Skala 2026-11-14 — SELALU lite (hash saja); gambar chat lewat
  // /api/img/:hash (cache HP).
  try {
    var lite = await api('/chat/' + wargaId + '/lite');
    var msgs = (lite && lite.messages) || [];
    mergeChatImages(msgs);
    return lite;
  } catch (e) { return { messages: [], unreadWarga: 0 }; }
}
// FITUR: Performa — thread chat pola lite-dulu.
async function loadThreads() {
  // FITUR: Skala 2026-11-14 — SELALU lite (hash saja); foto warga lewat
  // /api/img/:hash (cache HP).
  try {
    var lite = await api('/chat/threads/lite');
    if (!Array.isArray(lite)) lite = [];
    mergeThreadPhotos(lite);
    return lite;
  } catch (e) { return []; }
}
function visibleProducts() { return products.filter(function (p) { return p.visible !== 0 && p.visible !== false; }); }
function findProduct(id) { return products.find(function (p) { return String(p.id) === String(id); }); }
// FITUR: Kasir + Keuntungan 2026-12-20 — tanggal hari ini menurut WIB
// (UTC+7, zona toko), untuk bawaan riwayat kasir + laporan keuntungan.
// Server mengelompokkan hari dengan cara yang sama.
function todayWibStr() { return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); }
function effPrice(p, payment) { // FITUR: harga spesial bila bayar pakai saldo
  if (isSaldoEnabled() && payment === 'saldo' && p.specialPrice != null && Number(p.specialPrice) > 0) return Number(p.specialPrice);
  return Number(p.price) || 0;
}

// FITUR: Scan barcode kasir 2026-12-20 — helper kamera + deteksi barcode
// bersama untuk aplikasi Kasir (/kasir) dan Admin (tab Kasir + form
// barang), supaya logika kamera/deteksi hanya satu tempat. Memakai
// BarcodeDetector bawaan Chrome Android (TANPA library CDN). Browser
// tanpa BarcodeDetector / izin kamera ditolak / bukan konteks aman ->
// pesan jelas Bahasa Indonesia dan kasir tetap bisa dipakai manual.
// Overlay ditempel ke <body> (di luar #view) supaya render ulang tidak
// mematikannya; polling Admin juga melewati siklusnya selama overlay
// terbuka (lihat pollLive di admin.js). Halaman warga tidak memakai
// helper ini, perilakunya tidak berubah.
// openBarcodeScanner({ title, hint, continuous, onCode, panelHtml, onDone }):
// - continuous=true (kasir): kamera tetap terbuka untuk barang
//   berikutnya; onCode(code) mengembalikan teks status yang ditampilkan
//   di overlay, atau { message, lastId } bila panel daftar ikut
//   diperbarui; barcode sama dalam jeda ~1,2 detik diabaikan
//   (anti-dobel selagi kemasan masih di depan kamera).
// - continuous=false (form barang): overlay ditutup lalu onCode(code)
//   dipanggil sekali.
// - panelHtml(lastId) (kasir, 2026-12-31): HTML daftar di bawah kamera
//   yang diperbarui langsung tiap scan berhasil; onDone dipanggil
//   tombol "Selesai" sesudah kamera ditutup (membuka tab Keranjang).
var scanState = null; // { stream, timer, busy, lastCode, lastAt, lastId, opts }
// FITUR: Daftar scan langsung 2026-12-31 — panel isi SELURUH keranjang
// kasir di layar scan (bukan hanya sesi scan ini) supaya total yang
// terlihat sama dengan total di tab Keranjang/checkout, termasuk barang
// yang ditambah manual sebelum scan. Barang terakhir di-scan paling
// atas + tersorot; scan barang sama menaikkan jumlah baris yang sama.
// Harga satuan mengikuti cara bayar aktif lewat kasirCartLines()
// (harga spesial saldo hanya bila memang berlaku, sama seperti
// keranjang). Fungsi kasirCartLines/kasirCart/kasirSetQty didefinisikan
// admin.js + kasir.js; halaman warga tidak membuka panel ini.
function kasirScanPanelHtml(lastId) {
  if (typeof kasirCartLines !== 'function') return '';
  var lines = kasirCartLines().slice();
  lines.sort(function (a, b) {
    var al = String(a.product.id) === String(lastId) ? 0 : 1;
    var bl = String(b.product.id) === String(lastId) ? 0 : 1;
    return al - bl;
  });
  var pcs = lines.reduce(function (s, ln) { return s + ln.qty; }, 0);
  var total = lines.reduce(function (s, ln) { return s + ln.subtotal; }, 0);
  var html = '<div class="scan-panel-head"><b>Keranjang</b>' +
    '<span>' + pcs + ' pcs</span></div>';
  if (!lines.length) {
    html += '<p class="scan-panel-empty">Belum ada barang. Barang yang di-scan langsung tampil di sini.</p>';
  } else {
    html += '<div class="scan-list">' + lines.map(function (ln) {
      var last = String(ln.product.id) === String(lastId);
      return '<div class="scan-line' + (last ? ' scan-line-last' : '') + '">' +
        '<div class="scan-line-info"><b>' + esc(ln.product.name) + '</b>' +
        '<span>' + fmtRp(ln.unit) + ' × ' + ln.qty + ' = ' + fmtRp(ln.subtotal) + '</span></div>' +
        '<div class="scan-qty">' +
        '<button type="button" aria-label="Kurangi ' + esc(ln.product.name) + '" onclick="kasirScanQty(' + ln.product.id + ',-1)">−</button>' +
        '<b>' + ln.qty + '</b>' +
        '<button type="button" aria-label="Tambah ' + esc(ln.product.name) + '" onclick="kasirScanQty(' + ln.product.id + ',1)">+</button>' +
        '</div></div>';
    }).join('') + '</div>';
  }
  html += '<div class="scan-panel-total"><span>Total ' + pcs + ' pcs</span><b>' + fmtRp(total) + '</b></div>';
  return html;
}
function updateScanPanel(lastId) {
  if (!scanState || !scanState.opts.panelHtml) return;
  if (lastId != null) scanState.lastId = lastId;
  var panel = $('scanPanel');
  if (panel) panel.innerHTML = scanState.opts.panelHtml(scanState.lastId);
}
// Tombol −/+ di daftar scan: ubah keranjang tanpa menutup kamera.
// Aturan stok tetap kasirSetQty (menolak di atas stok + toast).
function kasirScanQty(id, delta) {
  if (typeof kasirSetQty !== 'function' || typeof kasirCart === 'undefined') return;
  kasirSetQty(id, (kasirCart[id] || 0) + delta);
  updateScanPanel(id);
}
function finishBarcodeScanner() {
  var done = scanState && scanState.opts.onDone;
  closeBarcodeScanner();
  if (done) done();
}
// FITUR: Cari manual di layar scan 2026-12-31 — barang tanpa barcode
// dicari (nama/kategori, termasuk tersembunyi seperti grid kasir) dan
// diketuk untuk +1 ke keranjang tanpa menutup kamera; langsung muncul/
// naik jumlahnya di daftar scan. Detektor tidak dimatikan selama
// mengetik, jadi sesudah menambah barang scan lanjut begitu saja.
// Saat kotak cari fokus, area kamera mengecil (kelas scan-searching)
// supaya keyboard HP tidak menutupi hasil + tombol Selesai.
function kasirScanSearchHtml(q) {
  q = String(q || '').trim().toLowerCase();
  if (!q || typeof products === 'undefined') return '';
  var list = products.filter(function (p) {
    return (p.name || '').toLowerCase().indexOf(q) >= 0 ||
      (p.category || '').toLowerCase().indexOf(q) >= 0;
  }).slice(0, 30);
  if (!list.length) return '<p class="scan-search-empty">Tidak ada barang yang cocok.</p>';
  return list.map(function (p) {
    var stock = Number(p.stock) || 0;
    var inCart = (typeof kasirCart !== 'undefined' && kasirCart[p.id]) || 0;
    var hidden = (p.visible === 0 || p.visible === false);
    var unit = (typeof kasirUnitPrice === 'function') ? kasirUnitPrice(p) : (Number(p.price) || 0);
    return '<button type="button" class="scan-search-item"' +
      (stock <= 0 || inCart >= stock ? ' disabled' : '') +
      ' onclick="kasirScanPick(' + p.id + ')">' +
      '<span class="scan-line-info"><b>' + esc(p.name) + '</b>' +
      '<span>' + fmtRp(unit) + (p.category ? ' · ' + esc(p.category) : '') +
      ' · Stok: ' + stock + (inCart ? ' · di keranjang: ' + inCart : '') + '</span></span>' +
      (stock <= 0 ? '<span class="stock-empty-badge">Stok habis</span>'
        : (hidden ? '<span class="status-pill">Disembunyikan</span>' : '<b class="scan-search-add">+ Tambah</b>')) +
      '</button>';
  }).join('');
}
function kasirScanSearchInput(el) {
  var ov = $('scanOverlay');
  if (ov && String(el.value || '').trim()) ov.classList.add('scan-searching');
  var box = $('scanSearchResults');
  if (!box) return;
  box.innerHTML = kasirScanSearchHtml(el.value);
  box.hidden = !String(el.value || '').trim();
}
function kasirScanSearchFocus(el, focused) {
  var ov = $('scanOverlay');
  if (ov) ov.classList.toggle('scan-searching', !!focused);
  if (focused) kasirScanSearchInput(el);
}
function kasirScanPick(id) {
  if (typeof kasirAdd !== 'function') return;
  var p = (typeof findProduct === 'function') ? findProduct(id) : null;
  var statusEl = $('scanStatus');
  if (!kasirAdd(id)) {
    if (statusEl && p) statusEl.textContent = 'Stok "' + p.name + '" habis/tidak cukup, tidak ditambah.';
    return;
  }
  var input = $('scanSearchInput');
  if (input) { input.value = ''; kasirScanSearchInput(input); input.blur(); }
  var ov = $('scanOverlay');
  if (ov) ov.classList.remove('scan-searching');
  updateScanPanel(id);
  if (statusEl && p) {
    statusEl.textContent = p.name + ' masuk keranjang (' + (kasirCart[id] || 0) + '). Scan barang berikutnya atau tekan Selesai.';
  }
  if (p) toast(p.name + ' masuk keranjang (' + (kasirCart[id] || 0) + ').');
}
function scanOverlayOpen() { return !!scanState; }
function scanSupported() {
  return (typeof window.BarcodeDetector === 'function') &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}
function closeBarcodeScanner() {
  if (!scanState) return;
  var st = scanState;
  scanState = null;
  if (st.timer) clearInterval(st.timer);
  // Matikan kamera sepenuhnya (semua track berhenti, lampu kamera mati).
  if (st.stream) st.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
  var ov = $('scanOverlay');
  if (ov) {
    var v = ov.querySelector('video');
    if (v) { try { v.pause(); } catch (e) {} v.srcObject = null; }
    ov.remove();
  }
}
async function openBarcodeScanner(opts) {
  opts = opts || {};
  if (scanState) return false;
  if (!window.isSecureContext) {
    toast('Scan barcode butuh koneksi aman (HTTPS). Buka tokoku dari alamat resminya di Chrome.', false);
    return false;
  }
  if (!scanSupported()) {
    toast('Browser ini tidak mendukung scan barcode. Buka dari Chrome di HP.', false);
    return false;
  }
  var stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' }, audio: false
    });
  } catch (e) {
    var name = (e && e.name) || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      toast('Izin kamera ditolak. Izinkan kamera untuk situs ini di pengaturan Chrome, lalu coba lagi.', false);
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'NotReadableError') {
      toast('Kamera tidak ditemukan atau sedang dipakai aplikasi lain.', false);
    } else {
      toast('Kamera tidak bisa dibuka: ' + ((e && e.message) || e), false);
    }
    return false;
  }
  var detector;
  try {
    detector = new BarcodeDetector({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code']
    });
  } catch (e) {
    try { detector = new BarcodeDetector(); }
    catch (e2) {
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (err) {} });
      toast('Browser ini tidak mendukung scan barcode. Buka dari Chrome di HP.', false);
      return false;
    }
  }
  var ov = document.createElement('div');
  ov.id = 'scanOverlay';
  ov.className = 'scan-overlay' + (opts.panelHtml ? ' scan-overlay-panel' : '');
  ov.innerHTML =
    '<div class="scan-head"><b>' + esc(opts.title || 'Scan barcode') + '</b>' +
    '<button type="button" class="btn btn-secondary btn-small" onclick="closeBarcodeScanner()">Tutup</button></div>' +
    '<div class="scan-stage"><video id="scanVideo" autoplay muted playsinline></video>' +
    '<div class="scan-frame" aria-hidden="true"></div></div>' +
    '<p id="scanStatus" class="scan-status">' +
    esc(opts.hint || 'Arahkan kamera ke barcode kemasan barang.') + '</p>' +
    (opts.panelHtml
      ? '<div class="scan-search"><input id="scanSearchInput" type="search" ' +
        'placeholder="Cari barang tanpa barcode…" autocomplete="off" ' +
        'oninput="kasirScanSearchInput(this)" onfocus="kasirScanSearchFocus(this,true)" ' +
        'onblur="kasirScanSearchFocus(this,false)">' +
        '<div id="scanSearchResults" class="scan-search-results" hidden></div></div>' +
        '<section id="scanPanel" class="scan-panel" aria-live="polite"></section>' +
        '<div class="scan-actions"><button type="button" class="btn scan-done" onclick="finishBarcodeScanner()">Selesai</button></div>'
      : '');
  document.body.appendChild(ov);
  var video = ov.querySelector('video');
  video.srcObject = stream;
  // State + panel dipasang sebelum video.play() supaya tombol Tutup/
  // Selesai dan daftar keranjang langsung bekerja selagi kamera membuka.
  scanState = { stream: stream, timer: null, busy: false, lastCode: null, lastAt: 0, lastId: null, opts: opts };
  updateScanPanel();
  try { await video.play(); } catch (e) {}
  if (!scanState) return false; // ditutup selagi kamera membuka
  scanState.timer = setInterval(function () { scanDetectTick(detector, video); }, 250);
  return true;
}
async function scanDetectTick(detector, video) {
  var st = scanState;
  if (!st || st.busy) return;
  if (!video || video.readyState < 2) return;
  st.busy = true;
  try {
    var found = await detector.detect(video);
    if (!scanState || scanState !== st) return; // overlay sudah ditutup
    if (found && found.length && found[0].rawValue) {
      var code = String(found[0].rawValue).trim();
      var now = Date.now();
      // Jeda anti-dobel ~1,2 detik untuk barcode yang sama.
      if (code && !(code === st.lastCode && now - st.lastAt < 1200)) {
        st.lastCode = code;
        st.lastAt = now;
        try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) {}
        if (st.opts.continuous) {
          var result = null;
          try { result = st.opts.onCode ? st.opts.onCode(code) : null; } catch (e) { result = null; }
          var msg = (result && typeof result === 'object') ? result.message : result;
          var statusEl = $('scanStatus');
          if (statusEl && scanState === st) {
            statusEl.textContent = msg || ('Barcode terbaca: ' + code);
          }
          // Daftar scan segar hanya bila scan menambah keranjang
          // (lastId terisi); tidak dikenal/stok habis tidak mengubahnya.
          if (result && typeof result === 'object' && result.lastId != null && scanState === st) {
            updateScanPanel(result.lastId);
          }
        } else {
          var cb = st.opts.onCode;
          closeBarcodeScanner();
          if (cb) cb(code);
        }
      }
    }
  } catch (e) { /* frame ini gagal dideteksi — coba lagi tick berikut */ }
  finally { if (scanState === st) st.busy = false; }
}

// FITUR: chat — lampirkan gambar (pratinjau) lalu kirim teks/gambar
function onChatImageChange(input) {
  var f = input.files && input.files[0]; if (!f) return;
  // FITUR: Foto diperkecil sebelum dikirim — lihat readImageFile.
  readImageFile(f, 1000, 0.85, function (dataUrl) {
    if (!dataUrl) return;
    pendingChatImage = dataUrl; var pv = $('chatPreview'); if (pv) pv.innerHTML = '<img src="' + esc(pendingChatImage) + '" alt="Pratinjau gambar"><br><button type="button" class="btn btn-secondary btn-small" onclick="pendingChatImage=null;document.getElementById(\'chatPreview\').innerHTML=\'\'">Batalkan gambar</button>';
  });
}
async function sendChat(sender, wargaId) {
  var text = ($('chatText') || {}).value || '';
  if (!text.trim() && !pendingChatImage) { toast('Tulis pesan atau lampirkan gambar dulu.', false); return; }
  try {
    await api('/chat/' + wargaId, { method: 'POST', body: { sender: sender, text: text.trim() || undefined, image: pendingChatImage || undefined } });
    pendingChatImage = null;
    toast('Pesan terkirim.');
    render();
  } catch (err) { toast('Gagal mengirim pesan: ' + err.message, false); }
}
