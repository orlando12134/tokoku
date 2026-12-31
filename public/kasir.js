/* tokoku — aplikasi KASIR terpisah (vanilla JS, tanpa framework / CDN).
   FITUR: Aplikasi Kasir terpisah 2026-12-20 — Kasir jadi aplikasi
   sendiri di /kasir (shortcut layar utama sendiri) untuk pegawai,
   server + database tetap sama dengan Warga/Admin sehingga katalog,
   stok, penjualan, dan keuntungan selalu terintegrasi. Login terpisah:
   PIN kasir (diatur Admin di kartu Keamanan) untuk masuk pertama kali +
   mendaftarkan sidik jari perangkat kasir, sesudah itu cukup sidik
   jari; PIN tetap cadangan. Sesi kasir HANYA bisa menu kasir — tidak
   ada keuntungan, saldo/top-up, pesanan online, pengaturan, ubah
   barang, atau chat di aplikasi ini, dan server menolak sesi kasir di
   endpoint itu (401). Tab Kasir di Admin tetap ada untuk pemilik;
   kode di sini berdiri sendiri (admin.js tidak disentuh) memakai
   helper common.js (api, esc, fmtRp, imgUrl/photoSrc, modal, toast).
   Token kasir disimpan terpisah (localStorage tokoku_kasir_token) dan
   apiTokenOverride memastikan token Admin TIDAK pernah terkirim dari
   halaman ini walau dibuka di HP yang sama. */
'use strict';

// Produk grid kasir dari endpoint kasir (termasuk barang tersembunyi,
// tanpa harga modal); katalog warga/Admin tidak berubah.
productsPath = '/kasir/products/lite';

// ---------- State ----------
var kasirCart = {};          // productId -> qty
var kasirSearch = '';
var kasirPay = 'tunai';      // 'tunai' | 'qris' | 'saldo'
var kasirWargaId = null;     // warga terpilih bila bayar saldo
var kasirWargaList = [];     // warga terverifikasi + saldo (untuk pilihan)
var kasirPaid = '';          // uang dibayar (tunai), teks input
var kasirDate = '';          // tanggal riwayat kasir
var kasirSales = null;       // { date, sales, totals } dari server
var kasirLastSale = null;    // penjualan terakhir selesai (tombol struk)
var kasirBusy = false;       // cegah klik ganda saat menyimpan penjualan
// FITUR: Tab kasir 2026-12-20 — kasir dipisah jadi tab (Barang /
// Keranjang / Riwayat / Sidik jari) supaya scroll tidak panjang; semua state di
// atas dipertahankan saat pindah tab.
var kasirSubTab = 'barang';  // tab kasir yang sedang dibuka
var kasirAuthed = false;
var kasirPinSet = false;     // dari /api/kasir/status
var kasirPasskeyEnabled = false;

// ---------- Token sesi kasir ----------
var kasirToken = null;
try { kasirToken = localStorage.getItem('tokoku_kasir_token'); } catch (e) { kasirToken = null; }
apiTokenOverride = kasirToken || '';
function setKasirToken(t) {
  kasirToken = t || null;
  apiTokenOverride = kasirToken || '';
  try {
    if (t) localStorage.setItem('tokoku_kasir_token', t);
    else localStorage.removeItem('tokoku_kasir_token');
  } catch (e) {}
}
// Sesi ditolak server (401) di luar endpoint login: bersihkan token dan
// tampilkan layar login lagi (dipanggil api() di common.js).
function onUnauthorized() {
  closeBarcodeScanner();
  setKasirToken(null);
  kasirAuthed = false;
  resetKasirState();
  renderLogin();
}
function resetKasirState() {
  kasirSubTab = 'barang';
  kasirCart = {};
  kasirSearch = '';
  kasirPay = 'tunai';
  kasirWargaId = null;
  kasirPaid = '';
  kasirLastSale = null;
}

// ---------- Sidik jari (passkey WebAuthn) ----------
// Helper sama seperti admin.js/warga.js (halaman terpisah, disalin).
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

async function initKasirAuth() {
  try {
    var st = await api('/kasir/status');
    kasirPinSet = !!st.pinSet;
    kasirPasskeyEnabled = !!st.passkeyEnabled;
  } catch (e) { kasirPinSet = false; kasirPasskeyEnabled = false; }
  if (kasirToken) {
    try {
      await api('/kasir/me');
      kasirAuthed = true;
      render();
      return;
    } catch (e) { setKasirToken(null); }
  }
  kasirAuthed = false;
  renderLogin();
}

function renderLogin() {
  var btn = $('kasirLogoutBtn');
  if (btn) btn.hidden = true;
  var view = $('view');
  if (view) view.innerHTML = '<div class="card"><h2>Masuk Kasir</h2>' +
    (!kasirPinSet
      ? '<p class="muted"><b>PIN kasir belum diatur.</b> Minta Admin mengaturnya di menu Keamanan.</p>'
      : '<p class="muted">Masuk pakai PIN kasir dari Admin, atau sidik jari perangkat ini bila sudah didaftarkan.</p>' +
        (kasirPasskeyEnabled && passkeySupported()
          ? '<button type="button" class="btn btn-primary btn-block" onclick="doKasirPasskeyLogin()">Masuk dengan sidik jari</button>' +
            '<p class="muted" style="text-align:center">atau masuk pakai PIN</p>'
          : '') +
        '<label>PIN kasir<input id="kasirLoginPin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="12" placeholder="PIN kasir"></label>' +
        '<p id="kasirLoginErr" class="err" hidden></p>' +
        '<button type="button" class="btn btn-primary btn-block" onclick="doKasirLogin()">Masuk</button>') +
    '</div>';
  hideSplash();
}
async function doKasirLogin() {
  var pinEl = $('kasirLoginPin');
  var errEl = $('kasirLoginErr');
  var pin = pinEl ? pinEl.value : '';
  if (!pin) { if (errEl) { errEl.textContent = 'Isi PIN kasir.'; errEl.hidden = false; } return; }
  try {
    var r = await api('/kasir/login', { method: 'POST', body: { pin: pin } });
    setKasirToken(r.token);
    kasirAuthed = true;
    toast('Berhasil masuk kasir.');
    render();
  } catch (e) {
    if (errEl) { errEl.textContent = e.message || 'PIN salah.'; errEl.hidden = false; }
  }
}
async function doKasirLogout() {
  closeBarcodeScanner();
  try { await api('/kasir/logout', { method: 'POST', body: {} }); } catch (e) {}
  setKasirToken(null);
  kasirAuthed = false;
  resetKasirState();
  // Status bisa berubah selama sesi (PIN dinonaktifkan Admin): segarkan
  // supaya layar login menampilkan pesan yang benar.
  try {
    var st = await api('/kasir/status');
    kasirPinSet = !!st.pinSet;
    kasirPasskeyEnabled = !!st.passkeyEnabled;
  } catch (e) {}
  renderLogin();
}
// Masuk kasir cukup sidik jari (passkey WebAuthn), tanpa isi PIN. Sesi
// yang didapat sama seperti login PIN (30 hari, hanya menu kasir).
async function doKasirPasskeyLogin() {
  var errEl = $('kasirLoginErr');
  var fail = function (m) { if (errEl) { errEl.textContent = m; errEl.hidden = false; } };
  try {
    var opts = await api('/kasir/passkey/login/options', { method: 'POST', body: {} });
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
    var r = await api('/kasir/passkey/login/verify', {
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
    setKasirToken(r.token);
    kasirAuthed = true;
    toast('Berhasil masuk kasir.');
    render();
  } catch (e) {
    fail(e.message || 'Sidik jari tidak dikenali. Masuk pakai PIN saja.');
  }
}
// Daftarkan sidik jari perangkat kasir ini (hanya bisa saat sudah masuk
// kasir pakai PIN / sidik jari).
async function registerKasirPasskey() {
  try {
    var opts = await api('/kasir/passkey/register/options', { method: 'POST', body: {} });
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
    await api('/kasir/passkey/register/verify', {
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
    kasirPasskeyEnabled = true;
    toast('Sidik jari terdaftar. Berikutnya masuk kasir cukup sidik jari.');
    render();
  } catch (e) {
    if (e && e.name === 'InvalidStateError') {
      kasirPasskeyEnabled = true;
      toast('Sidik jari perangkat ini sudah terdaftar.');
      render();
      return;
    }
    toast('Gagal mendaftarkan sidik jari: ' + (e.message || e), false);
  }
}
function openKasirPasskeyRemove() {
  openConfirmModal({
    title: 'Hapus sidik jari kasir?',
    message: 'Setelah dihapus, masuk kasir kembali memakai PIN. Sidik jari bisa didaftarkan lagi kapan pun setelah masuk pakai PIN.',
    confirmText: 'Ya, hapus sidik jari',
    cancelText: 'Tidak jadi',
    onConfirm: async function () {
      try {
        await api('/kasir/passkey/remove', { method: 'POST', body: {} });
        kasirPasskeyEnabled = false;
        toast('Sidik jari kasir dihapus.');
        render();
      } catch (e) { toast('Gagal menghapus sidik jari: ' + (e.message || e), false); }
    }
  });
}

// ---------- Kasir (jualan) ----------
// Sama fungsinya dengan tab Kasir Admin: katalog + stok bersama, harga
// di layar mengikuti cara bayar (saldo = harga spesial), harga akhir
// selalu dihitung ulang server dari database. Keranjang di state JS
// supaya render ulang tidak menghapus penjualan yang sedang disusun.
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
  return true; // qris: kasir menandai lunas setelah pembayaran masuk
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
function kasirSettingsHtml() {
  return '<h2>Sidik jari kasir</h2>' +
    '<p>Sidik jari: <b>' + (kasirPasskeyEnabled ? 'Terdaftar' : 'Belum terdaftar') + '</b></p>' +
    (passkeySupported()
      ? '<p class="muted">' + (kasirPasskeyEnabled
          ? 'Masuk kasir bisa cukup pakai sidik jari perangkat ini, tanpa isi PIN. PIN tetap bisa dipakai sebagai cadangan.'
          : 'Daftarkan sidik jari perangkat ini supaya berikutnya masuk kasir cukup sidik jari, tanpa isi PIN.') + '</p>' +
        '<button type="button" class="btn btn-secondary btn-block" onclick="registerKasirPasskey()">Daftarkan sidik jari</button>' +
        (kasirPasskeyEnabled
          ? '<button type="button" class="btn btn-secondary btn-block" onclick="openKasirPasskeyRemove()">Hapus sidik jari</button>'
          : '')
      : '<p class="muted">Browser ini tidak mendukung sidik jari. Buka kasir dari Chrome di HP untuk mendaftarkan sidik jari.</p>');
}
async function render() {
  if (!kasirAuthed) { renderLogin(); return; }
  var btn = $('kasirLogoutBtn');
  if (btn) btn.hidden = false;
  if (!kasirDate) kasirDate = todayWibStr();
  // Barang + warga terverifikasi (bayar saldo) + riwayat tanggal
  // terpilih, paralel. Gagal jaringan: pakai data lama, jangan
  // kosongkan tampilan. Bila sesi ditolak (401), onUnauthorized sudah
  // menampilkan layar login.
  var data = await Promise.all([
    loadProducts(),
    // Saklar saldo warga: kasir harus tahu statusnya untuk menyembunyikan
    // pilihan Saldo warga (server juga menolak penjualan saldo).
    loadSettings(),
    api('/kasir/warga/lite').catch(function () { return kasirWargaList; }),
    api('/sales?date=' + encodeURIComponent(kasirDate)).catch(function () { return kasirSales; })
  ]);
  if (!kasirAuthed) return;
  if (!isSaldoEnabled() && kasirPay === 'saldo') kasirPay = 'tunai';
  kasirWargaList = Array.isArray(data[2]) ? data[2] : [];
  if (data[3]) kasirSales = data[3];
  var view = $('view');
  view.innerHTML = '<div id="kasirBox">' + kasirViewHtml() + '</div>';
  hideSplash();
}
// FITUR: Tab kasir 2026-12-20 — pilih barang, keranjang, riwayat + sidik jari
// tidak lagi satu frame scroll panjang. Pindah tab hanya membangun
// ulang isi #kasirBox dari state yang sudah ada (tanpa fetch), jadi
// keranjang/cara bayar/uang dibayar/warga/pencarian/tanggal riwayat
// utuh; render()/polling juga memakai kasirSubTab yang sama.
function kasirCartCount() {
  return Object.keys(kasirCart).reduce(function (s, id) { return s + (kasirCart[id] || 0); }, 0);
}
function kasirTabsHtml() {
  var tabs = [['barang', 'Barang'], ['keranjang', 'Keranjang'], ['riwayat', 'Riwayat'], ['sidikjari', 'Sidik jari']];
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
  } else if (kasirSubTab === 'sidikjari') {
    html += '<div class="card">' + kasirSettingsHtml() + '</div>';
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
// Struk kasir — fetch + token kasir lalu blob URL (pola struk Admin).
async function printSaleStruk(id) {
  try {
    var res = await fetch(API + '/sales/' + id + '/struk', { headers: kasirToken ? { 'Authorization': 'Bearer ' + kasirToken } : {} });
    if (res.status === 401) { onUnauthorized(); return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var html = await res.text();
    var url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(url, '_blank');
  } catch (e) { toast('Gagal membuka struk: ' + (e.message || e), false); }
}

initKasirAuth();
