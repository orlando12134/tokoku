// ============================================================================
// TOKOKU — Backend publik (di luar Muse)
// Toko klontong "tokoku", khusus warga Perum GKR.
// Satu server Node.js melayani frontend dan API.
// Database: Turso (libSQL, jarak jauh) bila env TURSO_DATABASE_URL +
// TURSO_AUTH_TOKEN tersedia; bila tidak, fallback ke file SQLite lokal
// (./data/tokoku.db) lewat driver libsql yang sama — satu jalur kode saja.
// Jalankan:  node server.js   (port dari env PORT, default 3000)
// File statis: ./public/  (frontend)
// ----------------------------------------------------------------------------
// CATATAN PORTING: pembaruan dari versi Muse di-porting ke file ini.
// Setiap blok fitur ditandai komentar "// FITUR: ..." agar mudah dicari.
// CATATAN DATA (2026-11-08): database TIDAK BOLEH lagi di file lokal Render
// (filesystem ephemeral — hilang tiap deploy). Karena itu data live tinggal
// di Turso; file lokal hanya fallback untuk pengembangan/uji lokal.
// ============================================================================

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('node:crypto');
const { createClient } = require('@libsql/client');

const PORT = Number(process.env.PORT) || 3000;
const BASE_DIR = __dirname;
const PUBLIC_DIR = path.join(BASE_DIR, 'public');
const DATA_DIR = path.join(BASE_DIR, 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'tokoku.db');

// FITUR: Batas body JSON ~5MB (gambar base64 data URL ikut terkirim di JSON)
const MAX_BODY_BYTES = 5 * 1024 * 1024;

// ============================================================================
// FITUR: Database — Turso (libSQL jarak jauh) atau file lokal (fallback)
// Satu driver (@libsql/client) untuk keduanya, jadi perilaku query sama.
// - Turso:  env TURSO_DATABASE_URL (libsql://...) + TURSO_AUTH_TOKEN.
// - Lokal:  file ./data/tokoku.db (atau env DB_PATH), untuk dev/uji lokal.
// ============================================================================
const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || '';
const USE_TURSO = Boolean(TURSO_URL);

let client;
if (USE_TURSO) {
  client = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN || undefined });
  console.log('Database: Turso (remote)');
} else {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  client = createClient({ url: 'file:' + DB_PATH });
  console.log('Database: file lokal ' + DB_PATH);
}

// FITUR: Helper query — libsql mengembalikan { rows, lastInsertRowid, ... }.
// lastInsertRowid berupa BigInt → selalu ubah ke Number sebelum dipakai
// (argumen query / respons JSON tidak boleh mengandung BigInt).
async function q(sql, args = [], ex = null) {
  // FITUR: Aturan saldo 2026-12-21 — baca di dalam transaksi (konsumsi
  // lot) harus bentuk {sql, args} seperti run(): ex.execute(sql, args)
  // membuang args diam-diam di transaksi jarak jauh Turso (lihat run()).
  const r = ex ? await ex.execute({ sql, args }) : await client.execute(sql, args);
  return r.rows;
}

async function qOne(sql, args = [], ex = null) {
  const rows = await q(sql, args, ex);
  return rows[0] || null;
}

// FITUR: Perbaikan transaksi 2026-11-08 — JANGAN ubah kembali ke
// ex.execute(sql, args): transaksi jarak jauh (Turso, HranaTransaction)
// execute()-nya hanya menerima SATU argumen berupa objek {sql, args};
// argumen args kedua DIAM-DIAM DIBUANG sehingga semua '?' terikat NULL,
// UPDATE tidak mengenai baris apa pun tanpa error, dan endpoint tetap
// mengembalikan 200 (top-up live tidak pernah selesai; pesanan/cancel
// juga rusak). Bentuk {sql, args} juga diterima transaksi lokal
// (Sqlite3Transaction), jadi satu jalur ini benar di kedua database.
async function run(sql, args = [], ex = null) {
  if (ex) return ex.execute({ sql, args });
  return client.execute(sql, args);
}

function numId(v) {
  return typeof v === 'bigint' ? Number(v) : v;
}

// ============================================================================
// FITUR: Keamanan Admin 2026-11-14 — password + authenticator (TOTP).
// - Password disimpan sebagai hash scrypt + salt (format scrypt$<saltHex>$<hashHex>),
//   TIDAK PERNAH plaintext.
// - TOTP: secret base32 (20 byte acak), kode 6 digit HMAC-SHA1 langkah 30 detik,
//   diterima langkah sekarang ±1 (toleransi jam).
// - Kredensial admin tinggal di tabel settings (kunci admin_password_hash,
//   admin_totp_secret, admin_totp_enabled) — getSettings() hanya mengembalikan
//   kunci toko, jadi hash/secret TIDAK PERNAH keluar lewat /api/settings.
// - Sesi: token acak 32 byte, hanya sha256-nya yang disimpan di tabel
//   admin_sessions (berlaku 30 hari); token mentah hanya diberikan sekali
//   saat login.
// - Password awal di-seed dari env ADMIN_PASSWORD_HASH (hash scrypt, BUKAN
//   password mentah) saat start — env menang selama masih terpasang, jadi
//   HAPUS env itu setelah password awal berhasil dipakai, supaya ubah password
//   lewat aplikasi tidak tertimpa restart. Bila terkunci: pasang lagi env
//   tersebut (hash password baru) dan/atau ADMIN_RESET_TOTP=1 (menghapus
//   secret TOTP sehingga authenticator bisa diaktifkan ulang), deploy,
//   lalu hapus env-nya.
// ============================================================================
const ADMIN_SESSION_DAYS = 30;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginAttempts = new Map(); // ip -> { count, lockedUntil }
let lastSessionCleanup = 0;

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let out = '';
  let bits = 0, value = 0;
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/=+$/, '').replace(/[^A-Z2-7]/g, '');
  const bytes = [];
  let bits = 0, value = 0;
  for (const ch of clean) {
    value = (value << 5) | B32_ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}
function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expect = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(String(password), salt, 64);
    return actual.length === expect.length && crypto.timingSafeEqual(actual, expect);
  } catch (e) { return false; }
}
function totpCode(secretB32, stepOffset) {
  const key = base32Decode(secretB32);
  const counter = Math.floor(Date.now() / 1000 / 30) + (stepOffset || 0);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const off = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) |
    ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}
function verifyTotp(secretB32, code) {
  const c = String(code || '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(c)) return false;
  return [-1, 0, 1].some(function (o) { return totpCode(secretB32, o) === c; });
}
function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}
async function getAdminSetting(key) {
  const row = await qOne('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : null;
}
async function setAdminSetting(key, value) {
  await run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ' +
    'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value === null || value === undefined ? '' : String(value)]
  );
}
async function deleteAdminSetting(key) {
  await run('DELETE FROM settings WHERE key = ?', [key]);
}
async function getAdminAuth() {
  const passwordHash = await getAdminSetting('admin_password_hash');
  const totpSecret = await getAdminSetting('admin_totp_secret');
  const totpEnabled = (await getAdminSetting('admin_totp_enabled')) === '1';
  return { passwordHash, totpSecret, totpEnabled };
}
function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}
function loginLocked(ip) {
  const rec = loginAttempts.get(ip);
  return !!(rec && rec.lockedUntil && Date.now() < rec.lockedUntil);
}
function recordLoginFail(ip) {
  const rec = loginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= LOGIN_MAX_FAILS) {
    rec.lockedUntil = Date.now() + LOGIN_LOCK_MS;
    rec.count = 0;
  }
  loginAttempts.set(ip, rec);
}
function resetLoginRate(ip) { loginAttempts.delete(ip); }
async function createAdminSession() {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_DAYS * 24 * 3600 * 1000).toISOString();
  await run('INSERT INTO admin_sessions (token_hash, expires_at) VALUES (?, ?)', [sha256Hex(token), expiresAt]);
  return { token, expiresAt };
}
function bearerToken(req) {
  const h = (req.headers && (req.headers.authorization || req.headers['x-admin-token'])) || '';
  return String(h).replace(/^Bearer\s+/i, '').trim();
}
async function requireAdmin(req) {
  try {
    const token = bearerToken(req);
    if (!token) return false;
    // Bersihkan sesi kedaluwarsa paling cepat sejam sekali (bukan tiap request).
    if (Date.now() - lastSessionCleanup > 3600 * 1000) {
      lastSessionCleanup = Date.now();
      await run('DELETE FROM admin_sessions WHERE expires_at <= ?', [nowIso()]).catch(function () {});
    }
    const row = await qOne('SELECT token_hash FROM admin_sessions WHERE token_hash = ?', [sha256Hex(token)]);
    return !!row;
  } catch (e) { return false; }
}
async function deleteAdminSession(req) {
  const token = bearerToken(req);
  if (token) await run('DELETE FROM admin_sessions WHERE token_hash = ?', [sha256Hex(token)]).catch(function () {});
}
// Endpoint admin yang wajib sesi login (endpoint warga tetap publik).
function adminProtected(pathname, method) {
  if (pathname === '/api/settings' && method === 'POST') return true;
  if (pathname === '/api/products' && method === 'POST') return true;
  if (/^\/api\/products\/\d+$/.test(pathname) && method === 'PUT') return true;
  if (pathname === '/api/admin/warga' && method === 'GET') return true;
  if (pathname === '/api/admin/warga/lite' && method === 'GET') return true;
  if (/^\/api\/admin\/warga\/\d+\/(approve|reject|history)$/.test(pathname)) return true;
  // FITUR: Pengajuan hapus akun warga 2026-12-29 — Admin hanya bisa
  // menyetujui/menolak pengajuan yang dibuat warga itu sendiri; tidak
  // ada endpoint hapus sepihak. Wajib sesi Admin (kasir 401).
  if (/^\/api\/admin\/warga\/\d+\/(approve-delete|reject-delete)$/.test(pathname) && method === 'POST') return true;
  if (pathname === '/api/topup/pending' && method === 'GET') return true;
  if (/^\/api\/topup\/\d+\/(approve|reject)$/.test(pathname) && method === 'POST') return true;
  if (pathname === '/api/orders' && method === 'GET') return true;
  if (pathname === '/api/orders/lite' && method === 'GET') return true;
  if (/^\/api\/orders\/\d+\/status$/.test(pathname) && method === 'POST') return true;
  if (/^\/api\/orders\/\d+\/struk$/.test(pathname) && method === 'GET') return true;
  if (pathname === '/api/chat/threads' && method === 'GET') return true;
  if (pathname === '/api/chat/threads/lite' && method === 'GET') return true;
  // FITUR: Kasir + Keuntungan 2026-12-20 — daftar produk Admin (memuat
  // harga modal), penjualan kasir, struk kasir, dan laporan keuntungan
  // semuanya wajib sesi login admin. Katalog warga (/api/products) TIDAK
  // pernah menyertakan harga modal.
  if (pathname === '/api/admin/products' && method === 'GET') return true;
  if (pathname === '/api/admin/products/lite' && method === 'GET') return true;
  // FITUR: Menu Restok 2026-12-31 — tambah stok massal hanya Admin;
  // tidak termasuk kasirAllowed sehingga sesi kasir ikut ditolak 401.
  if (pathname === '/api/admin/restock' && method === 'POST') return true;
  // FITUR: Hapus barang permanen 2026-12-22 — hapus barang hanya Admin;
  // sesi kasir tidak termasuk kasirAllowed sehingga ikut ditolak 401.
  if (/^\/api\/admin\/products\/\d+$/.test(pathname) && method === 'DELETE') return true;
  if (pathname === '/api/sales' && (method === 'GET' || method === 'POST')) return true;
  if (/^\/api\/sales\/\d+\/cancel$/.test(pathname) && method === 'POST') return true;
  if (/^\/api\/sales\/\d+\/struk$/.test(pathname) && method === 'GET') return true;
  if (pathname === '/api/profit' && method === 'GET') return true;
  // FITUR: Login sidik jari Admin 2026-12-20 — pendaftaran + penghapusan
  // passkey wajib sesi login; login sidik jari (login/options +
  // login/verify) publik karena justru dipakai untuk masuk.
  if (pathname === '/api/admin/passkey/register/options' && method === 'POST') return true;
  if (pathname === '/api/admin/passkey/register/verify' && method === 'POST') return true;
  if (pathname === '/api/admin/passkey/remove' && method === 'POST') return true;
  // FITUR: Aplikasi Kasir terpisah 2026-12-20 — pengelolaan PIN kasir
  // (atur/ganti/nonaktifkan + status untuk kartu Keamanan) hanya Admin.
  // Route-nya berada sebelum guard (cek sesi eksplisit di handler);
  // pencantuman di sini lapisan kedua. Endpoint /api/kasir/* TIDAK di
  // sini: sesi kasir memang boleh ke sana (cek eksplisit per handler),
  // dan endpoint penjualan (/api/sales*) di atas dibuka untuk sesi kasir
  // lewat kasirAllowed() pada guard — selain itu sesi kasir ditolak 401
  // di semua endpoint adminProtected lain (profit, orders, top-up, dst).
  if (pathname === '/api/admin/kasir/pin' && method === 'POST') return true;
  if (pathname === '/api/admin/kasir/pin/disable' && method === 'POST') return true;
  if (pathname === '/api/admin/kasir/pin/status' && method === 'GET') return true;
  return false;
}
// FITUR: Aplikasi Kasir terpisah 2026-12-20 — endpoint adminProtected yang
// JUGA boleh diakses sesi kasir (pegawai): hanya penjualan kasir itu
// sendiri (buat, riwayat, batal, struk). Di luar daftar ini sesi kasir
// tidak punya akses apa pun ke endpoint terlindungi.
function kasirAllowed(pathname, method) {
  if (pathname === '/api/sales' && (method === 'GET' || method === 'POST')) return true;
  if (/^\/api\/sales\/\d+\/cancel$/.test(pathname) && method === 'POST') return true;
  if (/^\/api\/sales\/\d+\/struk$/.test(pathname) && method === 'GET') return true;
  return false;
}
// Seed/reset dari env saat start (lihat komentar blok di atas).
async function seedAdminFromEnv() {
  const hash = process.env.ADMIN_PASSWORD_HASH || '';
  if (hash) {
    await setAdminSetting('admin_password_hash', hash);
    console.log('Admin: password awal di-seed dari env ADMIN_PASSWORD_HASH');
  }
  if (process.env.ADMIN_RESET_TOTP === '1') {
    await deleteAdminSetting('admin_totp_secret');
    await setAdminSetting('admin_totp_enabled', '0');
    console.log('Admin: TOTP di-reset dari env ADMIN_RESET_TOTP');
  }
}

// ============================================================================
// FITUR: Login sidik jari Admin 2026-12-20 — passkey WebAuthn.
// - Daftar sekali saat sudah login (password + authenticator) lewat kartu
//   Keamanan; sesudah itu masuk Admin cukup sidik jari, tanpa isi password.
//   Password + authenticator tetap jadi cadangan (ganti HP, sidik jari
//   gagal, browser tidak mendukung).
// - TANPA dependency baru: decoder CBOR minimal ditulis sendiri di bawah
//   (attestationObject + COSE key), verifikasi tanda tangan pakai
//   node:crypto dengan import JWK. Didukung ES256 (-7, EC2 P-256) dan
//   RS256 (-257, RSA) — dua-duanya didukung authenticator HP Android.
// - RP ID = hostname dari header Host (tanpa port), jadi passkey terikat
//   domain tokoku-a642.onrender.com; ganti domain harus daftar ulang.
//   Origin harus se-host dengan RP ID dan https (localhost boleh http
//   untuk uji lokal).
// - Challenge acak 32 byte, sekali pakai, kedaluwarsa 5 menit.
// - Kegagalan login sidik jari masuk rate-limit yang sama dengan login
//   password (per IP, 5 gagal -> kunci 15 menit).
// - Sesi hasil login sidik jari sama persis dengan login password
//   (token 32 byte, sha256 disimpan, berlaku 30 hari).
// ============================================================================
function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function b64urlDecode(s) { return Buffer.from(String(s || ''), 'base64url'); }
function rpIdFromReq(req) {
  const host = String((req.headers && req.headers.host) || '').trim().toLowerCase();
  return host.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
}
function originOk(origin, rpId) {
  try {
    const u = new URL(String(origin || ''));
    if (u.hostname !== rpId) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch (e) { return false; }
}
// Decoder CBOR minimal: major type 0/1 (int), 2 (byte string -> Buffer),
// 3 (text string), 4 (array), 5 (map -> JS Map, kunci int tetap int),
// 7 (false/true/null). Panjang tak tentu (indefinite) tidak dipakai
// WebAuthn, jadi tidak didukung. Mengembalikan { value, offset }.
function cborDecode(buf, offset) {
  let pos = offset || 0;
  function readArg(ai) {
    if (ai < 24) return ai;
    if (ai === 24) { const v = buf[pos]; pos += 1; return v; }
    if (ai === 25) { const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (ai === 26) { const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (ai === 27) { const v = Number(buf.readBigUInt64BE(pos)); pos += 8; return v; }
    throw new Error('CBOR tidak didukung');
  }
  function decode() {
    if (pos >= buf.length) throw new Error('CBOR terpotong');
    const ib = buf[pos]; pos += 1;
    const major = ib >> 5;
    const ai = ib & 31;
    if (major === 0) return readArg(ai);
    if (major === 1) return -1 - readArg(ai);
    if (major === 2) { const len = readArg(ai); const v = buf.subarray(pos, pos + len); pos += len; return Buffer.from(v); }
    if (major === 3) { const len = readArg(ai); const v = buf.toString('utf8', pos, pos + len); pos += len; return v; }
    if (major === 4) { const len = readArg(ai); const arr = []; for (let i = 0; i < len; i++) arr.push(decode()); return arr; }
    if (major === 5) { const len = readArg(ai); const map = new Map(); for (let i = 0; i < len; i++) { const k = decode(); map.set(k, decode()); } return map; }
    if (major === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      throw new Error('CBOR tidak didukung');
    }
    throw new Error('CBOR tidak didukung');
  }
  const value = decode();
  return { value, offset: pos };
}
// COSE key -> { alg, jwk }. EC2 (kty 2, crv 1 = P-256): x kunci -2,
// y kunci -3. RSA (kty 3): n kunci -1, e kunci -2.
function coseKeyToJwk(cose) {
  if (!(cose instanceof Map)) throw new Error('Kunci tidak valid');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7) {
    if (cose.get(-1) !== 1) throw new Error('Kurva tidak didukung');
    const x = cose.get(-2); const y = cose.get(-3);
    if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error('Kunci tidak valid');
    return { alg, jwk: { kty: 'EC', crv: 'P-256', x: b64url(x), y: b64url(y) } };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1); const e = cose.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || !n.length || !e.length) throw new Error('Kunci tidak valid');
    return { alg, jwk: { kty: 'RSA', n: b64url(n), e: b64url(e) } };
  }
  throw new Error('Algoritma kunci tidak didukung');
}
// Parse authenticatorData: rpIdHash(32) + flags(1) + signCount(4) +
// [attestedCredentialData bila flag AT]. Mengembalikan bagian-bagiannya.
function parseAuthData(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 37) throw new Error('authenticatorData tidak valid');
  const flags = buf[32];
  const out = {
    rpIdHash: buf.subarray(0, 32),
    up: !!(flags & 0x01),
    uv: !!(flags & 0x04),
    at: !!(flags & 0x40),
    signCount: buf.readUInt32BE(33),
    credentialId: null,
    coseKey: null,
  };
  if (out.at) {
    if (buf.length < 55) throw new Error('authenticatorData tidak valid');
    const credIdLen = buf.readUInt16BE(53);
    if (buf.length < 55 + credIdLen) throw new Error('authenticatorData tidak valid');
    out.credentialId = buf.subarray(55, 55 + credIdLen);
    out.coseKey = cborDecode(buf, 55 + credIdLen).value;
  }
  return out;
}
async function newAdminChallenge(kind) {
  const challenge = b64url(crypto.randomBytes(32));
  const now = Date.now();
  await run('DELETE FROM admin_challenges WHERE expires_at <= ?', [now]).catch(function () {});
  await run('INSERT INTO admin_challenges (challenge, kind, expires_at) VALUES (?, ?, ?)',
    [challenge, kind, now + 5 * 60 * 1000]);
  return challenge;
}
// Ambil + hapus challenge (sekali pakai, berhasil atau gagal).
async function consumeAdminChallenge(challenge, kind) {
  if (!challenge) return false;
  const row = await qOne('SELECT kind, expires_at FROM admin_challenges WHERE challenge = ?', [String(challenge)]);
  await run('DELETE FROM admin_challenges WHERE challenge = ?', [String(challenge)]).catch(function () {});
  if (!row) return false;
  return row.kind === kind && Number(row.expires_at) > Date.now();
}
// Verifikasi clientDataJSON bersama untuk daftar + login sidik jari.
async function verifyClientData(clientDataB64, expectedType, kind, rpId) {
  const raw = b64urlDecode(clientDataB64);
  const data = JSON.parse(raw.toString('utf8'));
  if (data.type !== expectedType) throw new Error('Tipe clientData salah');
  if (!originOk(data.origin, rpId)) throw new Error('Origin tidak cocok');
  if (!(await consumeAdminChallenge(data.challenge, kind))) throw new Error('Challenge tidak valid');
  return raw;
}
function verifyRpAndFlags(authData, rpId) {
  const expect = crypto.createHash('sha256').update(rpId).digest();
  if (!crypto.timingSafeEqual(Buffer.from(authData.rpIdHash), expect)) throw new Error('RP ID tidak cocok');
  if (!authData.up || !authData.uv) throw new Error('Sidik jari belum terverifikasi');
}
async function listPasskeys() {
  return q('SELECT credential_id, public_key, sign_count FROM admin_passkeys ORDER BY created_at');
}
// Parse + verifikasi attestation pendaftaran passkey (dipakai Admin dan
// Warga; kind challenge membedakan keduanya: 'register' / 'warga-register').
// Mengembalikan { credentialId [base64url], key {alg,jwk}, signCount }.
async function parseAttestation(body, rpId, kind) {
  const resp = (body && body.response) || {};
  await verifyClientData(resp.clientDataJSON, 'webauthn.create', kind, rpId);
  const att = cborDecode(b64urlDecode(resp.attestationObject)).value;
  if (!(att instanceof Map) || !Buffer.isBuffer(att.get('authData'))) throw new Error('Attestation tidak valid');
  const authData = parseAuthData(att.get('authData'));
  verifyRpAndFlags(authData, rpId);
  if (!authData.at || !authData.credentialId || !authData.coseKey) throw new Error('Credential tidak valid');
  return {
    credentialId: b64url(authData.credentialId),
    key: coseKeyToJwk(authData.coseKey),
    signCount: authData.signCount,
  };
}
// Verifikasi signature assertion login passkey (dipakai Admin dan Warga):
// tanda tangan atas authenticatorData || sha256(clientDataJSON) memakai
// public key tersimpan (JSON {alg,jwk}). ES256: ECDSA P-256 SHA-256,
// signature format DER; RS256: RSA PKCS#1 v1.5 SHA-256.
function verifyAssertionSignature(publicKeyJson, authDataRaw, clientDataRaw, signatureB64) {
  const stored = JSON.parse(publicKeyJson);
  const publicKey = crypto.createPublicKey({ key: stored.jwk, format: 'jwk' });
  const signed = Buffer.concat([authDataRaw, crypto.createHash('sha256').update(clientDataRaw).digest()]);
  const signature = b64urlDecode(signatureB64);
  return stored.alg === -7
    ? crypto.verify('sha256', signed, { key: publicKey, dsaEncoding: 'der' }, signature)
    : crypto.verify('sha256', signed, { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, signature);
}

// ============================================================================
// FITUR: Login sidik jari Warga 2026-12-20 — passkey WebAuthn per warga.
// - Daftar sekali dari menu Akun setelah masuk pakai nomor HP; sesudah itu
//   masuk cukup sidik jari (discoverable credential: browser menampilkan
//   passkey yang ada di HP, tanpa isi nomor). Login nomor HP tetap jadi
//   cadangan. Model login warga TIDAK berubah (tanpa PIN/sesi server —
//   ditunda pemilik); sidik jari ini murni kemudahan masuk.
// - Memakai ulang helper Admin di atas (CBOR, COSE->JWK, challenge,
//   RP ID/origin, verifikasi ES256/RS256). Challenge disimpan di tabel
//   admin_challenges yang sama dengan kind 'warga-register'/'warga-login'
//   supaya kode Admin tidak disentuh sama sekali.
// - Kegagalan login sidik jari warga masuk rate-limit pola yang sama
//   dengan login Admin (per IP, 5 gagal -> kunci 15 menit) tetapi map
//   terpisah, supaya kegagalan warga tidak ikut mengunci login Admin
//   dari IP yang sama (mis. satu rumah/NAT yang sama).
// ============================================================================
const wargaLoginAttempts = new Map(); // ip -> { count, lockedUntil }
function wargaLoginLocked(ip) {
  const rec = wargaLoginAttempts.get(ip);
  return !!(rec && rec.lockedUntil && Date.now() < rec.lockedUntil);
}
function recordWargaLoginFail(ip) {
  const rec = wargaLoginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= LOGIN_MAX_FAILS) {
    rec.lockedUntil = Date.now() + LOGIN_LOCK_MS;
    rec.count = 0;
  }
  wargaLoginAttempts.set(ip, rec);
}
function resetWargaLoginRate(ip) { wargaLoginAttempts.delete(ip); }
async function listWargaPasskeys(wargaId) {
  return q('SELECT credential_id, public_key, sign_count FROM warga_passkeys WHERE warga_id = ? ORDER BY created_at', [wargaId]);
}
// Bentuk warga yang dikirim ke klien saat login (nomor HP maupun sidik
// jari — harus PERSIS sama supaya klien masuk dengan cara identik):
// baris warga + photoHash (foto lewat /api/img/:hash) + passkeyEnabled
// (status sidik jari untuk menu Akun; refresh/polling warga sudah
// memanggil /api/login, jadi statusnya selalu segar tanpa endpoint baru).
async function wargaLoginOut(warga) {
  if (!warga) return null;
  const pk = await qOne('SELECT COUNT(*) AS c FROM warga_passkeys WHERE warga_id = ?', [warga.id])
    .catch(function () { return null; });
  // FITUR: Aturan saldo 2026-12-21 — saldo spesial + tanggal kedaluwarsa
  // terdekat ikut dikirim supaya katalog/keranjang/Akun warga bisa
  // menampilkan harga yang benar tanpa endpoint baru.
  const info = await specialBalanceInfo(warga.id);
  const clean = { ...warga };
  delete clean.photo; // bytes foto tidak dikirim; klien pakai photoHash
  delete clean.photo_hash; // kolom internal server
  delete clean.delete_requested_at; // dikirim sebagai deleteRequestedAt
  return {
    ...clean, photoHash: warga.photo_hash || imgHash(warga.photo),
    // FITUR: Pengajuan hapus akun 2026-12-29 — status pengajuan ikut
    // respons login/polling supaya menu Akun selalu segar.
    deleteRequestedAt: warga.delete_requested_at || null,
    passkeyEnabled: !!(pk && Number(pk.c) > 0),
    specialBalance: info.specialBalance,
    specialExpiresAt: info.specialExpiresAt,
  };
}

// ============================================================================
// FITUR: Aplikasi Kasir terpisah 2026-12-20 — Kasir jadi aplikasi sendiri
// di /kasir (shortcut layar utama sendiri), server + database tetap sama
// dengan Warga/Admin sehingga katalog, stok, penjualan, dan keuntungan
// selalu terintegrasi. Tab Kasir di Admin tetap ada untuk pemilik.
// - Login kasir TERPISAH untuk pegawai: PIN kasir (4-12 karakter) diatur
//   Admin dari kartu Keamanan, disimpan hash scrypt di settings kunci
//   kasir_pin_hash (getSettings hanya mengembalikan kunci toko, jadi
//   hash tidak pernah keluar lewat API). Awalnya belum ada PIN -> login
//   kasir nonaktif sampai Admin mengaturnya.
// - Login sidik jari kasir (passkey WebAuthn, helper yang sama dengan
//   Admin/Warga): PIN dipakai masuk pertama kali + mendaftarkan sidik
//   jari perangkat kasir, sesudah itu cukup sidik jari; PIN tetap
//   cadangan. Menonaktifkan PIN dari Admin menghapus SEMUA sesi kasir
//   DAN semua passkey kasir, supaya sidik jari tidak bisa melewati
//   penonaktifan; login sidik jari juga ditolak bila PIN tidak diatur.
// - Sesi kasir: token acak 32 byte, hanya sha256 disimpan di tabel
//   kasir_sessions, berlaku 30 hari (pola sesi Admin).
// - Lingkup akses sesi kasir SEMPIT: hanya endpoint kasir
//   (/api/kasir/products/lite, /api/kasir/warga/lite, /api/sales*,
//   passkey kasir). Keuntungan, saldo/top-up, pesanan online,
//   pengaturan, ubah barang, dan chat tetap admin-only (401 untuk sesi
//   kasir). Harga modal tidak pernah dikirim ke sesi kasir (serializer
//   produk publik + costPrice dibuang dari respons sales untuk kasir).
// - Kegagalan login PIN/sidik jari kasir masuk rate-limit pola Admin
//   (per IP, 5 gagal -> kunci 15 menit) dengan map terpisah, supaya
//   tidak ikut mengunci login Admin/warga dari IP yang sama.
// ============================================================================
const KASIR_SESSION_DAYS = 30;
const kasirLoginAttempts = new Map(); // ip -> { count, lockedUntil }
function kasirLoginLocked(ip) {
  const rec = kasirLoginAttempts.get(ip);
  return !!(rec && rec.lockedUntil && Date.now() < rec.lockedUntil);
}
function recordKasirLoginFail(ip) {
  const rec = kasirLoginAttempts.get(ip) || { count: 0, lockedUntil: 0 };
  rec.count += 1;
  if (rec.count >= LOGIN_MAX_FAILS) {
    rec.lockedUntil = Date.now() + LOGIN_LOCK_MS;
    rec.count = 0;
  }
  kasirLoginAttempts.set(ip, rec);
}
function resetKasirLoginRate(ip) { kasirLoginAttempts.delete(ip); }
async function createKasirSession() {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + KASIR_SESSION_DAYS * 24 * 3600 * 1000).toISOString();
  await run('INSERT INTO kasir_sessions (token_hash, expires_at) VALUES (?, ?)', [sha256Hex(token), expiresAt]);
  return { token, expiresAt };
}
let lastKasirSessionCleanup = 0;
async function requireKasir(req) {
  try {
    const token = bearerToken(req);
    if (!token) return false;
    if (Date.now() - lastKasirSessionCleanup > 3600 * 1000) {
      lastKasirSessionCleanup = Date.now();
      await run('DELETE FROM kasir_sessions WHERE expires_at <= ?', [nowIso()]).catch(function () {});
    }
    const row = await qOne(
      'SELECT token_hash FROM kasir_sessions WHERE token_hash = ? AND expires_at > ?',
      [sha256Hex(token), nowIso()]
    );
    return !!row;
  } catch (e) { return false; }
}
async function requireKasirOrAdmin(req) {
  return (await requireKasir(req)) || (await requireAdmin(req));
}
async function deleteKasirSession(req) {
  const token = bearerToken(req);
  if (token) await run('DELETE FROM kasir_sessions WHERE token_hash = ?', [sha256Hex(token)]).catch(function () {});
}
async function listKasirPasskeys() {
  return q('SELECT credential_id, public_key, sign_count FROM kasir_passkeys ORDER BY created_at');
}

// FITUR: Performa 2026-11-14 — hash gambar untuk endpoint lite + cache
// gambar klien. Hash = MD5 12 hex pertama dari string data-URL gambar
// (encoding base64 deterministik, jadi gambar yang sama selalu hash yang
// sama); null bila tidak ada gambar. Endpoint lite mengembalikan hash
// sebagai pengganti bytes base64 sehingga daftar hanya beberapa KB;
// klien mengunduh gambar penuh sekali per sesi dan menyimpannya di cache
// menurut hash.
// FITUR: Performa daftar barang 2026-12-23 — hash itu kini DISIMPAN di
// kolom tersendiri (products.image_hash, warga.photo_hash,
// topups.proof_hash, messages.image_hash; aditif + backfill sekali
// jalan di initDb, nilai hash PERSIS sama seperti hitungan lama supaya
// URL /api/img/<hash> dan cache foto di HP warga tetap berlaku).
// Sebelumnya query daftar membaca kolom image/photo/proof (total belasan
// MB foto) dari Turso hanya untuk menghitung hash, padahal bytes-nya
// tidak dikirim — /api/products/lite 13,8 KB butuh ~5 detik dan polling
// 10 detik mengulang beban itu. Sekarang SEMUA query daftar/polling
// memakai SELECT kolom eksplisit TANPA kolom gambar; kolom gambar hanya
// dibaca endpoint full yang memang mengembalikan bytes-nya (klien saat
// ini selalu memakai lite) dan saat backfill sekali jalan. JANGAN
// kembalikan SELECT * di jalur daftar: kolom gambar besar akan ikut
// terbaca lagi dan daftar jadi lambat seiring katalog membesar.
function imgHash(s) {
  if (!s) return null;
  try { return crypto.createHash('md5').update(String(s)).digest('hex').slice(0, 12); }
  catch (e) { return null; }
}
// FITUR: Kasir + Keuntungan 2026-12-20 — serializer produk.
// Harga modal (cost_price) adalah data internal toko: HANYA boleh keluar
// lewat endpoint Admin (/api/admin/products*, respons POST/PUT produk yang
// sudah wajib sesi admin). Katalog warga (/api/products, /api/products/lite)
// memakai publicProduct yang TIDAK PERNAH menyertakan harga modal dalam
// bentuk apa pun. Jangan kembalikan baris produk mentah (SELECT *) ke
// klien — kolom baru apa pun akan ikut bocor.
// Daftar kolom eksplisit per jalur (tanpa kolom gambar besar).
const PRODUCT_COLS = 'id, name, price, specialPrice, stock, category, visible, image_hash';
const PRODUCT_COLS_ADMIN = PRODUCT_COLS + ', cost_price, barcode';
const PRODUCT_COLS_KASIR = PRODUCT_COLS + ', barcode';
const WARGA_COLS = 'id, name, phone, blok, houseNo, status, rejectReason, balance, photo_hash, delete_requested_at, createdAt';
const TOPUP_COLS = 'id, wargaId, amount, method, status, rejectReason, proof_hash, createdAt';
const MESSAGE_COLS_LITE = 'id, wargaId, sender, text, image_hash, createdAt, readByAdmin, readByWarga';
const ORDER_COLS = 'id, wargaId, wargaName, items, subtotal, deliveryFee, total, payment, method, slot, note, status, createdAt';
const SALE_COLS = 'id, payment_method, warga_id, warga_name, total, paid_amount, change_amount, status, created_at';
const SALE_ITEM_COLS = 'id, sale_id, product_id, name, price, cost_price, qty, image_hash';
function publicProduct(p, lite) {
  if (!p) return p;
  const out = {
    id: p.id, name: p.name, price: p.price, specialPrice: p.specialPrice,
    stock: p.stock, category: p.category, visible: p.visible,
    // Hash dari kolom image_hash; imgHash(p.image) hanya cadangan untuk
    // baris full lama yang kebetulan membawa bytes-nya.
    imageHash: p.image_hash || imgHash(p.image),
  };
  if (!lite) out.image = p.image || null;
  return out;
}
function adminProduct(p, lite) {
  if (!p) return p;
  const out = publicProduct(p, lite);
  out.costPrice = (p.cost_price === undefined ? null : p.cost_price);
  // FITUR: Scan barcode kasir 2026-12-20 — barcode hanya untuk Admin
  // (form barang + daftar barang) dan kasir (lookup scan). Katalog warga
  // (publicProduct) TIDAK menyertakannya, sama seperti harga modal.
  out.barcode = (p.barcode === undefined ? null : p.barcode);
  return out;
}
// FITUR: Scan barcode kasir 2026-12-20 — produk untuk grid kasir
// (/api/kasir/products/lite): serializer publik lite + barcode supaya
// hasil scan kamera bisa dicocokkan lokal di klien. Harga modal tetap
// TIDAK pernah ikut ke sesi kasir.
function kasirProduct(p) {
  if (!p) return p;
  const out = publicProduct(p, true);
  out.barcode = (p.barcode === undefined ? null : p.barcode);
  return out;
}
// FITUR: Scan barcode kasir 2026-12-20 — barcode opsional per barang,
// unik antar barang (satu kemasan = satu barang) supaya scan di kasir
// tidak ambigu. Kosong/null = belum ada barcode (boleh banyak).
// normalizeBarcode: undefined = field tidak dikirim (PUT: tetap),
// null/kosong/spasi = dikosongkan, selain itu teks ter-trim.
function normalizeBarcode(v) {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}
async function barcodeOwner(barcode, exceptId) {
  if (!barcode) return null;
  return qOne('SELECT id, name FROM products WHERE barcode = ? AND id != ?',
    [barcode, Number(exceptId) || 0]);
}
// FITUR: Skala 2026-11-14 — simpan gambar sekali per hash ke tabel images
// (INSERT OR IGNORE, idempotent). Dipanggil di setiap endpoint tulis yang
// menyimpan gambar, dan sekali saat backfill di initDb. Di dalam transaksi
// pakai run() (bentuk {sql, args}) — JANGAN ex.execute(sql, args).
async function storeImage(dataUrl, ex) {
  const h = imgHash(dataUrl);
  if (!h || !dataUrl) return null;
  await run('INSERT OR IGNORE INTO images (hash, data) VALUES (?, ?)', [h, String(dataUrl)], ex || null);
  return h;
}
// Warga tanpa bytes foto (daftar lite, login, profil, approve/reject):
// photoHash dari kolom photo_hash, kolom internal tidak dikirim.
function wargaOut(w) {
  if (!w) return w;
  const out = { ...w, photoHash: w.photo_hash || imgHash(w.photo), deleteRequestedAt: w.delete_requested_at || null };
  delete out.photo;
  delete out.photo_hash;
  delete out.delete_requested_at;
  return out;
}
// Warga full (endpoint lama yang memang mengembalikan bytes foto):
// photo tetap disertakan, photoHash dari kolom.
function withWargaHash(w) {
  if (!w) return w;
  const out = { ...w, photoHash: w.photo_hash || imgHash(w.photo), deleteRequestedAt: w.delete_requested_at || null };
  delete out.photo_hash;
  delete out.delete_requested_at;
  return out;
}
// Top-up tanpa bytes bukti: proofHash dari kolom proof_hash.
function topupOut(t) {
  if (!t) return t;
  const out = { ...t, proofHash: t.proof_hash || imgHash(t.proof) };
  delete out.proof;
  delete out.proof_hash;
  return out;
}
// Item pesanan disimpan sebagai JSON string; lite mengganti image dengan
// imageHash (tanpa bytes), full menambah imageHash di samping image.
function parseOrderItems(items) {
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') { try { return JSON.parse(items); } catch (e) { return []; } }
  return [];
}
function orderWithHash(order, lite) {
  if (!order) return order;
  const items = parseOrderItems(order.items).map(function (it) {
    // FITUR: Skala 2026-11-14 — snapshot pesanan baru menyimpan hash saja
    // (bukan bytes foto penuh); pesanan lama masih membawa bytes → hash
    // dihitung dari bytes itu. Klien mengambil fotonya lewat /api/img/:hash.
    const h = it.imageHash || imgHash(it.image);
    // FITUR: Kasir + Keuntungan 2026-12-20 — snapshot pesanan menyimpan
    // costPrice (harga modal saat pesanan dibuat) untuk hitungan
    // keuntungan di server, tapi field itu TIDAK PERNAH dikirim ke klien
    // mana pun (termasuk Admin — laporan keuntungan membaca DB langsung).
    const clean = { ...it };
    delete clean.costPrice;
    if (lite) return { ...clean, image: undefined, imageHash: h };
    return { ...clean, imageHash: h };
  });
  const out = { ...order, items: JSON.stringify(items) };
  // FITUR: Aturan saldo — rincian konsumsi lot internal server, tidak
  // dikirim ke klien mana pun.
  delete out.balance_lot_consumption;
  return out;
}
// FITUR: Kasir + Keuntungan 2026-12-20 — buang costPrice dari snapshot
// pesanan pada respons yang mengembalikan baris pesanan apa adanya
// (buat pesanan, batalkan pesanan, ubah status). Tanpa ini harga modal
// bocor ke warga lewat respons pesanan mereka sendiri.
function stripOrderCost(order) {
  if (!order) return order;
  const items = parseOrderItems(order.items).map(function (it) {
    const clean = { ...it };
    delete clean.costPrice;
    return clean;
  });
  const out = { ...order, items: JSON.stringify(items) };
  delete out.balance_lot_consumption; // internal server (aturan saldo)
  return out;
}

// FITUR: Transaksi atomik via libsql (client.transaction('write')).
// Callback menerima executor tx; semua query di dalamnya memakai tx.
async function withTransaction(fn) {
  const tx = await client.transaction('write');
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    try { await tx.rollback(); } catch { /* sudah rollback */ }
    throw err;
  } finally {
    tx.close();
  }
}

// FITUR: Skema tabel — dibuat saat start (CREATE TABLE IF NOT EXISTS)
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    specialPrice INTEGER NULL,
    stock INTEGER NOT NULL DEFAULT 0,
    category TEXT DEFAULT '',
    image TEXT NULL,
    visible INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS warga (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT UNIQUE NOT NULL,
    blok TEXT DEFAULT '',
    houseNo TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    rejectReason TEXT NULL,
    balance INTEGER NOT NULL DEFAULT 0,
    photo TEXT NULL,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS topups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wargaId INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    method TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    rejectReason TEXT NULL,
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wargaId INTEGER NOT NULL,
    wargaName TEXT NOT NULL,
    items TEXT NOT NULL,
    subtotal INTEGER NOT NULL,
    deliveryFee INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL,
    payment TEXT NOT NULL,
    method TEXT NOT NULL,
    slot TEXT NOT NULL,
    note TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'baru',
    createdAt TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wargaId INTEGER NOT NULL,
    sender TEXT NOT NULL,
    text TEXT DEFAULT '',
    image TEXT NULL,
    createdAt TEXT NOT NULL,
    readByAdmin INTEGER NOT NULL DEFAULT 0,
    readByWarga INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  );

  -- FITUR: Login sidik jari Admin 2026-12-20 — passkey WebAuthn yang
  -- didaftarkan Admin (hanya bisa saat sudah login password+authenticator).
  -- credential_id + public key (JWK) saja yang disimpan; sidik jari TIDAK
  -- PERNAH meninggalkan HP. Passkey terikat domain (RP ID =
  -- tokoku-a642.onrender.com): ganti domain harus daftar ulang.
  CREATE TABLE IF NOT EXISTS admin_passkeys (
    credential_id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- Challenge WebAuthn sekali pakai (daftar/login sidik jari), kedaluwarsa
  -- 5 menit; dihapus setelah verify, berhasil atau gagal.
  CREATE TABLE IF NOT EXISTS admin_challenges (
    challenge TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  -- FITUR: Login sidik jari Warga 2026-12-20 — passkey WebAuthn per warga
  -- (discoverable credential, didaftarkan dari menu Akun setelah masuk
  -- pakai nomor HP). Hanya credential_id + public key (JWK) yang disimpan;
  -- sidik jari TIDAK PERNAH meninggalkan HP. Passkey terikat domain
  -- (RP ID = tokoku-a642.onrender.com) dan per HP: ganti domain/HP harus
  -- daftar ulang. Challenge memakai tabel admin_challenges yang sama
  -- dengan kind 'warga-register'/'warga-login'.
  CREATE TABLE IF NOT EXISTS warga_passkeys (
    credential_id TEXT PRIMARY KEY,
    warga_id INTEGER NOT NULL,
    public_key TEXT NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- FITUR: Aplikasi Kasir terpisah 2026-12-20 — sesi login kasir (PIN /
  -- sidik jari) untuk pegawai, pola sama dengan admin_sessions: token
  -- acak 32 byte, hanya sha256 disimpan, berlaku 30 hari. Sesi kasir
  -- hanya boleh endpoint kasir; menonaktifkan PIN kasir dari Admin
  -- menghapus semua baris tabel ini.
  CREATE TABLE IF NOT EXISTS kasir_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL
  );

  -- Passkey sidik jari perangkat kasir (satu akun kasir, boleh beberapa
  -- perangkat). Didaftarkan setelah masuk pakai PIN; menonaktifkan PIN
  -- kasir menghapus semua baris tabel ini juga. Challenge memakai tabel
  -- admin_challenges dengan kind 'kasir-register'/'kasir-login'.
  CREATE TABLE IF NOT EXISTS kasir_passkeys (
    credential_id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    sign_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- FITUR: Skala 2026-11-14 — gambar disimpan SEKALI per hash konten
  -- (content-addressed) supaya bisa disajikan sebagai file terpisah lewat
  -- /api/img/:hash dengan header cache: browser mengunduh tiap foto sekali
  -- saja lalu memakai ulang dari cache HP (seperti Shopee/Tokopedia).
  CREATE TABLE IF NOT EXISTS images (
    hash TEXT PRIMARY KEY,
    data TEXT NOT NULL
  );

  -- FITUR: Kasir + Keuntungan 2026-12-20 — penjualan langsung di toko
  -- (kasir Admin), terintegrasi katalog/stok yang sama dengan pesanan
  -- online. payment_method: 'tunai' | 'qris' | 'saldo'. warga_id hanya
  -- terisi bila bayar pakai saldo warga. paid_amount/change_amount hanya
  -- untuk tunai (uang dibayar + kembalian). status: 'selesai' | 'batal'
  -- (batal mengembalikan stok + saldo, tidak masuk hitungan keuntungan).
  CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    payment_method TEXT NOT NULL,
    warga_id INTEGER NULL,
    total INTEGER NOT NULL,
    paid_amount INTEGER NULL,
    change_amount INTEGER NULL,
    status TEXT NOT NULL DEFAULT 'selesai',
    created_at TEXT NOT NULL
  );

  -- Baris penjualan kasir: snapshot nama/harga dikenakan/harga modal/hash
  -- foto saat penjualan terjadi (sama seperti snapshot pesanan online),
  -- supaya riwayat + keuntungan tidak berubah walau barang diubah admin.
  -- cost_price NULL = harga modal belum diisi → keuntungan baris itu
  -- dilaporkan "belum terhitung", bukan nol.
  CREATE TABLE IF NOT EXISTS sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    price INTEGER NOT NULL,
    cost_price INTEGER NULL,
    qty INTEGER NOT NULL,
    image_hash TEXT NULL
  );

  -- FITUR: Aturan saldo 2026-12-21 — lot saldo per top-up yang disetujui.
  -- Saldo total warga tetap kolom warga.balance; lot hanya menentukan
  -- kelayakan harga spesial: saldo spesial = sisa lot yang belum
  -- kedaluwarsa (expires_at NULL = tidak kedaluwarsa, masa berlaku 0
  -- hari). Harga spesial berlaku untuk seluruh pesanan/penjualan saldo
  -- hanya bila saldo spesial >= total harga spesial; bila kurang, harga
  -- normal untuk semuanya (tanpa campur). Konsumsi lot: yang kedaluwarsa
  -- lebih dulu, lalu FIFO; rincian konsumsi disimpan di
  -- orders/sales.balance_lot_consumption supaya batal mengembalikan lot
  -- persis seperti semula.
  CREATE TABLE IF NOT EXISTS balance_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    warga_id INTEGER NOT NULL,
    amount_remaining INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at TEXT NULL
  );
`;

// FITUR: Inisialisasi database saat start — skema + migrasi + settings default.
// Dijalankan sebelum server mulai mendengarkan (async, lihat main() di bawah).
async function initDb() {
  await client.executeMultiple(SCHEMA_SQL);

  // FITUR: Foto profil warga — migrasi AMAN untuk database lama: tambah
  // kolom photo (data URL snapshot, nullable) hanya bila belum ada; data
  // warga lama tetap bisa dibaca (photo = null → tampil inisial).
  // ALTER gagal bila kolom sudah ada → abaikan error itu.
  try {
    await client.execute('ALTER TABLE warga ADD COLUMN photo TEXT NULL');
  } catch { /* kolom photo sudah ada */ }

  // FITUR: Bukti pembayaran top-up (2026-11-08) — migrasi AMAN: tambah
  // kolom proof (data URL snapshot, nullable) hanya bila belum ada;
  // pengajuan lama tetap bisa dibaca (proof = null → "Tanpa bukti").
  try {
    await client.execute('ALTER TABLE topups ADD COLUMN proof TEXT NULL');
  } catch { /* kolom proof sudah ada */ }

  // FITUR: Kasir + Keuntungan 2026-12-20 — migrasi AMAN: kolom harga modal
  // products.cost_price (nullable) hanya bila belum ada. Barang lama tetap
  // utuh dengan cost_price = NULL (keuntungannya "belum terhitung" sampai
  // Admin mengisi harga modalnya). Tabel sales/sale_items dibuat lewat
  // SCHEMA_SQL (CREATE TABLE IF NOT EXISTS) di atas.
  try {
    await client.execute('ALTER TABLE products ADD COLUMN cost_price INTEGER NULL');
  } catch { /* kolom cost_price sudah ada */ }

  // FITUR: Scan barcode kasir 2026-12-20 — migrasi AMAN: kolom barcode
  // kemasan products.barcode (TEXT nullable) hanya bila belum ada.
  // Barang lama tetap utuh dengan barcode = NULL (belum bisa di-scan
  // sampai Admin mengisi/men-scan barcode-nya sekali di form barang).
  try {
    await client.execute('ALTER TABLE products ADD COLUMN barcode TEXT NULL');
  } catch { /* kolom barcode sudah ada */ }

  // FITUR: Aturan saldo 2026-12-21 — migrasi AMAN: kolom rincian konsumsi
  // lot pada pesanan + penjualan kasir (JSON nullable). Pesanan/penjualan
  // lama tetap utuh dengan NULL; bila dibatalkan, saldonya kembali sebagai
  // lot baru masa berlaku penuh (lihat restoreBalanceLots).
  try {
    await client.execute('ALTER TABLE orders ADD COLUMN balance_lot_consumption TEXT NULL');
  } catch { /* kolom balance_lot_consumption sudah ada */ }
  try {
    await client.execute('ALTER TABLE sales ADD COLUMN balance_lot_consumption TEXT NULL');
  } catch { /* kolom balance_lot_consumption sudah ada */ }

  // FITUR: Performa daftar barang 2026-12-23 — migrasi AMAN: kolom hash
  // gambar aditif (nullable) supaya query daftar/polling tidak lagi
  // membaca bytes foto dari database hanya untuk menghitung hash.
  // Nilai hash sama persis dengan hitungan lama (md5 12 hex data URL).
  for (const ddl of [
    'ALTER TABLE products ADD COLUMN image_hash TEXT NULL',
    'ALTER TABLE warga ADD COLUMN photo_hash TEXT NULL',
    'ALTER TABLE topups ADD COLUMN proof_hash TEXT NULL',
    'ALTER TABLE messages ADD COLUMN image_hash TEXT NULL',
  ]) {
    try { await client.execute(ddl); } catch { /* kolom hash sudah ada */ }
  }

  // FITUR: Pengajuan hapus akun warga 2026-12-29 — migrasi AMAN:
  // warga.delete_requested_at (nullable; NULL = tidak mengajukan) dan
  // snapshot nama pembeli sales.warga_name (nullable) supaya riwayat/
  // struk penjualan saldo tetap menampilkan nama walau akun warganya
  // sudah terhapus. Penjualan lama di-backfill sekali dari tabel warga
  // (flag salesWargaNameBackfilled); penjualan baru snapshot-nya
  // ditulis endpoint penjualan. Pesanan online sudah punya snapshot
  // orders.wargaName sejak awal.
  try {
    await client.execute('ALTER TABLE warga ADD COLUMN delete_requested_at TEXT NULL');
  } catch { /* kolom delete_requested_at sudah ada */ }
  try {
    await client.execute('ALTER TABLE sales ADD COLUMN warga_name TEXT NULL');
  } catch { /* kolom warga_name sudah ada */ }
  const saleNameBackfilled = await qOne("SELECT value FROM settings WHERE key = 'salesWargaNameBackfilled'");
  if (!saleNameBackfilled) {
    try {
      await run(
        'UPDATE sales SET warga_name = (SELECT name FROM warga WHERE warga.id = sales.warga_id) ' +
        'WHERE warga_name IS NULL AND warga_id IS NOT NULL'
      );
      await run("INSERT OR IGNORE INTO settings (key, value) VALUES ('salesWargaNameBackfilled', '1')");
    } catch (e) { console.error('Backfill nama pembeli penjualan gagal:', e.message); }
  }

  // FITUR: Skala 2026-11-14 — backfill tabel images dari gambar yang sudah
  // ada (produk, foto warga, pesan chat, bukti top-up, snapshot pesanan).
  // Sekali saja (flag imagesBackfilled di settings); gambar baru masuk
  // lewat storeImage di tiap endpoint tulis. Bila backfill gagal di tengah
  // jalan, flag tidak tersimpan dan backfill diulang saat start berikutnya.
  const backfilled = await qOne("SELECT value FROM settings WHERE key = 'imagesBackfilled'");
  if (!backfilled) {
    try {
      const existing = new Set((await q('SELECT hash FROM images')).map((r) => r.hash));
      const put = async (dataUrl) => {
        const h = imgHash(dataUrl);
        if (h && !existing.has(h)) { await storeImage(dataUrl); existing.add(h); }
      };
      for (const r of await q('SELECT image FROM products WHERE image IS NOT NULL')) await put(r.image);
      for (const r of await q('SELECT photo FROM warga WHERE photo IS NOT NULL')) await put(r.photo);
      for (const r of await q('SELECT image FROM messages WHERE image IS NOT NULL')) await put(r.image);
      for (const r of await q('SELECT proof FROM topups WHERE proof IS NOT NULL')) await put(r.proof);
      for (const o of await q('SELECT items FROM orders')) {
        for (const it of parseOrderItems(o.items)) if (it.image) await put(it.image);
      }
      await run("INSERT OR IGNORE INTO settings (key, value) VALUES ('imagesBackfilled', '1')");
    } catch (e) { console.error('Backfill images gagal:', e.message); }
  }

  // FITUR: Performa daftar barang 2026-12-23 — backfill kolom hash dari
  // gambar yang sudah ada (produk, foto warga, bukti top-up, gambar
  // chat). Sekali saja (flag imageHashColumnsBackfilled); hanya baris
  // berfoto yang hash-nya masih NULL yang disentuh, data lain tidak
  // diubah. Gambarnya sekalian didaftarkan ke tabel images (INSERT OR
  // IGNORE) supaya /api/img/<hash> pasti bisa menyajikannya. Bila gagal
  // di tengah jalan, flag tidak tersimpan dan backfill diulang saat
  // start berikutnya. Gambar baru sesudah ini hash-nya ditulis endpoint
  // tulis dalam transaksi yang sama dengan gambarnya.
  const hashBackfilled = await qOne("SELECT value FROM settings WHERE key = 'imageHashColumnsBackfilled'");
  if (!hashBackfilled) {
    try {
      const jobs = [
        ['products', 'image', 'image_hash'],
        ['warga', 'photo', 'photo_hash'],
        ['topups', 'proof', 'proof_hash'],
        ['messages', 'image', 'image_hash'],
      ];
      for (const [table, imgCol, hashCol] of jobs) {
        const rows = await q(
          'SELECT id, ' + imgCol + ' AS img FROM ' + table +
          ' WHERE ' + imgCol + ' IS NOT NULL AND ' + hashCol + ' IS NULL'
        );
        for (const r of rows) {
          const h = imgHash(r.img);
          if (!h) continue;
          await storeImage(r.img);
          await run('UPDATE ' + table + ' SET ' + hashCol + ' = ? WHERE id = ?', [h, r.id]);
        }
      }
      await run("INSERT OR IGNORE INTO settings (key, value) VALUES ('imageHashColumnsBackfilled', '1')");
    } catch (e) { console.error('Backfill kolom hash gambar gagal:', e.message); }
  }

  // FITUR: Settings default — ongkir Rp2.000, gratis ongkir saldo mati, toko buka
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['deliveryFee', '2000']
  );
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['freeShippingBalance', '0']
  );
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['storeOpen', '1']
  );
  // FITUR: Aturan saldo 2026-12-21 — default minimal top-up Rp50.000 dan
  // masa berlaku harga spesial 30 hari sejak top-up disetujui. Admin bisa
  // mengubah keduanya di Beranda; 0 = aturan itu nonaktif.
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['minTopup', '50000']
  );
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['specialPriceDays', '30']
  );
  // FITUR: Saklar saldo warga 2026-12-31 — bawaan AKTIF supaya perilaku
  // lama tidak berubah sebelum Admin mematikan dari Beranda. Mematikan
  // saklar tidak menghapus saldo/lot warga; hanya top-up dan pembayaran
  // saldo yang ditolak sampai saklar dinyalakan lagi.
  await client.execute(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
    ['saldoEnabled', '1']
  );

  // FITUR: Aturan saldo 2026-12-21 — grandfather saldo lama: warga yang
  // sudah punya saldo sebelum fitur ini dipasang mendapat satu lot
  // sebesar saldonya dengan masa berlaku penuh sejak migrasi (adil, saldo
  // tidak berubah). Sekali saja (flag balanceLotsBackfilled); bila gagal
  // di tengah jalan flag tidak tersimpan dan diulang start berikutnya.
  const lotsBackfilled = await qOne("SELECT value FROM settings WHERE key = 'balanceLotsBackfilled'");
  if (!lotsBackfilled) {
    try {
      const daysRow = await qOne("SELECT value FROM settings WHERE key = 'specialPriceDays'");
      const days = daysRow ? toInt(daysRow.value, 30) : 30;
      const now = new Date();
      const expiresAt = days > 0
        ? new Date(now.getTime() + days * 24 * 3600 * 1000).toISOString() : null;
      const rows = await q('SELECT id, balance FROM warga WHERE balance > 0');
      for (const w of rows) {
        await run(
          'INSERT INTO balance_lots (warga_id, amount_remaining, created_at, expires_at) VALUES (?, ?, ?, ?)',
          [w.id, w.balance, now.toISOString(), expiresAt]
        );
      }
      await run("INSERT OR IGNORE INTO settings (key, value) VALUES ('balanceLotsBackfilled', '1')");
    } catch (e) { console.error('Backfill lot saldo gagal:', e.message); }
  }
}

// ============================================================================
// FITUR: Helper umum
// ============================================================================
function nowIso() {
  return new Date().toISOString();
}

// FITUR: Kasir + Keuntungan 2026-12-20 — tanggal "per hari" memakai hari
// kalender WIB (UTC+7, zona toko), BUKAN tanggal UTC dari createdAt:
// penjualan jam 19.00 WIB harus masuk hari itu juga, bukan hari sebelumnya
// (19.00 WIB = 12.00 UTC masih hari yang sama, tapi 00.30 WIB = 17.30 UTC
// hari sebelumnya). created_at tetap disimpan ISO UTC seperti tabel lain;
// pengelompokan harinya yang digeser +7 jam.
const WIB_OFFSET_MS = 7 * 3600 * 1000;
function wibDateOf(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return new Date(t + WIB_OFFSET_MS).toISOString().slice(0, 10);
}
function todayWib() {
  return new Date(Date.now() + WIB_OFFSET_MS).toISOString().slice(0, 10);
}
function addDaysWib(dateStr, n) {
  const t = Date.parse(dateStr + 'T00:00:00.000Z');
  return new Date(t + n * 24 * 3600 * 1000).toISOString().slice(0, 10);
}
function isValidDateStr(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    Number.isFinite(Date.parse(s + 'T00:00:00.000Z'));
}

function sendJson(res, status, obj) {
  // Pengaman: ubah BigInt (mis. lastInsertRowid) jadi Number agar
  // JSON.stringify tidak melempar error.
  const body = JSON.stringify(obj, (k, v) => (typeof v === 'bigint' ? Number(v) : v));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

// FITUR: Baca body JSON (limit ~5MB, tolak bila melebihi)
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooBig = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) return reject(new Error('Body terlalu besar (maks ~5MB)'));
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Body bukan JSON yang valid'));
      }
    });
    req.on('error', reject);
  });
}

function toInt(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================================
// FITUR: Settings — baca/tulis (deliveryFee, freeShippingBalance, storeOpen,
// minTopup, specialPriceDays, saldoEnabled)
// ============================================================================
async function getSettings() {
  const rows = await q('SELECT key, value FROM settings');
  const out = {
    deliveryFee: 2000, freeShippingBalance: 0, storeOpen: 1,
    minTopup: 50000, specialPriceDays: 30, saldoEnabled: 1,
  };
  // FITUR: Keamanan Admin — hanya kunci toko yang dikembalikan; kunci
  // admin_* (hash password, secret TOTP) TIDAK PERNAH keluar lewat API ini.
  for (const r of rows) {
    if (Object.prototype.hasOwnProperty.call(out, r.key)) {
      out[r.key] = toInt(r.value, out[r.key]);
    }
  }
  return out;
}

async function setSettings(patch) {
  const allowed = ['deliveryFee', 'freeShippingBalance', 'storeOpen', 'minTopup', 'specialPriceDays', 'saldoEnabled'];
  for (const key of allowed) {
    if (patch[key] !== undefined && patch[key] !== null) {
      const v = toInt(patch[key]);
      if (v === null) continue;
      // freeShippingBalance, storeOpen & saldoEnabled hanya 0/1;
      // nominal/hari tidak boleh negatif (0 = aturan nonaktif untuk
      // minTopup/specialPriceDays).
      const val = (key === 'freeShippingBalance' || key === 'storeOpen' || key === 'saldoEnabled')
        ? String(v ? 1 : 0) : String(Math.max(0, v));
      await run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [key, val]
      );
    }
  }
  return getSettings();
}

// FITUR: Saklar saldo warga 2026-12-31 — pesan penolakan server yang
// sama untuk top-up, pesanan saldo, dan penjualan kasir saldo saat
// fitur dimatikan Admin. Harga spesial tetap boleh DITAMPILKAN ke warga
// sebagai penarik minat, tetapi tidak bisa dibayar sampai fitur aktif.
const SALDO_DISABLED_ERROR = 'Fitur saldo warga sedang nonaktif. Silakan bayar tunai atau QRIS.';

// ============================================================================
// FITUR: Aturan saldo 2026-12-21 — lot saldo + kelayakan harga spesial.
// Saldo total warga tetap warga.balance; lot hanya menentukan berapa
// saldo yang masih berhak harga spesial (saldo spesial E = sisa lot yang
// belum kedaluwarsa). Aturan harga (pesanan online + kasir saldo, sama
// persis): E >= total harga spesial -> seluruhnya harga spesial; E
// kurang -> seluruhnya harga normal (tanpa campur), saldo tetap bisa
// dipakai. Ongkir gratis bayar saldo tidak berubah.
// ============================================================================
function lotExpiresAt(days, from) {
  const d = toInt(days, 0);
  if (!d || d <= 0) return null; // 0 hari = harga spesial selalu berlaku
  const base = from ? new Date(from) : new Date();
  return new Date(base.getTime() + d * 24 * 3600 * 1000).toISOString();
}
function lotIsUnexpired(lot, now) {
  return !lot.expires_at || lot.expires_at > now;
}
async function specialBalanceInfo(wargaId, ex) {
  const now = nowIso();
  const lots = await q(
    'SELECT amount_remaining, expires_at FROM balance_lots ' +
    'WHERE warga_id = ? AND amount_remaining > 0',
    [wargaId], ex || null
  );
  let specialBalance = 0;
  let specialExpiresAt = null;
  for (const lot of lots) {
    if (!lotIsUnexpired(lot, now)) continue;
    specialBalance += Number(lot.amount_remaining) || 0;
    if (lot.expires_at && (!specialExpiresAt || lot.expires_at < specialExpiresAt)) {
      specialExpiresAt = lot.expires_at;
    }
  }
  return { specialBalance, specialExpiresAt };
}
// Peta warga_id -> {specialBalance, specialExpiresAt} untuk daftar warga
// (Admin + kasir) dalam satu query.
async function specialBalanceMap() {
  const now = nowIso();
  const lots = await q(
    'SELECT warga_id, amount_remaining, expires_at FROM balance_lots WHERE amount_remaining > 0'
  );
  const map = {};
  for (const lot of lots) {
    if (!lotIsUnexpired(lot, now)) continue;
    const cur = map[lot.warga_id] || { specialBalance: 0, specialExpiresAt: null };
    cur.specialBalance += Number(lot.amount_remaining) || 0;
    if (lot.expires_at && (!cur.specialExpiresAt || lot.expires_at < cur.specialExpiresAt)) {
      cur.specialExpiresAt = lot.expires_at;
    }
    map[lot.warga_id] = cur;
  }
  return map;
}
async function attachSpecialBalance(warga) {
  if (!warga) return warga;
  const info = await specialBalanceInfo(warga.id);
  return { ...warga, specialBalance: info.specialBalance, specialExpiresAt: info.specialExpiresAt };
}
async function createBalanceLot(wargaId, amount, days, ex) {
  if (!amount || amount <= 0) return null;
  const now = new Date();
  const info = await run(
    'INSERT INTO balance_lots (warga_id, amount_remaining, created_at, expires_at) VALUES (?, ?, ?, ?)',
    [wargaId, amount, now.toISOString(), lotExpiresAt(days, now)],
    ex || null
  );
  return numId(info.lastInsertRowid);
}
// Konsumsi lot sebesar amount: lot kedaluwarsa lebih dulu (paling lama),
// lalu lot belum kedaluwarsa paling lama (FIFO). Mengembalikan rincian
// [{lotId, amount, createdAt, expiresAt}] untuk disimpan di
// pesanan/penjualan supaya pembatalan mengembalikan persis seperti semula.
async function consumeBalanceLots(wargaId, amount, ex) {
  const now = nowIso();
  const lots = await q(
    'SELECT * FROM balance_lots WHERE warga_id = ? AND amount_remaining > 0 ' +
    'ORDER BY CASE WHEN expires_at IS NOT NULL AND expires_at <= ? THEN 0 ELSE 1 END, ' +
    'created_at ASC, id ASC',
    [wargaId, now], ex || null
  );
  let remaining = amount;
  const consumption = [];
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(Number(lot.amount_remaining) || 0, remaining);
    if (take <= 0) continue;
    await run(
      'UPDATE balance_lots SET amount_remaining = amount_remaining - ? WHERE id = ?',
      [take, lot.id], ex || null
    );
    consumption.push({
      lotId: lot.id, amount: take,
      createdAt: lot.created_at, expiresAt: lot.expires_at || null,
    });
    remaining -= take;
  }
  return consumption;
}
// Kembalikan lot saat pesanan/penjualan saldo dibatalkan. Rincian
// konsumsi ada -> lot asal ditambah kembali persis (termasuk tanggal
// kedaluwarsanya; bila baris lot sudah tidak ada, dibuat ulang dengan
// tanggal asal). Tanpa rincian (pesanan/penjualan sebelum fitur ini)
// atau rincian kurang dari total -> sisanya kembali sebagai lot baru
// masa berlaku penuh.
async function restoreBalanceLots(wargaId, consumptionJson, total, days, ex) {
  let consumption = [];
  if (Array.isArray(consumptionJson)) consumption = consumptionJson;
  else if (typeof consumptionJson === 'string' && consumptionJson) {
    try { consumption = JSON.parse(consumptionJson) || []; } catch (e) { consumption = []; }
  }
  let restored = 0;
  for (const c of consumption) {
    const amt = toInt(c && c.amount, 0);
    if (!amt || amt <= 0) continue;
    let updated = 0;
    if (c.lotId) {
      const info = await run(
        'UPDATE balance_lots SET amount_remaining = amount_remaining + ? ' +
        'WHERE id = ? AND warga_id = ?',
        [amt, c.lotId, wargaId], ex || null
      );
      updated = Number(info && info.rowsAffected) || 0;
    }
    if (!updated) {
      await run(
        'INSERT INTO balance_lots (warga_id, amount_remaining, created_at, expires_at) VALUES (?, ?, ?, ?)',
        [wargaId, amt, c.createdAt || nowIso(), c.expiresAt || null],
        ex || null
      );
    }
    restored += amt;
  }
  if (restored < total) {
    await createBalanceLot(wargaId, total - restored, days, ex);
  }
}

// ============================================================================
// FITUR: File statis dari ./public/
// ============================================================================
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  // FITUR: PWA — manifest harus disajikan sebagai application/manifest+json
  // supaya Chrome menerimanya sebagai manifest aplikasi.
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  // FITUR: Aplikasi terpisah — "/" = aplikasi Warga, "/admin" = aplikasi
  // Admin, "/kasir" = aplikasi Kasir (login PIN/sidik jari pegawai).
  // Satu server + satu database; data (pesanan, saldo, chat, penjualan)
  // tetap bersama dan terintegrasi.
  if (rel === '/' || rel === '') rel = '/warga.html';
  if (rel === '/admin' || rel === '/admin/') rel = '/admin.html';
  if (rel === '/kasir' || rel === '/kasir/') rel = '/kasir.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  // Cegah path traversal keluar dari public/
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return sendError(res, 403, 'Akses ditolak');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (rel === '/index.html') {
        // Frontend belum ada: beri info singkat, bukan error mentah
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>tokoku</h1><p>Backend berjalan. Frontend (public/index.html) belum tersedia.</p>');
        return;
      }
      return sendError(res, 404, 'File tidak ditemukan');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(data);
  });
}

// ============================================================================
// FITUR: Router API
// ============================================================================
async function handleApi(req, res, pathname, query) {
  // ---- Keamanan Admin (password + authenticator TOTP) -----------------------
  // Status publik: klien perlu tahu apakah password sudah ada & TOTP aktif
  // (untuk menampilkan kolom kode). TIDAK membocorkan apa pun selain itu.
  if (pathname === '/api/admin/status' && req.method === 'GET') {
    const auth = await getAdminAuth();
    // FITUR: Login sidik jari — passkeyEnabled supaya layar login tahu
    // apakah tombol "Masuk dengan sidik jari" perlu ditampilkan.
    const pk = await qOne('SELECT COUNT(*) AS c FROM admin_passkeys').catch(function () { return null; });
    return sendJson(res, 200, { hasPassword: !!auth.passwordHash, totpEnabled: auth.totpEnabled, passkeyEnabled: !!(pk && Number(pk.c) > 0) });
  }
  if (pathname === '/api/admin/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (loginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');
    const body = await readBody(req);
    const auth = await getAdminAuth();
    // Pesan error sengaja generik: jangan bocorkan apakah password atau kode
    // yang salah, atau apakah password sudah diatur.
    if (!auth.passwordHash || !verifyPassword(body.password, auth.passwordHash)) {
      recordLoginFail(ip);
      return sendError(res, 401, 'Password atau kode salah.');
    }
    if (auth.totpEnabled && !verifyTotp(auth.totpSecret, body.totp)) {
      recordLoginFail(ip);
      return sendError(res, 401, 'Password atau kode salah.');
    }
    resetLoginRate(ip);
    const sess = await createAdminSession();
    return sendJson(res, 200, { ok: true, token: sess.token, expiresAt: sess.expiresAt, totpEnabled: auth.totpEnabled });
  }
  if (pathname === '/api/admin/logout' && req.method === 'POST') {
    await deleteAdminSession(req);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/admin/me' && req.method === 'GET') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const auth = await getAdminAuth();
    return sendJson(res, 200, { ok: true, totpEnabled: auth.totpEnabled });
  }
  if (pathname === '/api/admin/totp/setup' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const auth = await getAdminAuth();
    let secret = auth.totpSecret;
    if (!secret) {
      secret = base32Encode(crypto.randomBytes(20));
      await setAdminSetting('admin_totp_secret', secret);
    }
    const otpauthUrl = 'otpauth://totp/' + encodeURIComponent('tokoku admin') +
      '?secret=' + secret + '&issuer=' + encodeURIComponent('tokoku');
    return sendJson(res, 200, { secret, otpauthUrl, enabled: auth.totpEnabled });
  }
  if (pathname === '/api/admin/totp/verify' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    const auth = await getAdminAuth();
    if (!auth.totpSecret || !verifyTotp(auth.totpSecret, body.code)) {
      return sendError(res, 400, 'Kode authenticator salah.');
    }
    await setAdminSetting('admin_totp_enabled', '1');
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/admin/totp/disable' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    const auth = await getAdminAuth();
    if (!auth.passwordHash || !verifyPassword(body.password, auth.passwordHash) ||
        (auth.totpEnabled && !verifyTotp(auth.totpSecret, body.code))) {
      return sendError(res, 401, 'Password atau kode salah.');
    }
    await deleteAdminSetting('admin_totp_secret');
    await setAdminSetting('admin_totp_enabled', '0');
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/admin/password/change' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    const auth = await getAdminAuth();
    if (!auth.passwordHash || !verifyPassword(body.currentPassword, auth.passwordHash) ||
        (auth.totpEnabled && !verifyTotp(auth.totpSecret, body.totp))) {
      return sendError(res, 401, 'Password atau kode salah.');
    }
    const next = String(body.newPassword || '');
    if (next.length < 8) return sendError(res, 400, 'Password baru minimal 8 karakter.');
    await setAdminSetting('admin_password_hash', hashPassword(next));
    // Keluar dari perangkat lain (sesi lain dihapus; sesi saat ini dipertahankan).
    await run('DELETE FROM admin_sessions WHERE token_hash <> ?', [sha256Hex(bearerToken(req))]);
    return sendJson(res, 200, { ok: true });
  }
  // ---- Login sidik jari Admin (passkey WebAuthn) ---------------------------
  // Daftar + hapus wajib sesi login — route di sini berada SEBELUM guard
  // adminProtected di bawah, jadi sesi dicek eksplisit di tiap handler
  // (adminProtected juga mencantumkannya sebagai lapisan kedua).
  if (pathname === '/api/admin/passkey/register/options' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const rpId = rpIdFromReq(req);
    const existing = await listPasskeys();
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('register'),
      rp: { id: rpId, name: 'tokoku' },
      user: { id: b64url(Buffer.from('tokoku-admin')), name: 'admin', displayName: 'Admin tokoku' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
      timeout: 60000,
      excludeCredentials: existing.map(function (p) { return { type: 'public-key', id: p.credential_id }; }),
    });
  }
  if (pathname === '/api/admin/passkey/register/verify' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    try {
      const rpId = rpIdFromReq(req);
      const parsed = await parseAttestation(body, rpId, 'register');
      await run(
        'INSERT INTO admin_passkeys (credential_id, public_key, sign_count, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(credential_id) DO UPDATE SET public_key = excluded.public_key, sign_count = excluded.sign_count',
        [parsed.credentialId, JSON.stringify(parsed.key), parsed.signCount, nowIso()]
      );
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendError(res, 400, 'Pendaftaran sidik jari gagal. Coba lagi.');
    }
  }
  if (pathname === '/api/admin/passkey/login/options' && req.method === 'POST') {
    const existing = await listPasskeys();
    if (!existing.length) return sendError(res, 400, 'Sidik jari belum terdaftar.');
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('login'),
      rpId: rpIdFromReq(req),
      allowCredentials: existing.map(function (p) { return { type: 'public-key', id: p.credential_id }; }),
      userVerification: 'required',
      timeout: 60000,
    });
  }
  if (pathname === '/api/admin/passkey/login/verify' && req.method === 'POST') {
    const ip = clientIp(req);
    if (loginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');
    const body = await readBody(req);
    try {
      const rpId = rpIdFromReq(req);
      const resp = (body && body.response) || {};
      const credId = String((body && (body.id || body.rawId)) || '');
      const row = credId ? await qOne('SELECT credential_id, public_key, sign_count FROM admin_passkeys WHERE credential_id = ?', [credId]) : null;
      if (!row) throw new Error('Credential tidak dikenal');
      const clientDataRaw = await verifyClientData(resp.clientDataJSON, 'webauthn.get', 'login', rpId);
      const authDataRaw = b64urlDecode(resp.authenticatorData);
      const authData = parseAuthData(authDataRaw);
      verifyRpAndFlags(authData, rpId);
      if (!verifyAssertionSignature(row.public_key, authDataRaw, clientDataRaw, resp.signature)) {
        throw new Error('Tanda tangan tidak valid');
      }
      // sign_count diperbarui tapi tidak ditolak bila 0 (authenticator
      // platform/HP sering selalu mengirim 0).
      await run('UPDATE admin_passkeys SET sign_count = ? WHERE credential_id = ?', [authData.signCount, row.credential_id]).catch(function () {});
      resetLoginRate(ip);
      const sess = await createAdminSession();
      return sendJson(res, 200, { ok: true, token: sess.token, expiresAt: sess.expiresAt });
    } catch (e) {
      recordLoginFail(ip);
      return sendError(res, 401, 'Sidik jari tidak dikenali.');
    }
  }
  if (pathname === '/api/admin/passkey/remove' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    await run('DELETE FROM admin_passkeys');
    return sendJson(res, 200, { ok: true });
  }
  // ---- Aplikasi Kasir terpisah: PIN + sidik jari pegawai -------------------
  // Route kasir berada SEBELUM guard adminProtected di bawah, jadi sesi
  // dicek eksplisit di tiap handler. Pengelolaan PIN hanya Admin;
  // endpoint kasir boleh sesi kasir ATAU admin; login PIN/sidik jari
  // publik (justru dipakai untuk masuk). Hati-hati: /api/admin/kasir/*
  // (pengelolaan PIN) beda dari /api/kasir/* (aplikasi kasir).
  if (pathname === '/api/admin/kasir/pin/status' && req.method === 'GET') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const pinHash = await getAdminSetting('kasir_pin_hash');
    return sendJson(res, 200, { pinSet: !!pinHash });
  }
  if (pathname === '/api/admin/kasir/pin' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    const pin = String((body && body.pin) || '');
    if (pin.length < 4 || pin.length > 12) {
      return sendError(res, 400, 'PIN kasir harus 4-12 karakter.');
    }
    await setAdminSetting('kasir_pin_hash', hashPassword(pin));
    return sendJson(res, 200, { ok: true, pinSet: true });
  }
  if (pathname === '/api/admin/kasir/pin/disable' && req.method === 'POST') {
    if (!(await requireAdmin(req))) return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    // Nonaktifkan login kasir sepenuhnya: PIN dihapus, semua sesi kasir
    // dicabut, dan semua sidik jari kasir dihapus supaya tidak ada jalan
    // masuk yang tersisa.
    await deleteAdminSetting('kasir_pin_hash');
    await run('DELETE FROM kasir_sessions');
    await run('DELETE FROM kasir_passkeys');
    return sendJson(res, 200, { ok: true, pinSet: false });
  }
  if (pathname === '/api/kasir/status' && req.method === 'GET') {
    const pinHash = await getAdminSetting('kasir_pin_hash');
    const pk = await qOne('SELECT COUNT(*) AS c FROM kasir_passkeys').catch(function () { return null; });
    return sendJson(res, 200, { pinSet: !!pinHash, passkeyEnabled: !!(pk && Number(pk.c) > 0) });
  }
  if (pathname === '/api/kasir/login' && req.method === 'POST') {
    const ip = clientIp(req);
    if (kasirLoginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');
    const body = await readBody(req);
    const pinHash = await getAdminSetting('kasir_pin_hash');
    if (!pinHash) return sendError(res, 400, 'PIN kasir belum diatur. Minta Admin mengaturnya di menu Keamanan.');
    if (!verifyPassword(String((body && body.pin) || ''), pinHash)) {
      recordKasirLoginFail(ip);
      return sendError(res, 401, 'PIN salah.');
    }
    resetKasirLoginRate(ip);
    const sess = await createKasirSession();
    return sendJson(res, 200, { ok: true, token: sess.token, expiresAt: sess.expiresAt });
  }
  if (pathname === '/api/kasir/logout' && req.method === 'POST') {
    await deleteKasirSession(req);
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/kasir/me' && req.method === 'GET') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    return sendJson(res, 200, { ok: true });
  }
  // Daftar barang grid kasir: termasuk barang tersembunyi (boleh dijual
  // di toko fisik), serializer kasir — barcode ikut (lookup scan lokal),
  // harga modal TIDAK pernah ikut.
  if (pathname === '/api/kasir/products/lite' && req.method === 'GET') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    const rows = await q('SELECT ' + PRODUCT_COLS_KASIR + ' FROM products ORDER BY name COLLATE NOCASE ASC');
    return sendJson(res, 200, rows.map(function (p) { return kasirProduct(p); }));
  }
  // Warga terverifikasi untuk pemilih pembayaran saldo: hanya field yang
  // dibutuhkan kasir (id, nama, saldo, saldo spesial, hash foto).
  if (pathname === '/api/kasir/warga/lite' && req.method === 'GET') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    // Saklar saldo nonaktif: kasir tidak perlu (dan tidak boleh melihat)
    // daftar saldo warga; penjualan saldo juga ditolak di /api/sales.
    if ((await getSettings()).saldoEnabled === 0) return sendJson(res, 200, []);
    const rows = await q("SELECT id, name, balance, photo_hash FROM warga WHERE status = 'approved' ORDER BY name COLLATE NOCASE ASC, id ASC");
    const specialMap = await specialBalanceMap();
    return sendJson(res, 200, rows.map(function (w) {
      const info = specialMap[w.id] || { specialBalance: 0, specialExpiresAt: null };
      return {
        id: w.id, name: w.name, balance: w.balance,
        specialBalance: info.specialBalance, specialExpiresAt: info.specialExpiresAt,
        photoHash: w.photo_hash || null,
      };
    }));
  }
  if (pathname === '/api/kasir/passkey/register/options' && req.method === 'POST') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    const existing = await listKasirPasskeys();
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('kasir-register'),
      rp: { id: rpIdFromReq(req), name: 'tokoku' },
      user: { id: b64url(Buffer.from('kasir')), name: 'kasir', displayName: 'Kasir tokoku' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
      attestation: 'none',
      timeout: 60000,
      excludeCredentials: existing.map(function (p) { return { type: 'public-key', id: p.credential_id }; }),
    });
  }
  if (pathname === '/api/kasir/passkey/register/verify' && req.method === 'POST') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    const body = await readBody(req);
    try {
      const parsed = await parseAttestation(body, rpIdFromReq(req), 'kasir-register');
      await run(
        'INSERT INTO kasir_passkeys (credential_id, public_key, sign_count, created_at) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(credential_id) DO UPDATE SET public_key = excluded.public_key, sign_count = excluded.sign_count',
        [parsed.credentialId, JSON.stringify(parsed.key), parsed.signCount, nowIso()]
      );
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendError(res, 400, 'Pendaftaran sidik jari gagal. Coba lagi.');
    }
  }
  if (pathname === '/api/kasir/passkey/login/options' && req.method === 'POST') {
    const existing = await listKasirPasskeys();
    if (!existing.length) return sendError(res, 400, 'Sidik jari kasir belum terdaftar.');
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('kasir-login'),
      rpId: rpIdFromReq(req),
      allowCredentials: existing.map(function (p) { return { type: 'public-key', id: p.credential_id }; }),
      userVerification: 'required',
      timeout: 60000,
    });
  }
  if (pathname === '/api/kasir/passkey/login/verify' && req.method === 'POST') {
    const ip = clientIp(req);
    if (kasirLoginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');
    const body = await readBody(req);
    try {
      // PIN adalah gerbang utama login kasir: bila PIN belum diatur /
      // dinonaktifkan, sidik jari tidak boleh jadi jalan masuk (passkey
      // ikut dihapus saat penonaktifan; cek ini lapisan kedua).
      const pinHash = await getAdminSetting('kasir_pin_hash');
      if (!pinHash) throw new Error('PIN kasir belum diatur');
      const rpId = rpIdFromReq(req);
      const resp = (body && body.response) || {};
      const credId = String((body && (body.id || body.rawId)) || '');
      const row = credId ? await qOne('SELECT credential_id, public_key, sign_count FROM kasir_passkeys WHERE credential_id = ?', [credId]) : null;
      if (!row) throw new Error('Credential tidak dikenal');
      const clientDataRaw = await verifyClientData(resp.clientDataJSON, 'webauthn.get', 'kasir-login', rpId);
      const authDataRaw = b64urlDecode(resp.authenticatorData);
      const authData = parseAuthData(authDataRaw);
      verifyRpAndFlags(authData, rpId);
      if (!verifyAssertionSignature(row.public_key, authDataRaw, clientDataRaw, resp.signature)) {
        throw new Error('Tanda tangan tidak valid');
      }
      await run('UPDATE kasir_passkeys SET sign_count = ? WHERE credential_id = ?', [authData.signCount, row.credential_id]).catch(function () {});
      resetKasirLoginRate(ip);
      const sess = await createKasirSession();
      return sendJson(res, 200, { ok: true, token: sess.token, expiresAt: sess.expiresAt });
    } catch (e) {
      recordKasirLoginFail(ip);
      return sendError(res, 401, 'Sidik jari tidak dikenali.');
    }
  }
  if (pathname === '/api/kasir/passkey/remove' && req.method === 'POST') {
    if (!(await requireKasirOrAdmin(req))) return sendError(res, 401, 'Sesi kasir tidak valid. Silakan login lagi.');
    await run('DELETE FROM kasir_passkeys');
    return sendJson(res, 200, { ok: true });
  }
  // FITUR: Keamanan Admin — endpoint admin wajib sesi login; endpoint warga
  // tetap publik (katalog, login/daftar warga, pesanan warga, chat warga,
  // saldo/top-up warga). Pengecualian kasir: endpoint penjualan boleh
  // sesi kasir (kasirAllowed); semua endpoint terlindungi lain tetap
  // admin-only sehingga sesi kasir ditolak 401 di sana.
  if (adminProtected(pathname, req.method) && !(await requireAdmin(req))) {
    if (!(kasirAllowed(pathname, req.method) && await requireKasir(req))) {
      return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    }
  }

  // FITUR: Skala 2026-11-14 — sajikan gambar sebagai file terpisah yang
  // bisa di-cache browser (seperti Shopee/Tokopedia). Alamat = hash konten
  // (12 hex), jadi gambar yang sama selalu di alamat yang sama dan TIDAK
  // PERNAH berubah → header immutable: browser mengunduh tiap foto sekali
  // saja lalu memakai ulang dari cache HP. Publik (tanpa sesi): foto
  // katalog memang publik, dan hash tidak bisa ditebak dari nama barang.
  const imgMatch = pathname.match(/^\/api\/img\/([0-9a-f]{12})$/);
  if (imgMatch && req.method === 'GET') {
    const row = await qOne('SELECT data FROM images WHERE hash = ?', [imgMatch[1]]);
    if (!row) return sendError(res, 404, 'Gambar tidak ditemukan');
    const m = String(row.data).match(/^data:([^;]+);base64,([\s\S]*)$/);
    if (!m) return sendError(res, 404, 'Gambar tidak ditemukan');
    const buf = Buffer.from(m[2], 'base64');
    res.writeHead(200, {
      'Content-Type': m[1],
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
    });
    return res.end(buf);
  }

  // ---- Settings ------------------------------------------------------------
  if (pathname === '/api/settings' && req.method === 'GET') {
    return sendJson(res, 200, await getSettings());
  }
  if (pathname === '/api/settings' && req.method === 'POST') {
    const body = await readBody(req);
    return sendJson(res, 200, await setSettings(body));
  }

  // ---- Produk --------------------------------------------------------------
  // Katalog warga (publik): TIDAK PERNAH menyertakan harga modal.
  if (pathname === '/api/products' && req.method === 'GET') {
    // Endpoint full lama: memang mengembalikan bytes foto, jadi kolom
    // image dibaca di sini saja (klien saat ini selalu memakai lite).
    const rows = await q(
      'SELECT ' + PRODUCT_COLS + ', image FROM products ORDER BY name COLLATE NOCASE ASC'
    );
    return sendJson(res, 200, rows.map(function (p) { return publicProduct(p, false); }));
  }
  // FITUR: Performa 2026-11-14 — daftar produk ringan tanpa bytes gambar
  // (dipakai refresh/polling; gambar diambil dari cache klien menurut
  // imageHash).
  // FITUR: Performa daftar barang 2026-12-23 — kolom image TIDAK lagi
  // dibaca dari database: imageHash diambil dari kolom image_hash.
  if (pathname === '/api/products/lite' && req.method === 'GET') {
    const rows = await q(
      'SELECT ' + PRODUCT_COLS + ' FROM products ORDER BY name COLLATE NOCASE ASC'
    );
    return sendJson(res, 200, rows.map(function (p) { return publicProduct(p, true); }));
  }
  // FITUR: Kasir + Keuntungan 2026-12-20 — daftar produk Admin (wajib sesi,
  // lihat adminProtected): sama seperti katalog warga tapi menyertakan
  // costPrice (harga modal) untuk form barang, kasir, dan keuntungan.
  if (pathname === '/api/admin/products' && req.method === 'GET') {
    const rows = await q(
      'SELECT ' + PRODUCT_COLS_ADMIN + ', image FROM products ORDER BY name COLLATE NOCASE ASC'
    );
    return sendJson(res, 200, rows.map(function (p) { return adminProduct(p, false); }));
  }
  if (pathname === '/api/admin/products/lite' && req.method === 'GET') {
    const rows = await q(
      'SELECT ' + PRODUCT_COLS_ADMIN + ' FROM products ORDER BY name COLLATE NOCASE ASC'
    );
    return sendJson(res, 200, rows.map(function (p) { return adminProduct(p, true); }));
  }
  // FITUR: Menu Restok 2026-12-31 — tambah stok banyak barang sekaligus
  // dari menu Restok Admin (wajib sesi Admin, lihat adminProtected; sesi
  // kasir ditolak 401). Body: { items: [{ productId, qty }, ...] }.
  // Stok BERTAMBAH sejumlah qty (bukan menimpa). Semua-atau-tidak-sama-
  // sekali: seluruh isian divalidasi dulu, lalu diterapkan dalam satu
  // transaksi — satu baris tidak valid / barang tidak ada membatalkan
  // semuanya tanpa perubahan sebagian. Baris productId yang sama
  // digabung jumlahnya. Respons hanya id/nama/jumlah/stok baru, tanpa
  // harga modal/barcode.
  if (pathname === '/api/admin/restock' && req.method === 'POST') {
    const b = await readBody(req);
    const items = b && Array.isArray(b.items) ? b.items : null;
    if (!items || !items.length) {
      return sendError(res, 400, 'Isi dulu jumlah restok minimal satu barang.');
    }
    if (items.length > 500) {
      return sendError(res, 400, 'Terlalu banyak barang dalam satu restok (maksimal 500).');
    }
    const merged = new Map();
    for (const it of items) {
      const pid = it && typeof it === 'object' ? Number(it.productId) : NaN;
      const qty = it && typeof it === 'object' ? Number(it.qty) : NaN;
      // Ketat: bilangan bulat positif saja (0, negatif, pecahan, teks,
      // boolean, null ditolak) — toInt() tidak dipakai karena memotong
      // pecahan diam-diam.
      if (!Number.isInteger(pid) || pid <= 0 ||
          typeof it.qty === 'boolean' || it.qty === null || it.qty === '' ||
          !Number.isInteger(qty) || qty <= 0 || qty > 100000) {
        return sendError(res, 400, 'Jumlah restok harus bilangan bulat positif untuk setiap barang.');
      }
      merged.set(pid, (merged.get(pid) || 0) + qty);
    }
    let updated;
    try {
      updated = await withTransaction(async (tx) => {
        const out = [];
        for (const [pid, qty] of merged) {
          const row = await qOne(
            'SELECT id, name, stock FROM products WHERE id = ?', [pid], tx
          );
          if (!row) {
            const err = new Error('Ada barang yang sudah tidak ditemukan. Muat ulang daftar restok, lalu coba lagi.');
            err.status = 400;
            throw err;
          }
          await run('UPDATE products SET stock = stock + ? WHERE id = ?', [qty, pid], tx);
          out.push({ id: Number(row.id), name: row.name, added: qty, stock: Number(row.stock || 0) + qty });
        }
        return out;
      });
    } catch (err) {
      if (err && err.status === 400) return sendError(res, 400, err.message);
      throw err;
    }
    const totalQty = updated.reduce(function (s, u) { return s + u.added; }, 0);
    return sendJson(res, 200, { ok: true, updated: updated, totalItems: updated.length, totalQty: totalQty });
  }
  if (pathname === '/api/products' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.name || toInt(b.price) === null || toInt(b.price) < 0) {
      return sendError(res, 400, 'Nama dan harga produk wajib diisi dengan benar');
    }
    const stock = toInt(b.stock, 0);
    if (stock === null || stock < 0) return sendError(res, 400, 'Stok tidak valid');
    const special = b.specialPrice === null || b.specialPrice === undefined || b.specialPrice === ''
      ? null : toInt(b.specialPrice);
    // FITUR: Kasir + Keuntungan — harga modal opsional (boleh kosong =
    // belum diisi); bila diisi harus bilangan >= 0.
    let costPrice = null;
    if (b.costPrice !== null && b.costPrice !== undefined && b.costPrice !== '') {
      costPrice = toInt(b.costPrice);
      if (costPrice === null || costPrice < 0) return sendError(res, 400, 'Harga modal tidak valid');
    }
    // FITUR: Scan barcode kasir — barcode opsional; bila diisi harus
    // unik antar barang supaya scan kasir tidak ambigu.
    const barcode = normalizeBarcode(b.barcode) || null;
    if (barcode) {
      const owner = await barcodeOwner(barcode, 0);
      if (owner) return sendError(res, 400, 'Barcode sudah dipakai barang "' + owner.name + '". Satu barcode hanya untuk satu barang.');
    }
    // FITUR: Performa daftar barang 2026-12-23 — image_hash ditulis dalam
    // transaksi yang sama dengan foto + pendaftaran ke tabel images,
    // supaya daftar lite tidak pernah perlu membaca bytes foto.
    let row;
    await withTransaction(async (tx) => {
      const info = await run(
        'INSERT INTO products (name, price, specialPrice, stock, category, image, image_hash, visible, cost_price, barcode) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          String(b.name).trim(), toInt(b.price), special, stock,
          b.category ? String(b.category) : '',
          b.image ? String(b.image) : null,
          b.image ? imgHash(String(b.image)) : null,
          b.visible === undefined ? 1 : (b.visible ? 1 : 0),
          costPrice,
          barcode,
        ],
        tx
      );
      if (b.image) await storeImage(String(b.image), tx);
      row = await qOne(
        'SELECT ' + PRODUCT_COLS_ADMIN + ', image FROM products WHERE id = ?',
        [numId(info.lastInsertRowid)], tx
      );
    });
    return sendJson(res, 201, adminProduct(row, false));
  }
  const productIdMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (productIdMatch && req.method === 'PUT') {
    const id = Number(productIdMatch[1]);
    const existing = await qOne('SELECT ' + PRODUCT_COLS_ADMIN + ' FROM products WHERE id = ?', [id]);
    if (!existing) return sendError(res, 404, 'Produk tidak ditemukan');
    const b = await readBody(req);
    const name = b.name !== undefined ? String(b.name).trim() : existing.name;
    const price = b.price !== undefined ? toInt(b.price) : existing.price;
    if (!name || price === null || price < 0) {
      return sendError(res, 400, 'Nama dan harga produk tidak valid');
    }
    const stock = b.stock !== undefined ? toInt(b.stock) : existing.stock;
    if (stock === null || stock < 0) return sendError(res, 400, 'Stok tidak valid');
    let special;
    if (b.specialPrice === undefined) special = existing.specialPrice;
    else if (b.specialPrice === null || b.specialPrice === '') special = null;
    else special = toInt(b.specialPrice);
    // FITUR: Kasir + Keuntungan — harga modal: tidak dikirim = tetap;
    // null/kosong = dikosongkan (belum diisi); selain itu bilangan >= 0.
    let costPrice;
    if (b.costPrice === undefined) costPrice = existing.cost_price;
    else if (b.costPrice === null || b.costPrice === '') costPrice = null;
    else {
      costPrice = toInt(b.costPrice);
      if (costPrice === null || costPrice < 0) {
        return sendError(res, 400, 'Harga modal tidak valid');
      }
    }
    // FITUR: Scan barcode kasir — barcode: tidak dikirim = tetap;
    // null/kosong = dikosongkan; selain itu harus unik antar barang
    // (barang ini sendiri dikecualikan).
    let barcode = normalizeBarcode(b.barcode);
    if (barcode === undefined) barcode = (existing.barcode === undefined ? null : existing.barcode);
    if (barcode) {
      const owner = await barcodeOwner(barcode, id);
      if (owner) return sendError(res, 400, 'Barcode sudah dipakai barang "' + owner.name + '". Satu barcode hanya untuk satu barang.');
    }
    // FITUR: Performa daftar barang 2026-12-23 — kolom image/image_hash
    // hanya disentuh bila foto memang dikirim (baru/dihapus); ubah field
    // lain tidak membaca/menulis ulang bytes foto. Foto baru: hash ikut
    // diperbarui + didaftarkan ke tabel images dalam transaksi yang sama.
    // Foto dihapus (image null/kosong): image dan image_hash jadi NULL.
    let row;
    await withTransaction(async (tx) => {
      const sets = ['name=?', 'price=?', 'specialPrice=?', 'stock=?', 'category=?', 'visible=?', 'cost_price=?', 'barcode=?'];
      const args = [
        name, price, special, stock,
        b.category !== undefined ? String(b.category) : existing.category,
        b.visible !== undefined ? (b.visible ? 1 : 0) : existing.visible,
        costPrice,
        barcode,
      ];
      if (b.image !== undefined) {
        sets.push('image=?', 'image_hash=?');
        args.push(b.image ? String(b.image) : null, b.image ? imgHash(String(b.image)) : null);
      }
      args.push(id);
      await run('UPDATE products SET ' + sets.join(', ') + ' WHERE id=?', args, tx);
      if (b.image) await storeImage(String(b.image), tx);
      row = await qOne(
        'SELECT ' + PRODUCT_COLS_ADMIN + ', image FROM products WHERE id = ?', [id], tx
      );
    });
    return sendJson(res, 200, adminProduct(row, false));
  }
  // FITUR: Hapus barang permanen 2026-12-22 — tombol Hapus di daftar
  // Barang Admin (wajib sesi Admin, lihat adminProtected; sesi kasir
  // ditolak 401). Hanya baris produk yang dihapus: gambar di tabel
  // images SENGAJA dibiarkan karena snapshot pesanan/penjualan lama
  // menunjuk fotonya lewat imageHash, jadi riwayat/struk tetap tampil.
  // Barcode barang terhapus otomatis bebas dipakai barang lain
  // (keunikan barcode dicek terhadap baris produk yang masih ada).
  const productDeleteMatch = pathname.match(/^\/api\/admin\/products\/(\d+)$/);
  if (productDeleteMatch && req.method === 'DELETE') {
    const id = Number(productDeleteMatch[1]);
    const existing = await qOne('SELECT id, name FROM products WHERE id = ?', [id]);
    if (!existing) return sendError(res, 404, 'Barang tidak ditemukan');
    // Barang yang masih ada di pesanan belum selesai (Baru/Diproses/
    // Sedang diantar) tidak boleh dihapus: pesanan itu masih harus
    // disiapkan/diantar dari stok barang ini. Pesanan Selesai/Dibatalkan
    // tidak menghalangi (snapshot-nya tetap utuh setelah barang dihapus).
    const openOrders = await q(
      "SELECT id, status, items FROM orders WHERE status IN ('baru', 'diproses', 'diantar') ORDER BY id ASC"
    );
    const statusLabel = { baru: 'Baru', diproses: 'Diproses', diantar: 'Sedang diantar' };
    for (const o of openOrders) {
      const inOrder = parseOrderItems(o.items).some(function (it) {
        return Number(it.productId) === id;
      });
      if (inOrder) {
        return sendError(res, 400,
          'Barang "' + existing.name + '" masih ada di pesanan #' + o.id +
          ' yang belum selesai (status ' + (statusLabel[o.status] || o.status) + '). ' +
          'Selesaikan atau batalkan pesanan itu dulu, baru barang bisa dihapus.');
      }
    }
    await run('DELETE FROM products WHERE id = ?', [id]);
    return sendJson(res, 200, { ok: true, deleted: { id: existing.id, name: existing.name } });
  }

  // ---- Registrasi & login warga --------------------------------------------
  // FITUR: Registrasi — phone unik; bila sudah terdaftar kembalikan akun lama
  if (pathname === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').trim();
    const blok = String(b.blok || '').trim();
    const houseNo = String(b.houseNo || '').trim();
    if (!name || !phone) return sendError(res, 400, 'Nama dan nomor HP wajib diisi');
    const existing = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE phone = ?', [phone]);
    if (existing) {
      return sendJson(res, 200, { alreadyRegistered: true, warga: wargaOut(existing) });
    }
    // FITUR: Foto profil warga — snapshot data URL saat daftar (opsional)
    // FITUR: Performa daftar barang 2026-12-23 — photo_hash ditulis dalam
    // transaksi yang sama; respons tanpa bytes foto (klien pakai hash).
    const photo = b.photo ? String(b.photo) : null;
    let warga;
    await withTransaction(async (tx) => {
      const info = await run(
        'INSERT INTO warga (name, phone, blok, houseNo, status, balance, photo, photo_hash, createdAt) ' +
        'VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
        [name, phone, blok, houseNo, 'pending', photo, photo ? imgHash(photo) : null, nowIso()],
        tx
      );
      if (photo) await storeImage(photo, tx);
      warga = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [numId(info.lastInsertRowid)], tx);
    });
    return sendJson(res, 201, { alreadyRegistered: false, warga: wargaOut(warga) });
  }
  // FITUR: Login warga by phone
  if (pathname === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    const phone = String(b.phone || '').trim();
    if (!phone) return sendError(res, 400, 'Nomor HP wajib diisi');
    const warga = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE phone = ?', [phone]);
    // FITUR: Skala 2026-11-14 — foto profil diambil lewat /api/img/:hash.
    // FITUR: Performa 2026-12-23 — login dipolling warga tiap 10 detik,
    // jadi bytes foto tidak lagi dibaca/dikirim (cukup photoHash).
    // FITUR: Login sidik jari Warga — wargaLoginOut menambahkan
    // passkeyEnabled (status sidik jari untuk menu Akun).
    return sendJson(res, 200, { found: !!warga, warga: await wargaLoginOut(warga) });
  }

  // ---- Login sidik jari Warga (passkey WebAuthn) ----------------------------
  // Route login (tanpa :id) diletakkan SEBELUM route /api/warga/:id/* di
  // bawah supaya tidak tertangkap pola :id. Daftar/hapus mengikuti model
  // warga yang ada (API percaya wargaId; PIN/sesi warga ditunda pemilik) —
  // pendaftaran hanya untuk warga terdaftar + approved.
  if (pathname === '/api/warga/passkey/login/options' && req.method === 'POST') {
    // Discoverable credential: TANPA allowCredentials, browser menampilkan
    // passkey tokoku yang ada di HP ini.
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('warga-login'),
      rpId: rpIdFromReq(req),
      userVerification: 'required',
      timeout: 60000,
    });
  }
  if (pathname === '/api/warga/passkey/login/verify' && req.method === 'POST') {
    const ip = clientIp(req);
    if (wargaLoginLocked(ip)) return sendError(res, 429, 'Terlalu banyak percobaan gagal. Coba lagi 15 menit lagi.');
    const body = await readBody(req);
    try {
      const rpId = rpIdFromReq(req);
      const resp = (body && body.response) || {};
      const credId = String((body && (body.id || body.rawId)) || '');
      const row = credId
        ? await qOne('SELECT credential_id, warga_id, public_key, sign_count FROM warga_passkeys WHERE credential_id = ?', [credId])
        : null;
      if (!row) throw new Error('Credential tidak dikenal');
      const clientDataRaw = await verifyClientData(resp.clientDataJSON, 'webauthn.get', 'warga-login', rpId);
      const authDataRaw = b64urlDecode(resp.authenticatorData);
      const authData = parseAuthData(authDataRaw);
      verifyRpAndFlags(authData, rpId);
      // userHandle discoverable credential = "warga-<id>" saat daftar;
      // bila authenticator mengirimnya, harus cocok dengan pemilik credential.
      if (resp.userHandle) {
        const handle = b64urlDecode(resp.userHandle).toString('utf8');
        if (handle !== 'warga-' + row.warga_id) throw new Error('Credential tidak cocok');
      }
      if (!verifyAssertionSignature(row.public_key, authDataRaw, clientDataRaw, resp.signature)) {
        throw new Error('Tanda tangan tidak valid');
      }
      // sign_count diperbarui tapi tidak ditolak bila 0 (authenticator
      // platform/HP sering selalu mengirim 0).
      await run('UPDATE warga_passkeys SET sign_count = ? WHERE credential_id = ?', [authData.signCount, row.credential_id]).catch(function () {});
      const warga = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [row.warga_id]);
      if (!warga) throw new Error('Warga tidak ditemukan');
      resetWargaLoginRate(ip);
      // Bentuk respons PERSIS sama dengan login nomor HP ({found, warga}).
      return sendJson(res, 200, { found: true, warga: await wargaLoginOut(warga) });
    } catch (e) {
      recordWargaLoginFail(ip);
      return sendError(res, 401, 'Sidik jari tidak dikenali.');
    }
  }
  const wargaPasskeyRegOptionsMatch = pathname.match(/^\/api\/warga\/(\d+)\/passkey\/register\/options$/);
  if (wargaPasskeyRegOptionsMatch && req.method === 'POST') {
    const id = Number(wargaPasskeyRegOptionsMatch[1]);
    const warga = await qOne('SELECT id, name, phone, status FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    if (warga.status !== 'approved') return sendError(res, 400, 'Warga belum terverifikasi.');
    const existing = await listWargaPasskeys(id);
    return sendJson(res, 200, {
      challenge: await newAdminChallenge('warga-register'),
      rp: { id: rpIdFromReq(req), name: 'tokoku' },
      user: { id: b64url(Buffer.from('warga-' + id, 'utf8')), name: warga.phone, displayName: warga.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      // Discoverable credential wajib: supaya login bisa tanpa
      // allowCredentials (browser menemukan passkey di HP sendiri).
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
      timeout: 60000,
      excludeCredentials: existing.map(function (p) { return { type: 'public-key', id: p.credential_id }; }),
    });
  }
  const wargaPasskeyRegVerifyMatch = pathname.match(/^\/api\/warga\/(\d+)\/passkey\/register\/verify$/);
  if (wargaPasskeyRegVerifyMatch && req.method === 'POST') {
    const id = Number(wargaPasskeyRegVerifyMatch[1]);
    const warga = await qOne('SELECT id, name, phone, status FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    if (warga.status !== 'approved') return sendError(res, 400, 'Warga belum terverifikasi.');
    const body = await readBody(req);
    try {
      const parsed = await parseAttestation(body, rpIdFromReq(req), 'warga-register');
      await run(
        'INSERT INTO warga_passkeys (credential_id, warga_id, public_key, sign_count, created_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(credential_id) DO UPDATE SET warga_id = excluded.warga_id, ' +
        'public_key = excluded.public_key, sign_count = excluded.sign_count',
        [parsed.credentialId, id, JSON.stringify(parsed.key), parsed.signCount, nowIso()]
      );
      return sendJson(res, 200, { ok: true, passkeyEnabled: true });
    } catch (e) {
      return sendError(res, 400, 'Pendaftaran sidik jari gagal. Coba lagi.');
    }
  }
  const wargaPasskeyRemoveMatch = pathname.match(/^\/api\/warga\/(\d+)\/passkey\/remove$/);
  if (wargaPasskeyRemoveMatch && req.method === 'POST') {
    const id = Number(wargaPasskeyRemoveMatch[1]);
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    await run('DELETE FROM warga_passkeys WHERE warga_id = ?', [id]);
    return sendJson(res, 200, { ok: true, passkeyEnabled: false });
  }

  // FITUR: Foto profil warga — ubah foto/nama/blok/nomor rumah warga.
  // photo boleh data URL baru, atau null/kosong untuk menghapus foto.
  const profileMatch = pathname.match(/^\/api\/warga\/(\d+)\/profile$/);
  if (profileMatch && req.method === 'PUT') {
    const id = Number(profileMatch[1]);
    const existing = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id]);
    if (!existing) return sendError(res, 404, 'Warga tidak ditemukan');
    const b = await readBody(req);
    const name = (b.name !== undefined && String(b.name).trim())
      ? String(b.name).trim() : existing.name;
    const blok = b.blok !== undefined ? String(b.blok) : existing.blok;
    const houseNo = b.houseNo !== undefined ? String(b.houseNo) : existing.houseNo;
    // FITUR: Performa 2026-12-23 — photo/photo_hash hanya disentuh bila
    // foto dikirim (baru/dihapus), dalam transaksi yang sama dengan
    // pendaftaran ke tabel images; respons tanpa bytes foto.
    let warga;
    await withTransaction(async (tx) => {
      if (b.photo === undefined) {
        await run('UPDATE warga SET name=?, blok=?, houseNo=? WHERE id=?',
          [name, blok, houseNo, id], tx);
      } else {
        const photo = b.photo ? String(b.photo) : null;
        await run('UPDATE warga SET photo=?, photo_hash=?, name=?, blok=?, houseNo=? WHERE id=?',
          [photo, photo ? imgHash(photo) : null, name, blok, houseNo, id], tx);
        if (photo) await storeImage(photo, tx);
      }
      warga = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id], tx);
    });
    return sendJson(res, 200, wargaOut(warga));
  }

  // FITUR: Pengajuan hapus akun warga 2026-12-29 — HANYA warga itu
  // sendiri yang bisa mengajukan (menu Akun); Admin tidak punya tombol
  // hapus sepihak, hanya menyetujui/menolak pengajuan ini. Mengikuti
  // model identitas warga yang ada (API percaya wargaId; PIN/sesi warga
  // ditunda pemilik) — model login tidak diubah.
  const deleteRequestMatch = pathname.match(/^\/api\/warga\/(\d+)\/delete-request$/);
  if (deleteRequestMatch && req.method === 'POST') {
    const id = Number(deleteRequestMatch[1]);
    const warga = await qOne('SELECT id, status, balance, delete_requested_at FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    if (warga.status !== 'approved') return sendError(res, 400, 'Akun belum terverifikasi.');
    // Mengajukan dua kali tidak menggandakan: cap waktu pertama dipertahankan.
    if (!warga.delete_requested_at) {
      await run('UPDATE warga SET delete_requested_at = ? WHERE id = ?', [nowIso(), id]);
    }
    const fresh = await qOne('SELECT delete_requested_at FROM warga WHERE id = ?', [id]);
    return sendJson(res, 200, { ok: true, deleteRequestedAt: fresh.delete_requested_at });
  }
  const deleteRequestCancelMatch = pathname.match(/^\/api\/warga\/(\d+)\/delete-request\/cancel$/);
  if (deleteRequestCancelMatch && req.method === 'POST') {
    const id = Number(deleteRequestCancelMatch[1]);
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    await run('UPDATE warga SET delete_requested_at = NULL WHERE id = ?', [id]);
    return sendJson(res, 200, { ok: true, deleteRequestedAt: null });
  }

  // ---- Admin: kelola warga -------------------------------------------------
  if (pathname === '/api/admin/warga' && req.method === 'GET') {
    // Endpoint full lama: bytes foto memang dikembalikan di sini saja.
    const rows = await q(
      'SELECT ' + WARGA_COLS + ', photo FROM warga ORDER BY createdAt DESC, id DESC'
    );
    const specialMap = await specialBalanceMap();
    return sendJson(res, 200, rows.map(function (w) {
      const info = specialMap[w.id] || { specialBalance: 0, specialExpiresAt: null };
      return {
        ...withWargaHash(w),
        specialBalance: info.specialBalance, specialExpiresAt: info.specialExpiresAt,
      };
    }));
  }
  // FITUR: Performa 2026-11-14 — daftar warga ringan tanpa foto (foto
  // diambil dari cache klien menurut photoHash).
  // FITUR: Performa 2026-12-23 — kolom photo tidak lagi dibaca; hash
  // dari kolom photo_hash.
  if (pathname === '/api/admin/warga/lite' && req.method === 'GET') {
    const rows = await q(
      'SELECT ' + WARGA_COLS + ' FROM warga ORDER BY createdAt DESC, id DESC'
    );
    const specialMap = await specialBalanceMap();
    return sendJson(res, 200, rows.map(function (w) {
      const info = specialMap[w.id] || { specialBalance: 0, specialExpiresAt: null };
      return {
        id: w.id, name: w.name, phone: w.phone, blok: w.blok,
        houseNo: w.houseNo, status: w.status, rejectReason: w.rejectReason,
        balance: w.balance, createdAt: w.createdAt,
        deleteRequestedAt: w.delete_requested_at || null,
        specialBalance: info.specialBalance, specialExpiresAt: info.specialExpiresAt,
        photoHash: w.photo_hash || null,
      };
    }));
  }
  const wargaApproveMatch = pathname.match(/^\/api\/admin\/warga\/(\d+)\/approve$/);
  if (wargaApproveMatch && req.method === 'POST') {
    const id = Number(wargaApproveMatch[1]);
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    await run("UPDATE warga SET status='approved', rejectReason=NULL WHERE id=?", [id]);
    return sendJson(res, 200, wargaOut(await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id])));
  }
  const wargaRejectMatch = pathname.match(/^\/api\/admin\/warga\/(\d+)\/reject$/);
  if (wargaRejectMatch && req.method === 'POST') {
    const id = Number(wargaRejectMatch[1]);
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    const b = await readBody(req);
    const reason = String(b.reason || '').trim();
    if (!reason) return sendError(res, 400, 'Alasan penolakan wajib diisi');
    await run("UPDATE warga SET status='rejected', rejectReason=? WHERE id=?", [reason, id]);
    return sendJson(res, 200, wargaOut(await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id])));
  }
  // FITUR: Pengajuan hapus akun warga 2026-12-29 — persetujuan Admin =
  // penghapusan permanen, HANYA untuk warga yang mengajukan sendiri
  // (tanpa pengajuan ditolak 400; tidak ada hapus sepihak). Pengaman:
  // top-up pending / pesanan belum selesai -> persetujuan ditolak 400
  // dan pengajuan tetap ada. Saldo masih ada TIDAK memblokir: sisa
  // saldo bisa diambil warga di tempat (keputusan Andrik 2026-12-29),
  // tapi Admin wajib mengirim konfirmasi balanceTakenConfirmed=true
  // (centang "Saldo sudah diambil warga di tempat" di modal Admin);
  // tanpa konfirmasi itu persetujuan bersaldo ditolak 400. Yang dihapus dalam
  // satu transaksi: baris warga, lot saldo, passkey, chat, riwayat
  // top-up akun itu. Pesanan lama + penjualan kasir + struk +
  // keuntungan TIDAK dihapus (snapshot nama pembeli dipertahankan).
  const wargaApproveDeleteMatch = pathname.match(/^\/api\/admin\/warga\/(\d+)\/approve-delete$/);
  if (wargaApproveDeleteMatch && req.method === 'POST') {
    const id = Number(wargaApproveDeleteMatch[1]);
    const warga = await qOne(
      'SELECT id, name, phone, balance, delete_requested_at FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    if (!warga.delete_requested_at) {
      return sendError(res, 400, 'Warga ini tidak mengajukan hapus akun.');
    }
    const body = await readBody(req).catch(function () { return {}; });
    // Saklar saldo nonaktif: saldo simulasi lama tidak menghalangi dan
    // konfirmasi saldo-diambil tidak diminta; top-up pending yang belum
    // bisa diproses selama fitur mati juga tidak menghalangi.
    const saldoEnabled = (await getSettings()).saldoEnabled !== 0;
    const balanceTaken = saldoEnabled ? (Number(warga.balance) || 0) : 0;
    if (balanceTaken > 0 && !(body && body.balanceTakenConfirmed === true)) {
      return sendError(res, 400,
        'Saldo ' + warga.name + ' masih Rp' + balanceTaken.toLocaleString('id-ID') +
        '. Sisa saldo bisa diambil warga di tempat — konfirmasi dulu bahwa saldo sudah diambil, baru pengajuan hapus akun bisa disetujui.');
    }
    const pendingTopup = saldoEnabled ? await qOne(
      "SELECT id FROM topups WHERE wargaId = ? AND status = 'pending' LIMIT 1", [id]) : null;
    if (pendingTopup) {
      return sendError(res, 400,
        warga.name + ' masih punya pengajuan top-up yang menunggu. Proses top-up itu dulu, baru pengajuan hapus akun bisa disetujui.');
    }
    const openOrder = await qOne(
      "SELECT id, status FROM orders WHERE wargaId = ? AND status IN ('baru', 'diproses', 'diantar') ORDER BY id ASC LIMIT 1",
      [id]);
    if (openOrder) {
      const label = { baru: 'Baru', diproses: 'Diproses', diantar: 'Sedang diantar' }[openOrder.status] || openOrder.status;
      return sendError(res, 400,
        warga.name + ' masih punya pesanan #' + openOrder.id + ' yang belum selesai (status ' + label +
        '). Selesaikan atau batalkan pesanan itu dulu, baru pengajuan hapus akun bisa disetujui.');
    }
    await withTransaction(async (tx) => {
      // Snapshot nama pembeli penjualan lama yang belum punya (jaring
      // pengaman di luar backfill start) sebelum baris warga hilang.
      await run('UPDATE sales SET warga_name = ? WHERE warga_id = ? AND warga_name IS NULL',
        [warga.name, id], tx);
      await run('DELETE FROM messages WHERE wargaId = ?', [id], tx);
      await run('DELETE FROM warga_passkeys WHERE warga_id = ?', [id], tx);
      await run('DELETE FROM balance_lots WHERE warga_id = ?', [id], tx);
      await run('DELETE FROM topups WHERE wargaId = ?', [id], tx);
      await run('DELETE FROM warga WHERE id = ?', [id], tx);
    });
    if (balanceTaken > 0) {
      console.log('Hapus akun warga #' + warga.id + ' (' + warga.name + '): saldo Rp' +
        balanceTaken.toLocaleString('id-ID') + ' sudah diambil warga di tempat.');
    }
    return sendJson(res, 200, {
      ok: true,
      deleted: { id: warga.id, name: warga.name, phone: warga.phone, balanceTaken: balanceTaken },
    });
  }
  const wargaRejectDeleteMatch = pathname.match(/^\/api\/admin\/warga\/(\d+)\/reject-delete$/);
  if (wargaRejectDeleteMatch && req.method === 'POST') {
    const id = Number(wargaRejectDeleteMatch[1]);
    const warga = await qOne('SELECT id, delete_requested_at FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    if (!warga.delete_requested_at) {
      return sendError(res, 400, 'Warga ini tidak mengajukan hapus akun.');
    }
    await run('UPDATE warga SET delete_requested_at = NULL WHERE id = ?', [id]);
    return sendJson(res, 200, wargaOut(await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id])));
  }
  // FITUR: Riwayat warga — profil + pesanan + top-up + total belanja
  const wargaHistoryMatch = pathname.match(/^\/api\/admin\/warga\/(\d+)\/history$/);
  if (wargaHistoryMatch && req.method === 'GET') {
    const id = Number(wargaHistoryMatch[1]);
    const warga = await qOne('SELECT ' + WARGA_COLS + ' FROM warga WHERE id = ?', [id]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    const orders = await q(
      'SELECT ' + ORDER_COLS + ' FROM orders WHERE wargaId = ? ORDER BY createdAt DESC, id DESC',
      [id]
    );
    const topups = await q(
      'SELECT ' + TOPUP_COLS + ' FROM topups WHERE wargaId = ? ORDER BY createdAt DESC, id DESC',
      [id]
    );
    const totalSpent = orders
      .filter((o) => o.status !== 'dibatalkan')
      .reduce((sum, o) => sum + o.total, 0);
    // FITUR: Skala 2026-11-14 — foto/bukti di riwayat diambil lewat
    // /api/img/:hash. FITUR: Performa 2026-12-23 — bytes foto warga +
    // bukti top-up tidak lagi dibaca/dikirim di riwayat (cukup hash).
    return sendJson(res, 200, {
      warga: await attachSpecialBalance(wargaOut(warga)),
      orders: orders.map(function (o) { return orderWithHash(o, false); }),
      topups: topups.map(function (t) { return topupOut(t); }),
      totalSpent,
    });
  }

  // ---- Top-up ---------------------------------------------------------------
  // FITUR: Top-up — tolak bila masih ada top-up pending milik warga itu
  if (pathname === '/api/topup' && req.method === 'POST') {
    const b = await readBody(req);
    const wargaId = toInt(b.wargaId);
    const amount = toInt(b.amount);
    const method = String(b.method || '');
    if (!wargaId || !amount || amount <= 0) {
      return sendJson(res, 400, { ok: false, error: 'Warga dan jumlah top-up tidak valid' });
    }
    if (!['qris', 'transfer', 'tunai'].includes(method)) {
      return sendJson(res, 400, { ok: false, error: 'Metode top-up tidak valid (qris/transfer/tunai)' });
    }
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [wargaId]);
    if (!warga) return sendJson(res, 404, { ok: false, error: 'Warga tidak ditemukan' });
    // Saklar saldo nonaktif: server menolak top-up baru (bukan hanya UI).
    if ((await getSettings()).saldoEnabled === 0) {
      return sendJson(res, 400, { ok: false, error: SALDO_DISABLED_ERROR });
    }
    // FITUR: Aturan saldo 2026-12-21 — minimal top-up (pengaturan Admin,
    // default Rp50.000; 0 = tanpa minimal) supaya dana yang masuk cukup
    // untuk diputar, bukan top-up pas-pasan sesaat sebelum belanja.
    const settings = await getSettings();
    if (settings.minTopup > 0 && amount < settings.minTopup) {
      return sendJson(res, 400, {
        ok: false,
        error: 'Minimal top-up Rp' + Number(settings.minTopup).toLocaleString('id-ID') + '.',
      });
    }
    const pending = await qOne(
      "SELECT id FROM topups WHERE wargaId = ? AND status = 'pending' LIMIT 1",
      [wargaId]
    );
    if (pending) {
      return sendJson(res, 400, {
        ok: false,
        error: 'Masih ada pengajuan top-up yang menunggu persetujuan. Tunggu sampai diproses admin.',
      });
    }
    // FITUR: Bukti pembayaran top-up — snapshot data URL (opsional,
    // sudah diperkecil di sisi warga sebelum dikirim).
    // FITUR: Performa 2026-12-23 — proof_hash ditulis dalam transaksi
    // yang sama; respons tanpa bytes bukti (cukup proofHash).
    let topup;
    await withTransaction(async (tx) => {
      const info = await run(
        "INSERT INTO topups (wargaId, amount, method, status, proof, proof_hash, createdAt) VALUES (?, ?, ?, 'pending', ?, ?, ?)",
        [wargaId, amount, method, b.proof ? String(b.proof) : null,
          b.proof ? imgHash(String(b.proof)) : null, nowIso()],
        tx
      );
      if (b.proof) await storeImage(String(b.proof), tx);
      topup = await qOne('SELECT ' + TOPUP_COLS + ' FROM topups WHERE id = ?', [numId(info.lastInsertRowid)], tx);
    });
    return sendJson(res, 201, { ok: true, topup: topupOut(topup) });
  }
  if (pathname === '/api/topup/pending' && req.method === 'GET') {
    // FITUR: Performa 2026-12-23 — daftar ini dipolling Admin: bytes
    // bukti + foto warga TIDAK dibaca/dikirim, cukup hash-nya (foto
    // diambil klien lewat /api/img/:hash dari cache HP).
    const rows = await q(
      'SELECT t.id, t.wargaId, t.amount, t.method, t.status, t.rejectReason, ' +
      't.proof_hash, t.createdAt, w.name AS wargaName, w.phone AS wargaPhone, ' +
      'w.photo_hash AS wargaPhotoHash ' +
      'FROM topups t JOIN warga w ON w.id = t.wargaId ' +
      "WHERE t.status = 'pending' ORDER BY t.createdAt ASC, t.id ASC"
    );
    return sendJson(res, 200, rows.map(function (t) {
      const out = topupOut(t);
      out.wargaPhotoHash = t.wargaPhotoHash || null;
      return out;
    }));
  }
  const topupApproveMatch = pathname.match(/^\/api\/topup\/(\d+)\/approve$/);
  if (topupApproveMatch && req.method === 'POST') {
    const id = Number(topupApproveMatch[1]);
    const topup = await qOne('SELECT ' + TOPUP_COLS + ' FROM topups WHERE id = ?', [id]);
    if (!topup) return sendError(res, 404, 'Top-up tidak ditemukan');
    if (topup.status !== 'pending') {
      return sendError(res, 400, 'Top-up sudah diproses sebelumnya');
    }
    // Saklar saldo nonaktif: persetujuan top-up ditolak sampai fitur
    // dinyalakan lagi (penolakan top-up tetap boleh untuk membersihkan
    // antrean; data top-up/saldo lama tidak dihapus).
    if ((await getSettings()).saldoEnabled === 0) {
      return sendError(res, 400, SALDO_DISABLED_ERROR);
    }
    // FITUR: Approve top-up menambah saldo warga (atomik) + membuat lot
    // saldo sebesar nominalnya: harga spesial berlaku selama masa berlaku
    // (pengaturan Admin, default 30 hari) sejak persetujuan ini; mengubah
    // pengaturan hanya memengaruhi top-up berikutnya.
    const settings = await getSettings();
    await withTransaction(async (tx) => {
      await run("UPDATE topups SET status='approved' WHERE id=?", [id], tx);
      await run('UPDATE warga SET balance = balance + ? WHERE id = ?', [topup.amount, topup.wargaId], tx);
      await createBalanceLot(topup.wargaId, topup.amount, settings.specialPriceDays, tx);
    });
    return sendJson(res, 200, topupOut(await qOne('SELECT ' + TOPUP_COLS + ' FROM topups WHERE id = ?', [id])));
  }
  const topupRejectMatch = pathname.match(/^\/api\/topup\/(\d+)\/reject$/);
  if (topupRejectMatch && req.method === 'POST') {
    const id = Number(topupRejectMatch[1]);
    const topup = await qOne('SELECT ' + TOPUP_COLS + ' FROM topups WHERE id = ?', [id]);
    if (!topup) return sendError(res, 404, 'Top-up tidak ditemukan');
    if (topup.status !== 'pending') {
      return sendError(res, 400, 'Top-up sudah diproses sebelumnya');
    }
    const b = await readBody(req);
    const reason = String(b.reason || '').trim();
    if (!reason) return sendError(res, 400, 'Alasan penolakan wajib diisi');
    await run("UPDATE topups SET status='rejected', rejectReason=? WHERE id=?", [reason, id]);
    return sendJson(res, 200, topupOut(await qOne('SELECT ' + TOPUP_COLS + ' FROM topups WHERE id = ?', [id])));
  }
  const balanceMatch = pathname.match(/^\/api\/warga\/(\d+)\/balance$/);
  if (balanceMatch && req.method === 'GET') {
    if ((await getSettings()).saldoEnabled === 0) {
      return sendError(res, 400, SALDO_DISABLED_ERROR);
    }
    const warga = await qOne('SELECT balance FROM warga WHERE id = ?', [Number(balanceMatch[1])]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    const info = await specialBalanceInfo(Number(balanceMatch[1]));
    return sendJson(res, 200, {
      balance: warga.balance,
      specialBalance: info.specialBalance,
      specialExpiresAt: info.specialExpiresAt,
    });
  }
  // FITUR: Status top-up warga — untuk menyembunyikan form bila ada pending
  const topupStatusMatch = pathname.match(/^\/api\/warga\/(\d+)\/topup-status$/);
  if (topupStatusMatch && req.method === 'GET') {
    if ((await getSettings()).saldoEnabled === 0) {
      return sendError(res, 400, SALDO_DISABLED_ERROR);
    }
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [Number(topupStatusMatch[1])]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    const pending = await qOne(
      "SELECT id FROM topups WHERE wargaId = ? AND status = 'pending' LIMIT 1",
      [Number(topupStatusMatch[1])]
    );
    return sendJson(res, 200, { hasPending: !!pending });
  }

  // ---- Pesanan --------------------------------------------------------------
  // FITUR: Buat pesanan — harga spesial saldo, cek stok, ongkir, cek saldo
  if (pathname === '/api/orders' && req.method === 'POST') {
    const b = await readBody(req);
    const wargaId = toInt(b.wargaId);
    const itemsReq = Array.isArray(b.items) ? b.items : [];
    const method = String(b.method || '');
    const slot = String(b.slot || '');
    const payment = String(b.payment || '');
    const note = String(b.note || '');
    if (!wargaId) return sendJson(res, 400, { ok: false, error: 'Warga tidak valid' });
    if (!itemsReq.length) return sendJson(res, 400, { ok: false, error: 'Keranjang masih kosong' });
    if (!['antar', 'ambil'].includes(method)) {
      return sendJson(res, 400, { ok: false, error: 'Metode pengiriman tidak valid (antar/ambil)' });
    }
    if (!['saldo', 'tunai'].includes(payment)) {
      return sendJson(res, 400, { ok: false, error: 'Cara bayar tidak valid (saldo/tunai)' });
    }
    // FITUR: Jam antar/ambil — 09.00-10.00, 11.00-12.00, 16.00-17.00, 19.00-20.00
    const validSlots = ['09.00-10.00', '11.00-12.00', '16.00-17.00', '19.00-20.00'];
    if (!validSlots.includes(slot)) {
      return sendJson(res, 400, { ok: false, error: 'Jam antar/ambil tidak valid' });
    }
    const settings = await getSettings();
    if (payment === 'saldo' && settings.saldoEnabled === 0) {
      return sendJson(res, 400, { ok: false, error: SALDO_DISABLED_ERROR });
    }
    if (settings.storeOpen === 0) {
      return sendJson(res, 400, { ok: false, error: 'Toko sedang tutup, pesanan belum bisa dibuat' });
    }
    const warga = await qOne('SELECT id, name, status, balance FROM warga WHERE id = ?', [wargaId]);
    if (!warga) return sendJson(res, 404, { ok: false, error: 'Warga tidak ditemukan' });
    if (warga.status !== 'approved') {
      return sendJson(res, 403, { ok: false, error: 'Akun belum disetujui admin, belum bisa belanja' });
    }

    // Hitung harga + cek stok. Dua total dihitung: harga spesial saldo
    // dan harga normal. FITUR: Aturan saldo 2026-12-21 — bayar saldo
    // memakai harga spesial untuk SELURUH pesanan hanya bila saldo
    // spesial (lot belum kedaluwarsa) >= total harga spesial; bila
    // kurang, seluruhnya harga normal (tanpa campur).
    const rawItems = [];
    let specialSubtotal = 0;
    let normalSubtotal = 0;
    for (const it of itemsReq) {
      const productId = toInt(it.productId);
      const qty = toInt(it.qty);
      if (!productId || !qty || qty <= 0) {
        return sendJson(res, 400, { ok: false, error: 'Jumlah barang tidak valid' });
      }
      const product = await qOne(
        'SELECT id, name, price, specialPrice, stock, visible, cost_price, image_hash FROM products WHERE id = ?',
        [productId]
      );
      if (!product) {
        // FITUR: Hapus barang permanen — barang di keranjang warga bisa
        // sudah dihapus Admin; tolak rapi dengan pesan jelas (bukan 500).
        return sendJson(res, 400, { ok: false, error: 'Ada barang di keranjang yang sudah tidak tersedia (mungkin sudah dihapus toko). Hapus barang itu dari keranjang, lalu coba lagi.' });
      }
      if (product.visible === 0) {
        return sendJson(res, 400, { ok: false, error: `Barang "${product.name}" sedang tidak tersedia` });
      }
      if (product.stock < qty) {
        // Angka sisa stok tidak ditampilkan ke warga (2026-12-24).
        return sendJson(res, 400, { ok: false, error: `Stok "${product.name}" tidak cukup.` });
      }
      const specialPrice = (product.specialPrice !== null && product.specialPrice !== undefined)
        ? product.specialPrice : product.price;
      rawItems.push({ product, qty, specialPrice });
      specialSubtotal += specialPrice * qty;
      normalSubtotal += product.price * qty;
    }

    // FITUR: Ongkir — ambil di toko gratis; antar = deliveryFee,
    // kecuali bayar saldo dan freeShippingBalance=1 → gratis (tidak
    // berubah oleh aturan saldo spesial).
    let deliveryFee = 0;
    if (method === 'antar') {
      deliveryFee = (payment === 'saldo' && settings.freeShippingBalance === 1)
        ? 0 : settings.deliveryFee;
    }
    let useSpecialPrice = false;
    if (payment === 'saldo') {
      const info = await specialBalanceInfo(wargaId);
      useSpecialPrice = info.specialBalance >= specialSubtotal + deliveryFee;
    }
    const items = rawItems.map(function (r) {
      // FITUR: Skala 2026-11-14 — snapshot pesanan menyimpan HASH foto saja
      // (bukan bytes penuh): fotonya diambil klien lewat /api/img/:hash dari
      // tabel images (sudah terdaftar saat barang dibuat/diubah + backfill).
      // Gambar tetap tampil walau barang diubah/dihapus, dan riwayat pesanan
      // tidak lagi menduplikasi bytes foto per item.
      // FITUR: Kasir + Keuntungan 2026-12-20 — snapshot ikut menyimpan
      // harga modal (costPrice) saat pesanan dibuat, supaya keuntungan
      // pesanan online bisa dihitung dari snapshot (bukan harga modal
      // terkini). Field ini HANYA untuk server: semua respons pesanan
      // membuangnya (orderWithHash/stripOrderCost) agar tidak bocor ke
      // warga. Pesanan lama tanpa costPrice = keuntungan baris itu belum
      // terhitung. Harga snapshot = harga yang benar-benar dibayar
      // (spesial/normal menurut aturan saldo di atas).
      return {
        productId: r.product.id, name: r.product.name, qty: r.qty,
        price: useSpecialPrice ? r.specialPrice : r.product.price,
        costPrice: (r.product.cost_price === undefined ? null : r.product.cost_price),
        imageHash: r.product.image_hash || null,
      };
    });
    const subtotal = useSpecialPrice ? specialSubtotal : normalSubtotal;
    const total = subtotal + deliveryFee;

    if (payment === 'saldo' && warga.balance < total) {
      return sendJson(res, 400, { ok: false, error: 'Saldo tidak cukup untuk pesanan ini' });
    }

    // Simpan pesanan + kurangi stok + kurangi saldo + konsumsi lot (atomik)
    let orderId;
    await withTransaction(async (tx) => {
      let consumption = null;
      if (payment === 'saldo') {
        consumption = await consumeBalanceLots(wargaId, total, tx);
      }
      const info = await run(
        'INSERT INTO orders (wargaId, wargaName, items, subtotal, deliveryFee, total, ' +
        "payment, method, slot, note, status, createdAt, balance_lot_consumption) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'baru', ?, ?)",
        [wargaId, warga.name, JSON.stringify(items), subtotal, deliveryFee, total,
          payment, method, slot, note, nowIso(),
          consumption ? JSON.stringify(consumption) : null],
        tx
      );
      orderId = numId(info.lastInsertRowid);
      for (const it of items) {
        await run('UPDATE products SET stock = stock - ? WHERE id = ?', [it.qty, it.productId], tx);
      }
      if (payment === 'saldo') {
        await run('UPDATE warga SET balance = balance - ? WHERE id = ?', [total, wargaId], tx);
      }
    });
    const order = await qOne('SELECT ' + ORDER_COLS + ' FROM orders WHERE id = ?', [orderId]);
    // FITUR: Kasir + Keuntungan — costPrice snapshot tidak dikirim ke warga.
    return sendJson(res, 201, { ok: true, order: stripOrderCost(order) });
  }

  // FITUR: Daftar pesanan (admin) — filter tanggal dibuat dan/atau slot
  if (pathname === '/api/orders' && req.method === 'GET') {
    const conditions = [];
    const params = [];
    if (query.date) {
      // createdAt disimpan ISO; filter berdasarkan tanggal UTC dari ISO
      conditions.push('substr(createdAt, 1, 10) = ?');
      params.push(query.date);
    }
    if (query.slot) {
      conditions.push('slot = ?');
      params.push(query.slot);
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const rows = await q(
      'SELECT ' + ORDER_COLS + ' FROM orders ' + where + ' ORDER BY createdAt DESC, id DESC',
      params
    );
    return sendJson(res, 200, rows.map(function (o) { return orderWithHash(o, false); }));
  }
  // FITUR: Performa 2026-11-14 — daftar pesanan ringan (item tanpa bytes
  // gambar snapshot, pakai imageHash; gambar diambil dari cache klien).
  if (pathname === '/api/orders/lite' && req.method === 'GET') {
    const conditions = [];
    const params = [];
    if (query.date) {
      conditions.push('substr(createdAt, 1, 10) = ?');
      params.push(query.date);
    }
    if (query.slot) {
      conditions.push('slot = ?');
      params.push(query.slot);
    }
    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
    const rows = await q(
      'SELECT ' + ORDER_COLS + ' FROM orders ' + where + ' ORDER BY createdAt DESC, id DESC',
      params
    );
    return sendJson(res, 200, rows.map(function (o) { return orderWithHash(o, true); }));
  }

  const wargaOrdersMatch = pathname.match(/^\/api\/warga\/(\d+)\/orders$/);
  if (wargaOrdersMatch && req.method === 'GET') {
    const wargaId = Number(wargaOrdersMatch[1]);
    const rows = await q(
      'SELECT ' + ORDER_COLS + ' FROM orders WHERE wargaId = ? ORDER BY createdAt DESC, id DESC',
      [wargaId]
    );
    return sendJson(res, 200, rows.map(function (o) { return orderWithHash(o, false); }));
  }
  // FITUR: Performa 2026-11-14 — pesanan warga ringan (tanpa bytes gambar).
  const wargaOrdersLiteMatch = pathname.match(/^\/api\/warga\/(\d+)\/orders\/lite$/);
  if (wargaOrdersLiteMatch && req.method === 'GET') {
    const wargaId = Number(wargaOrdersLiteMatch[1]);
    const rows = await q(
      'SELECT ' + ORDER_COLS + ' FROM orders WHERE wargaId = ? ORDER BY createdAt DESC, id DESC',
      [wargaId]
    );
    return sendJson(res, 200, rows.map(function (o) { return orderWithHash(o, true); }));
  }

  // FITUR: Batalkan pesanan (warga pemilik, hanya saat status 'baru')
  const cancelMatch = pathname.match(/^\/api\/orders\/(\d+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const id = Number(cancelMatch[1]);
    const b = await readBody(req);
    const wargaId = toInt(b.wargaId);
    const order = await qOne(
      'SELECT ' + ORDER_COLS + ', balance_lot_consumption FROM orders WHERE id = ?', [id]
    );
    if (!order) return sendJson(res, 404, { ok: false, error: 'Pesanan tidak ditemukan' });
    if (order.wargaId !== wargaId) {
      return sendJson(res, 403, { ok: false, error: 'Pesanan ini bukan milik Anda' });
    }
    if (order.status !== 'baru') {
      if (order.status === 'diproses' || order.status === 'diantar') {
        return sendJson(res, 400, { ok: false, error: 'Pesanan sudah diproses, tidak bisa dibatalkan' });
      }
      return sendJson(res, 400, { ok: false, error: `Pesanan berstatus "${order.status}", tidak bisa dibatalkan` });
    }
    // Kembalikan stok + saldo + lot bila bayar pakai saldo (atomik).
    // Lot kembali persis seperti semula dari rincian konsumsi; pesanan
    // lama tanpa rincian kembali sebagai lot baru masa berlaku penuh.
    const items = JSON.parse(order.items);
    const settings = await getSettings();
    await withTransaction(async (tx) => {
      await run("UPDATE orders SET status='dibatalkan' WHERE id=?", [id], tx);
      for (const it of items) {
        await run('UPDATE products SET stock = stock + ? WHERE id = ?', [it.qty, it.productId], tx);
      }
      if (order.payment === 'saldo') {
        await run('UPDATE warga SET balance = balance + ? WHERE id = ?', [order.total, order.wargaId], tx);
        await restoreBalanceLots(
          order.wargaId, order.balance_lot_consumption, order.total,
          settings.specialPriceDays, tx
        );
      }
    });
    const updated = await qOne('SELECT ' + ORDER_COLS + ' FROM orders WHERE id = ?', [id]);
    return sendJson(res, 200, { ok: true, order: stripOrderCost(updated) });
  }

  // FITUR: Admin ubah status pesanan. Antar ke rumah:
  // baru → diproses → diantar ("Sedang diantar") → selesai.
  // Ambil di toko tetap baru → diproses → selesai (tanpa "diantar";
  // server menolak status itu untuk pesanan ambil).
  const statusMatch = pathname.match(/^\/api\/orders\/(\d+)\/status$/);
  if (statusMatch && req.method === 'POST') {
    const id = Number(statusMatch[1]);
    const order = await qOne('SELECT id, status, method FROM orders WHERE id = ?', [id]);
    if (!order) return sendError(res, 404, 'Pesanan tidak ditemukan');
    const b = await readBody(req);
    const next = String(b.status || '');
    const allowed = {
      baru: ['diproses'],
      diproses: [order.method === 'antar' ? 'diantar' : 'selesai'],
      diantar: ['selesai'],
    };
    if (!allowed[order.status] || !allowed[order.status].includes(next)) {
      return sendError(res, 400,
        `Status pesanan tidak bisa diubah dari "${order.status}" ke "${next || '(kosong)'}"`);
    }
    await run('UPDATE orders SET status=? WHERE id=?', [next, id]);
    return sendJson(res, 200, stripOrderCost(await qOne('SELECT ' + ORDER_COLS + ' FROM orders WHERE id = ?', [id])));
  }

  // FITUR: Struk pesanan — halaman HTML gaya kertas thermal + tombol Cetak
  const strukMatch = pathname.match(/^\/api\/orders\/(\d+)\/struk$/);
  if (strukMatch && req.method === 'GET') {
    const order = await qOne('SELECT ' + ORDER_COLS + ' FROM orders WHERE id = ?', [Number(strukMatch[1])]);
    if (!order) return sendError(res, 404, 'Pesanan tidak ditemukan');
    const items = JSON.parse(order.items);
    const rupiah = (n) => 'Rp' + Number(n).toLocaleString('id-ID');
    const d = new Date(order.createdAt);
    const tanggal = d.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    const rowsHtml = items.map((it) => `
      <tr>
        <td>${escHtml(it.name)}<br><span class="kecil">${it.qty} x ${rupiah(it.price)}</span></td>
        <td class="kanan">${rupiah(it.qty * it.price)}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8">
<title>Struk #${order.id} — tokoku</title>
<style>
  body{font-family:monospace,monospace;font-size:14px;color:#000;margin:0;padding:16px}
  .struk{max-width:320px;margin:0 auto}
  h1{text-align:center;font-size:20px;margin:0}
  .tengah{text-align:center}.kanan{text-align:right}
  table{width:100%;border-collapse:collapse}
  td{padding:2px 0;vertical-align:top}
  hr{border:none;border-top:1px dashed #000;margin:8px 0}
  .kecil{font-size:12px;color:#333}
  button{display:block;margin:16px auto;padding:10px 24px;font-size:16px;cursor:pointer}
  @media print{button{display:none}body{padding:0}}
</style></head><body>
<div class="struk">
  <h1>tokoku</h1>
  <p class="tengah">Toko Klontong — Perum GKR</p>
  <hr>
  <p>No. Pesanan: #${order.id}<br>
  Tanggal: ${escHtml(tanggal)}<br>
  Pembeli: ${escHtml(order.wargaName)}<br>
  ${order.method === 'antar' ? 'Antar ke rumah' : 'Ambil di toko'} — Jam ${escHtml(order.slot)}<br>
  Cara bayar: ${order.payment === 'saldo' ? 'Saldo tokoku' : 'Tunai'}</p>
  <hr>
  <table>${rowsHtml}</table>
  <hr>
  <table>
    <tr><td>Subtotal</td><td class="kanan">${rupiah(order.subtotal)}</td></tr>
    <tr><td>Ongkir</td><td class="kanan">${order.deliveryFee ? rupiah(order.deliveryFee) : 'GRATIS'}</td></tr>
    <tr><td><strong>Total</strong></td><td class="kanan"><strong>${rupiah(order.total)}</strong></td></tr>
  </table>
  <hr>
  ${order.note ? `<p class="kecil">Catatan: ${escHtml(order.note)}</p>` : ''}
  ${order.payment === 'tunai' ? '<p class="tengah"><strong>Mohon bayar dengan uang pas</strong></p>' : ''}
  <p class="tengah kecil">Terima kasih sudah belanja di tokoku</p>
  <button onclick="window.print()">Cetak</button>
</div>
</body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  // ---- Kasir + Keuntungan ---------------------------------------------------
  // FITUR: Kasir + Keuntungan 2026-12-20 — penjualan langsung di toko oleh
  // Admin, terintegrasi katalog + stok yang sama dengan pesanan online.
  // FITUR: Aplikasi Kasir terpisah 2026-12-20 — endpoint penjualan juga
  // boleh sesi kasir (pegawai, lihat kasirAllowed); harga modal per baris
  // hanya dikirim ke sesi Admin, TIDAK PERNAH ke sesi kasir.
  // Harga SELALU diambil dari database server (klien hanya mengirim
  // productId + qty): tunai/QRIS memakai harga biasa; saldo warga memakai
  // harga spesial hanya bila saldo spesialnya (lot belum kedaluwarsa)
  // menutup total harga spesial, selain itu harga normal (aturan saldo).
  // Snapshot per baris (nama, harga
  // dikenakan, harga modal, hash foto) disimpan di sale_items supaya
  // riwayat + keuntungan tidak berubah walau barang diubah admin.
  function saleOut(sale, items, wargaName, includeCost) {
    return {
      id: sale.id,
      paymentMethod: sale.payment_method,
      wargaId: sale.warga_id,
      wargaName: wargaName || null,
      total: sale.total,
      paidAmount: sale.paid_amount,
      changeAmount: sale.change_amount,
      status: sale.status,
      createdAt: sale.created_at,
      items: (items || []).map(function (it) {
        const out = {
          productId: it.product_id, name: it.name, price: it.price,
          qty: it.qty, imageHash: it.image_hash,
        };
        if (includeCost) out.costPrice = it.cost_price;
        return out;
      }),
    };
  }
  // Batas UTC untuk satu hari kalender WIB: [hari-1 17:00Z, hari 17:00Z).
  function wibDayBounds(dateStr) {
    return [addDaysWib(dateStr, -1) + 'T17:00:00.000Z', dateStr + 'T17:00:00.000Z'];
  }

  if (pathname === '/api/sales' && req.method === 'POST') {
    const b = await readBody(req);
    const paymentMethod = String(b.paymentMethod || '');
    const itemsReq = Array.isArray(b.items) ? b.items : [];
    if (!['tunai', 'qris', 'saldo'].includes(paymentMethod)) {
      return sendJson(res, 400, { ok: false, error: 'Cara bayar tidak valid (tunai/qris/saldo)' });
    }
    if (!itemsReq.length) return sendJson(res, 400, { ok: false, error: 'Keranjang kasir masih kosong' });
    if (paymentMethod === 'saldo' && (await getSettings()).saldoEnabled === 0) {
      return sendJson(res, 400, { ok: false, error: SALDO_DISABLED_ERROR });
    }
    // Gabungkan baris barang yang sama supaya cek stok memakai jumlah total.
    const qtyByProduct = new Map();
    for (const it of itemsReq) {
      const productId = toInt(it.productId);
      const qty = toInt(it.qty);
      if (!productId || !qty || qty <= 0) {
        return sendJson(res, 400, { ok: false, error: 'Jumlah barang tidak valid' });
      }
      qtyByProduct.set(productId, (qtyByProduct.get(productId) || 0) + qty);
    }
    // FITUR: Aturan saldo 2026-12-21 — warga pembayar saldo dimuat lebih
    // dulu supaya kelayakan harga spesial (saldo spesial lot belum
    // kedaluwarsa >= total harga spesial) menentukan harga seluruh
    // penjualan, sama persis dengan pesanan online.
    let warga = null;
    if (paymentMethod === 'saldo') {
      const wargaId = toInt(b.wargaId);
      if (!wargaId) return sendJson(res, 400, { ok: false, error: 'Pilih warga yang membayar pakai saldo' });
      warga = await qOne('SELECT id, name, status, balance FROM warga WHERE id = ?', [wargaId]);
      if (!warga) return sendJson(res, 404, { ok: false, error: 'Warga tidak ditemukan' });
      if (warga.status !== 'approved') {
        return sendJson(res, 403, { ok: false, error: 'Akun warga belum disetujui admin' });
      }
    }
    const rawLines = [];
    let specialTotal = 0;
    let normalTotal = 0;
    for (const [productId, qty] of qtyByProduct) {
      const product = await qOne(
        'SELECT id, name, price, specialPrice, stock, visible, cost_price, image_hash FROM products WHERE id = ?',
        [productId]
      );
      if (!product) {
        // FITUR: Hapus barang permanen — barang di keranjang kasir bisa
        // sudah dihapus Admin; tolak rapi dengan pesan jelas (bukan 500).
        return sendJson(res, 400, { ok: false, error: 'Ada barang di keranjang kasir yang sudah tidak ada (mungkin sudah dihapus). Hapus barang itu dari keranjang, lalu coba lagi.' });
      }
      // Barang tersembunyi (visible=0) TETAP boleh dijual di kasir: itu
      // keputusan Admin di toko fisik, beda dengan pesanan online warga
      // yang menolak barang tersembunyi.
      if (product.stock < qty) {
        return sendJson(res, 400, { ok: false, error: `Stok "${product.name}" tidak cukup (tersisa ${product.stock})` });
      }
      const specialPrice = (product.specialPrice !== null && product.specialPrice !== undefined)
        ? product.specialPrice : product.price;
      rawLines.push({ product, qty, specialPrice });
      specialTotal += specialPrice * qty;
      normalTotal += product.price * qty;
    }
    let useSpecialPrice = false;
    if (paymentMethod === 'saldo') {
      const info = await specialBalanceInfo(warga.id);
      useSpecialPrice = info.specialBalance >= specialTotal;
    }
    const lines = rawLines.map(function (r) {
      return {
        productId: r.product.id, name: r.product.name,
        price: useSpecialPrice ? r.specialPrice : r.product.price,
        costPrice: (r.product.cost_price === undefined ? null : r.product.cost_price),
        qty: r.qty, imageHash: r.product.image_hash || null,
      };
    });
    const total = useSpecialPrice ? specialTotal : normalTotal;
    let paidAmount = null;
    let changeAmount = null;
    if (paymentMethod === 'tunai') {
      paidAmount = toInt(b.paidAmount);
      if (paidAmount === null || paidAmount < total) {
        return sendJson(res, 400, { ok: false, error: 'Uang dibayar kurang dari total belanja' });
      }
      changeAmount = paidAmount - total;
    }
    if (paymentMethod === 'saldo' && warga.balance < total) {
      return sendJson(res, 400, { ok: false, error: 'Saldo warga tidak cukup untuk penjualan ini' });
    }
    // Simpan penjualan + barisnya + kurangi stok (+ potong saldo + lot) atomik.
    let saleId;
    await withTransaction(async (tx) => {
      let consumption = null;
      if (paymentMethod === 'saldo') {
        consumption = await consumeBalanceLots(warga.id, total, tx);
      }
      const info = await run(
        'INSERT INTO sales (payment_method, warga_id, warga_name, total, paid_amount, change_amount, status, created_at, balance_lot_consumption) ' +
        "VALUES (?, ?, ?, ?, ?, ?, 'selesai', ?, ?)",
        [paymentMethod, warga ? warga.id : null, warga ? warga.name : null, total, paidAmount, changeAmount, nowIso(),
          consumption ? JSON.stringify(consumption) : null],
        tx
      );
      saleId = numId(info.lastInsertRowid);
      for (const ln of lines) {
        await run(
          'INSERT INTO sale_items (sale_id, product_id, name, price, cost_price, qty, image_hash) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?)',
          [saleId, ln.productId, ln.name, ln.price, ln.costPrice, ln.qty, ln.imageHash],
          tx
        );
        await run('UPDATE products SET stock = stock - ? WHERE id = ?', [ln.qty, ln.productId], tx);
      }
      if (paymentMethod === 'saldo') {
        await run('UPDATE warga SET balance = balance - ? WHERE id = ?', [total, warga.id], tx);
      }
    });
    const sale = await qOne('SELECT ' + SALE_COLS + ' FROM sales WHERE id = ?', [saleId]);
    const saleItems = await q('SELECT ' + SALE_ITEM_COLS + ' FROM sale_items WHERE sale_id = ? ORDER BY id ASC', [saleId]);
    let wargaBalance = null;
    let wargaSpecialBalance = null;
    if (warga) {
      const w2 = await qOne('SELECT balance FROM warga WHERE id = ?', [warga.id]);
      wargaBalance = w2 ? w2.balance : null;
      wargaSpecialBalance = (await specialBalanceInfo(warga.id)).specialBalance;
    }
    return sendJson(res, 201, {
      ok: true,
      sale: saleOut(sale, saleItems, warga ? warga.name : null, await requireAdmin(req)),
      wargaBalance, wargaSpecialBalance,
    });
  }

  // FITUR: Riwayat penjualan kasir per tanggal (hari kalender WIB).
  // Penjualan batal tetap ditampilkan (ditandai) tapi tidak masuk total.
  if (pathname === '/api/sales' && req.method === 'GET') {
    const date = query.date || todayWib();
    if (!isValidDateStr(date)) return sendError(res, 400, 'Tanggal tidak valid (YYYY-MM-DD)');
    const bounds = wibDayBounds(date);
    const sales = await q(
      'SELECT s.id, s.payment_method, s.warga_id, s.total, s.paid_amount, s.change_amount, ' +
      's.status, s.created_at, COALESCE(s.warga_name, w.name) AS wargaName FROM sales s LEFT JOIN warga w ON w.id = s.warga_id ' +
      'WHERE s.created_at >= ? AND s.created_at < ? ORDER BY s.created_at DESC, s.id DESC',
      bounds
    );
    let itemsBySale = {};
    if (sales.length) {
      const marks = sales.map(function () { return '?'; }).join(',');
      const itemRows = await q(
        'SELECT ' + SALE_ITEM_COLS + ' FROM sale_items WHERE sale_id IN (' + marks + ') ORDER BY id ASC',
        sales.map(function (s) { return s.id; })
      );
      for (const it of itemRows) {
        if (!itemsBySale[it.sale_id]) itemsBySale[it.sale_id] = [];
        itemsBySale[it.sale_id].push(it);
      }
    }
    const totals = { count: 0, omzet: 0, cancelledCount: 0, byMethod: { tunai: 0, qris: 0, saldo: 0 } };
    for (const s of sales) {
      if (s.status === 'batal') { totals.cancelledCount += 1; continue; }
      totals.count += 1;
      totals.omzet += s.total;
      if (totals.byMethod[s.payment_method] !== undefined) totals.byMethod[s.payment_method] += s.total;
    }
    const includeCost = await requireAdmin(req);
    return sendJson(res, 200, {
      date,
      sales: sales.map(function (s) { return saleOut(s, itemsBySale[s.id] || [], s.wargaName, includeCost); }),
      totals,
    });
  }

  // FITUR: Batalkan penjualan kasir — stok kembali, saldo warga kembali
  // bila bayar saldo, status jadi 'batal'. Pembatalan kedua ditolak.
  const saleCancelMatch = pathname.match(/^\/api\/sales\/(\d+)\/cancel$/);
  if (saleCancelMatch && req.method === 'POST') {
    const id = Number(saleCancelMatch[1]);
    const sale = await qOne('SELECT ' + SALE_COLS + ', balance_lot_consumption FROM sales WHERE id = ?', [id]);
    if (!sale) return sendJson(res, 404, { ok: false, error: 'Penjualan tidak ditemukan' });
    if (sale.status === 'batal') {
      return sendJson(res, 400, { ok: false, error: 'Penjualan sudah dibatalkan sebelumnya' });
    }
    const items = await q('SELECT ' + SALE_ITEM_COLS + ' FROM sale_items WHERE sale_id = ?', [id]);
    const settings = await getSettings();
    await withTransaction(async (tx) => {
      await run("UPDATE sales SET status='batal' WHERE id=?", [id], tx);
      for (const it of items) {
        await run('UPDATE products SET stock = stock + ? WHERE id = ?', [it.qty, it.product_id], tx);
      }
      if (sale.payment_method === 'saldo' && sale.warga_id) {
        await run('UPDATE warga SET balance = balance + ? WHERE id = ?', [sale.total, sale.warga_id], tx);
        // Lot kembali persis dari rincian konsumsi; penjualan lama tanpa
        // rincian kembali sebagai lot baru masa berlaku penuh.
        await restoreBalanceLots(
          sale.warga_id, sale.balance_lot_consumption, sale.total,
          settings.specialPriceDays, tx
        );
      }
    });
    const updated = await qOne(
      'SELECT s.id, s.payment_method, s.warga_id, s.total, s.paid_amount, s.change_amount, ' +
      's.status, s.created_at, COALESCE(s.warga_name, w.name) AS wargaName FROM sales s LEFT JOIN warga w ON w.id = s.warga_id WHERE s.id = ?',
      [id]
    );
    return sendJson(res, 200, { ok: true, sale: saleOut(updated, items, updated.wargaName, await requireAdmin(req)) });
  }

  // FITUR: Struk penjualan kasir — halaman HTML gaya kertas thermal +
  // tombol Cetak (pola sama dengan struk pesanan).
  const saleStrukMatch = pathname.match(/^\/api\/sales\/(\d+)\/struk$/);
  if (saleStrukMatch && req.method === 'GET') {
    const sale = await qOne(
      'SELECT s.id, s.payment_method, s.warga_id, s.total, s.paid_amount, s.change_amount, ' +
      's.status, s.created_at, COALESCE(s.warga_name, w.name) AS wargaName FROM sales s LEFT JOIN warga w ON w.id = s.warga_id WHERE s.id = ?',
      [Number(saleStrukMatch[1])]
    );
    if (!sale) return sendError(res, 404, 'Penjualan tidak ditemukan');
    const items = await q('SELECT ' + SALE_ITEM_COLS + ' FROM sale_items WHERE sale_id = ? ORDER BY id ASC', [sale.id]);
    const rupiah = (n) => 'Rp' + Number(n).toLocaleString('id-ID');
    const tanggal = new Date(sale.created_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });
    const methodLabel = sale.payment_method === 'saldo' ? 'Saldo tokoku'
      : (sale.payment_method === 'qris' ? 'QRIS' : 'Tunai');
    const rowsHtml = items.map((it) => `
      <tr>
        <td>${escHtml(it.name)}<br><span class="kecil">${it.qty} x ${rupiah(it.price)}</span></td>
        <td class="kanan">${rupiah(it.qty * it.price)}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8">
<title>Struk Kasir #${sale.id} — tokoku</title>
<style>
  body{font-family:monospace,monospace;font-size:14px;color:#000;margin:0;padding:16px}
  .struk{max-width:320px;margin:0 auto}
  h1{text-align:center;font-size:20px;margin:0}
  .tengah{text-align:center}.kanan{text-align:right}
  table{width:100%;border-collapse:collapse}
  td{padding:2px 0;vertical-align:top}
  hr{border:none;border-top:1px dashed #000;margin:8px 0}
  .kecil{font-size:12px;color:#333}
  button{display:block;margin:16px auto;padding:10px 24px;font-size:16px;cursor:pointer}
  @media print{button{display:none}body{padding:0}}
</style></head><body>
<div class="struk">
  <h1>tokoku</h1>
  <p class="tengah">Toko Klontong — Perum GKR</p>
  <hr>
  <p>No. Penjualan: #${sale.id}<br>
  Tanggal: ${escHtml(tanggal)}<br>
  ${sale.wargaName ? 'Pembeli: ' + escHtml(sale.wargaName) + '<br>' : ''}
  Cara bayar: ${methodLabel}${sale.status === 'batal' ? '<br><strong>*** DIBATALKAN ***</strong>' : ''}</p>
  <hr>
  <table>${rowsHtml}</table>
  <hr>
  <table>
    <tr><td><strong>Total</strong></td><td class="kanan"><strong>${rupiah(sale.total)}</strong></td></tr>
    ${sale.payment_method === 'tunai' ? `<tr><td>Uang dibayar</td><td class="kanan">${rupiah(sale.paid_amount)}</td></tr>
    <tr><td>Kembalian</td><td class="kanan">${rupiah(sale.change_amount)}</td></tr>` : ''}
  </table>
  <hr>
  <p class="tengah kecil">Terima kasih sudah belanja di tokoku</p>
  <button onclick="window.print()">Cetak</button>
</div>
</body></html>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }

  // FITUR: Keuntungan — per bulan + per hari (kasir vs pesanan online)
  // + per barang. Total satu bulan kalender ditambahkan 2026-12-31
  // (Andrik: "tidak ada total keuntungan dalam satu bulan").
  // Keuntungan baris = (harga dikenakan - harga modal snapshot) x qty.
  // Baris tanpa harga modal (cost null, termasuk pesanan lama sebelum
  // fitur ini) TIDAK dihitung nol diam-diam: omzetnya dilaporkan terpisah
  // sebagai unknownOmzet + daftar barangnya, supaya Admin tahu apa yang
  // belum terhitung. Ongkir pesanan online TIDAK masuk keuntungan.
  // Penjualan kasir batal dan pesanan dibatalkan tidak dihitung; pesanan
  // online dihitung sejak dibuat (stok + saldo sudah terpotong saat itu),
  // status baru/diproses/diantar/selesai semua ikut.
  // Hari = hari kalender WIB. Respons:
  //   { date, today,
  //     day: { date, kasir:{omzet,profit,unknownOmzet,unknownLines},
  //            online:{...}, total:{...}, unknownItems:[{name,qty,omzet}] },
  //     monthly: [{month:'YYYY-MM', kasir:{...}, online:{...}, total:{...},
  //                unknownItems:[{name,qty,omzet}]}]
  //              // 6 bulan kalender terakhir s.d. bulan ini (WIB),
  //              // urut lama -> baru; entri terakhir = bulan berjalan
  //     daily: [{date,kasirOmzet,kasirProfit,onlineOmzet,onlineProfit,
  //              totalProfit,unknownLines}]  // 30 hari terakhir s.d. hari ini
  //     items: { today:[...], d7:[...], d30:[...] },
  //       // per barang: {productId,name,qty,omzet,profit,unknownQty}
  //       // profit null bila semua barisnya tanpa harga modal
  //     missingCostProducts: [{id,name}] }  // katalog yang modalnya kosong
  if (pathname === '/api/profit' && req.method === 'GET') {
    const today = todayWib();
    const selDate = query.date || today;
    if (!isValidDateStr(selDate)) return sendError(res, 400, 'Tanggal tidak valid (YYYY-MM-DD)');
    const from30 = addDaysWib(today, -29);
    // FITUR: Keuntungan per bulan 2026-12-31 — 6 bulan kalender WIB
    // terakhir termasuk bulan berjalan. Jangkauan query diperlebar
    // sampai tanggal 1 bulan tertua itu; agregasi harian/per barang di
    // bawah tetap menyaring per tanggalnya sendiri, jadi angkanya tidak
    // berubah oleh pelebaran ini.
    const monthKeys = [];
    {
      let y = Number(today.slice(0, 4));
      let m = Number(today.slice(5, 7));
      for (let i = 0; i < 6; i++) {
        monthKeys.unshift(y + '-' + String(m).padStart(2, '0'));
        m -= 1;
        if (m === 0) { m = 12; y -= 1; }
      }
    }
    const fromMonth = monthKeys[0] + '-01';
    let minDate = selDate < from30 ? selDate : from30;
    if (fromMonth < minDate) minDate = fromMonth;
    const maxDate = selDate > today ? selDate : today;
    const rangeStart = addDaysWib(minDate, -1) + 'T17:00:00.000Z';
    const rangeEnd = maxDate + 'T17:00:00.000Z';

    // Kumpulkan baris penjualan dari dua sumber dengan bentuk seragam:
    // { date (WIB), source 'kasir'|'online', productId, name, price, cost, qty }
    const lines = [];
    const saleItemRows = await q(
      'SELECT si.product_id, si.name, si.price, si.cost_price, si.qty, s.created_at ' +
      'FROM sale_items si JOIN sales s ON s.id = si.sale_id ' +
      "WHERE s.status = 'selesai' AND s.created_at >= ? AND s.created_at < ?",
      [rangeStart, rangeEnd]
    );
    for (const r of saleItemRows) {
      lines.push({
        date: wibDateOf(r.created_at), source: 'kasir', productId: r.product_id,
        name: r.name, price: r.price, cost: r.cost_price, qty: r.qty,
      });
    }
    const orderRows = await q(
      "SELECT items, createdAt FROM orders WHERE status != 'dibatalkan' " +
      'AND createdAt >= ? AND createdAt < ?',
      [rangeStart, rangeEnd]
    );
    for (const o of orderRows) {
      const d = wibDateOf(o.createdAt);
      for (const it of parseOrderItems(o.items)) {
        lines.push({
          date: d, source: 'online', productId: it.productId,
          name: it.name, price: it.price,
          cost: (it.costPrice === undefined ? null : it.costPrice), qty: it.qty,
        });
      }
    }

    function emptyAgg() { return { omzet: 0, profit: 0, unknownOmzet: 0, unknownLines: 0 }; }
    function addLine(agg, ln) {
      const omzet = (Number(ln.price) || 0) * (Number(ln.qty) || 0);
      agg.omzet += omzet;
      if (ln.cost === null || ln.cost === undefined) {
        agg.unknownOmzet += omzet;
        agg.unknownLines += 1;
      } else {
        agg.profit += ((Number(ln.price) || 0) - Number(ln.cost)) * (Number(ln.qty) || 0);
      }
    }

    // Detail hari terpilih + daftar barang belum terhitung hari itu.
    const dayKasir = emptyAgg();
    const dayOnline = emptyAgg();
    const unknownByName = new Map();
    for (const ln of lines) {
      if (ln.date !== selDate) continue;
      addLine(ln.source === 'kasir' ? dayKasir : dayOnline, ln);
      if (ln.cost === null || ln.cost === undefined) {
        const key = String(ln.productId) + '|' + ln.name;
        const cur = unknownByName.get(key) || { name: ln.name, qty: 0, omzet: 0 };
        cur.qty += Number(ln.qty) || 0;
        cur.omzet += (Number(ln.price) || 0) * (Number(ln.qty) || 0);
        unknownByName.set(key, cur);
      }
    }
    const dayTotal = {
      omzet: dayKasir.omzet + dayOnline.omzet,
      profit: dayKasir.profit + dayOnline.profit,
      unknownOmzet: dayKasir.unknownOmzet + dayOnline.unknownOmzet,
      unknownLines: dayKasir.unknownLines + dayOnline.unknownLines,
    };

    // Deret 30 hari terakhir (termasuk hari ini), urut lama -> baru.
    const daily = [];
    const dailyByDate = new Map();
    for (let i = 29; i >= 0; i--) {
      const d = addDaysWib(today, -i);
      const entry = {
        date: d, kasirOmzet: 0, kasirProfit: 0,
        onlineOmzet: 0, onlineProfit: 0, totalProfit: 0, unknownLines: 0,
      };
      daily.push(entry);
      dailyByDate.set(d, entry);
    }
    for (const ln of lines) {
      const entry = dailyByDate.get(ln.date);
      if (!entry) continue;
      const agg = emptyAgg();
      addLine(agg, ln);
      if (ln.source === 'kasir') { entry.kasirOmzet += agg.omzet; entry.kasirProfit += agg.profit; }
      else { entry.onlineOmzet += agg.omzet; entry.onlineProfit += agg.profit; }
      entry.totalProfit += agg.profit;
      entry.unknownLines += agg.unknownLines;
    }

    // FITUR: Keuntungan per bulan 2026-12-31 — total satu bulan kalender
    // WIB (kasir vs online + total), cara hitung sama persis dengan per
    // hari: addLine yang sama, ongkir tidak ikut (baris pesanan hanya
    // item), batal/dibatalkan sudah tersaring di query, baris tanpa
    // harga modal masuk unknownOmzet/unknownLines + unknownItems.
    const monthly = monthKeys.map(function (mk) {
      return {
        month: mk, kasir: emptyAgg(), online: emptyAgg(),
        unknownByName: new Map(),
      };
    });
    const monthlyByKey = new Map(monthly.map(function (e) { return [e.month, e]; }));
    for (const ln of lines) {
      const entry = monthlyByKey.get(String(ln.date || '').slice(0, 7));
      if (!entry) continue;
      addLine(ln.source === 'kasir' ? entry.kasir : entry.online, ln);
      if (ln.cost === null || ln.cost === undefined) {
        const key = String(ln.productId) + '|' + ln.name;
        const cur = entry.unknownByName.get(key) || { name: ln.name, qty: 0, omzet: 0 };
        cur.qty += Number(ln.qty) || 0;
        cur.omzet += (Number(ln.price) || 0) * (Number(ln.qty) || 0);
        entry.unknownByName.set(key, cur);
      }
    }
    const monthlyOut = monthly.map(function (e) {
      return {
        month: e.month,
        kasir: e.kasir,
        online: e.online,
        total: {
          omzet: e.kasir.omzet + e.online.omzet,
          profit: e.kasir.profit + e.online.profit,
          unknownOmzet: e.kasir.unknownOmzet + e.online.unknownOmzet,
          unknownLines: e.kasir.unknownLines + e.online.unknownLines,
        },
        unknownItems: Array.from(e.unknownByName.values()),
      };
    });

    // Keuntungan per barang untuk periode hari ini / 7 hari / 30 hari
    // (kasir + online digabung), urut keuntungan terbesar; barang yang
    // semua barisnya tanpa modal (profit null) di urutan bawah.
    function itemsForPeriod(fromDate) {
      const byProduct = new Map();
      for (const ln of lines) {
        if (ln.date < fromDate || ln.date > today) continue;
        const key = String(ln.productId);
        let cur = byProduct.get(key);
        if (!cur) {
          cur = { productId: ln.productId, name: ln.name, qty: 0, omzet: 0, profit: 0, unknownQty: 0, knownQty: 0 };
          byProduct.set(key, cur);
        }
        cur.name = ln.name;
        cur.qty += Number(ln.qty) || 0;
        cur.omzet += (Number(ln.price) || 0) * (Number(ln.qty) || 0);
        if (ln.cost === null || ln.cost === undefined) {
          cur.unknownQty += Number(ln.qty) || 0;
        } else {
          cur.knownQty += Number(ln.qty) || 0;
          cur.profit += ((Number(ln.price) || 0) - Number(ln.cost)) * (Number(ln.qty) || 0);
        }
      }
      const arr = Array.from(byProduct.values()).map(function (c) {
        return {
          productId: c.productId, name: c.name, qty: c.qty, omzet: c.omzet,
          profit: c.knownQty > 0 ? c.profit : null, unknownQty: c.unknownQty,
        };
      });
      arr.sort(function (a, b) {
        if (a.profit === null && b.profit === null) return b.omzet - a.omzet;
        if (a.profit === null) return 1;
        if (b.profit === null) return -1;
        return b.profit - a.profit;
      });
      return arr;
    }

    const missingCostProducts = await q(
      'SELECT id, name FROM products WHERE cost_price IS NULL ORDER BY name COLLATE NOCASE ASC'
    );

    return sendJson(res, 200, {
      date: selDate,
      today,
      day: {
        date: selDate, kasir: dayKasir, online: dayOnline, total: dayTotal,
        unknownItems: Array.from(unknownByName.values()),
      },
      monthly: monthlyOut,
      daily,
      items: {
        today: itemsForPeriod(today),
        d7: itemsForPeriod(addDaysWib(today, -6)),
        d30: itemsForPeriod(from30),
      },
      missingCostProducts,
    });
  }

  // ---- Chat toko ------------------------------------------------------------
  // FITUR: Daftar thread chat — per warga, badge belum dibaca admin
  // (lite = tanpa foto warga, pakai wargaPhotoHash; foto diambil dari cache klien)
  async function loadChatThreads(lite) {
    // FITUR: Foto profil warga — Admin melihat foto warga di daftar chat
    // (null bila belum pasang foto). Lite (dipolling) cukup photo_hash;
    // full lama tetap mengembalikan bytes foto.
    // FITUR: Performa 2026-12-23 — bytes foto warga + gambar pesan
    // terakhir tidak lagi dibaca di jalur lite.
    const wargaList = await q(
      'SELECT id, name, photo_hash' + (lite ? '' : ', photo') +
      ' FROM warga ORDER BY name COLLATE NOCASE ASC'
    );
    // Ambil pesan terakhir tiap warga + hitungan belum dibaca dalam 2 query
    // gabungan (bukan N+1) — penting karena Turso jarak jauh: tiap query
    // adalah round-trip HTTP. Gambar pesan terakhir cukup penanda hash.
    const lastMsgs = await q(
      'SELECT m.id, m.wargaId, m.sender, m.text, m.image_hash, m.createdAt ' +
      'FROM messages m WHERE m.id IN ' +
      '(SELECT MAX(id) FROM messages GROUP BY wargaId)'
    );
    const lastByWarga = {};
    for (const m of lastMsgs) lastByWarga[m.wargaId] = m;
    const unreadRows = await q(
      "SELECT wargaId, COUNT(*) AS c FROM messages " +
      "WHERE sender = 'warga' AND readByAdmin = 0 GROUP BY wargaId"
    );
    const unreadByWarga = {};
    for (const r of unreadRows) unreadByWarga[r.wargaId] = r.c;
    return wargaList.map((w) => {
      const last = lastByWarga[w.id] || null;
      const t = {
        wargaId: w.id,
        wargaName: w.name,
        unreadAdmin: unreadByWarga[w.id] || 0,
        lastMessage: last
          ? { text: last.text, image: !!last.image_hash, sender: last.sender, createdAt: last.createdAt }
          : null,
      };
      if (lite) t.wargaPhotoHash = w.photo_hash || null;
      else { t.wargaPhoto = w.photo || null; t.wargaPhotoHash = w.photo_hash || imgHash(w.photo); }
      return t;
    });
  }
  if (pathname === '/api/chat/threads' && req.method === 'GET') {
    return sendJson(res, 200, await loadChatThreads(false));
  }
  // FITUR: Performa 2026-11-14 — thread chat ringan (tanpa foto warga).
  if (pathname === '/api/chat/threads/lite' && req.method === 'GET') {
    return sendJson(res, 200, await loadChatThreads(true));
  }
  const chatMatch = pathname.match(/^\/api\/chat\/(\d+)$/);
  if (chatMatch && req.method === 'GET') {
    const wargaId = Number(chatMatch[1]);
    const messages = await q(
      'SELECT ' + MESSAGE_COLS_LITE + ', image FROM messages WHERE wargaId = ? ORDER BY createdAt ASC, id ASC',
      [wargaId]
    );
    const unread = await qOne(
      "SELECT COUNT(*) AS c FROM messages WHERE wargaId = ? AND sender = 'admin' AND readByWarga = 0",
      [wargaId]
    );
    return sendJson(res, 200, {
      messages: messages.map(function (m) {
        const out = { ...m, imageHash: m.image_hash || imgHash(m.image) };
        delete out.image_hash;
        return out;
      }),
      unreadWarga: unread.c,
    });
  }
  // FITUR: Performa 2026-11-14 — pesan chat ringan (tanpa bytes gambar).
  const chatLiteMatch = pathname.match(/^\/api\/chat\/(\d+)\/lite$/);
  if (chatLiteMatch && req.method === 'GET') {
    const wargaId = Number(chatLiteMatch[1]);
    const messages = await q(
      'SELECT ' + MESSAGE_COLS_LITE + ' FROM messages WHERE wargaId = ? ORDER BY createdAt ASC, id ASC',
      [wargaId]
    );
    const unread = await qOne(
      "SELECT COUNT(*) AS c FROM messages WHERE wargaId = ? AND sender = 'admin' AND readByWarga = 0",
      [wargaId]
    );
    return sendJson(res, 200, {
      messages: messages.map(function (m) {
        return {
          id: m.id, wargaId: m.wargaId, sender: m.sender, text: m.text,
          createdAt: m.createdAt, readByAdmin: m.readByAdmin,
          readByWarga: m.readByWarga, imageHash: m.image_hash || null,
        };
      }),
      unreadWarga: unread.c,
    });
  }
  if (chatMatch && req.method === 'POST') {
    const wargaId = Number(chatMatch[1]);
    const warga = await qOne('SELECT id FROM warga WHERE id = ?', [wargaId]);
    if (!warga) return sendError(res, 404, 'Warga tidak ditemukan');
    const b = await readBody(req);
    const sender = String(b.sender || '');
    if (!['admin', 'warga'].includes(sender)) {
      return sendError(res, 400, "Pengirim harus 'admin' atau 'warga'");
    }
    // FITUR: Keamanan Admin 2026-11-14 — pesan sebagai 'admin' wajib sesi
    // login admin; kalau tidak, siapa pun bisa menyamar sebagai toko.
    // Pesan warga ('warga') tetap tanpa sesi (warga belum punya auth).
    if (sender === 'admin' && !(await requireAdmin(req))) {
      return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    }
    const text = String(b.text || '').trim();
    const image = b.image ? String(b.image) : null;
    if (!text && !image) return sendError(res, 400, 'Pesan kosong');
    // FITUR: Pesan baru dari warga → belum dibaca admin; dari admin → belum dibaca warga
    const readByAdmin = sender === 'admin' ? 1 : 0;
    const readByWarga = sender === 'warga' ? 1 : 0;
    // FITUR: Performa 2026-12-23 — image_hash ditulis dalam transaksi
    // yang sama; respons pesan tanpa bytes gambar (cukup imageHash,
    // klien memuat ulang daftar chat lite setelah kirim).
    let msg;
    await withTransaction(async (tx) => {
      const info = await run(
        'INSERT INTO messages (wargaId, sender, text, image, image_hash, createdAt, readByAdmin, readByWarga) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [wargaId, sender, text, image, image ? imgHash(image) : null, nowIso(), readByAdmin, readByWarga],
        tx
      );
      if (image) await storeImage(image, tx);
      msg = await qOne('SELECT ' + MESSAGE_COLS_LITE + ' FROM messages WHERE id = ?', [numId(info.lastInsertRowid)], tx);
    });
    return sendJson(res, 201, {
      id: msg.id, wargaId: msg.wargaId, sender: msg.sender, text: msg.text,
      createdAt: msg.createdAt, readByAdmin: msg.readByAdmin,
      readByWarga: msg.readByWarga, imageHash: msg.image_hash || null,
    });
  }
  // FITUR: Tandai semua pesan di thread sudah dibaca oleh pihak yang membuka
  const chatReadMatch = pathname.match(/^\/api\/chat\/(\d+)\/read$/);
  if (chatReadMatch && req.method === 'POST') {
    const wargaId = Number(chatReadMatch[1]);
    const b = await readBody(req);
    const by = String(b.by || '');
    // FITUR: Keamanan Admin 2026-11-14 — menandai dibaca sebagai 'admin'
    // wajib sesi login admin (kalau tidak, siapa pun bisa menghapus lencana
    // pesan belum dibaca milik admin).
    if (by === 'admin' && !(await requireAdmin(req))) {
      return sendError(res, 401, 'Sesi admin tidak valid. Silakan login lagi.');
    }
    if (by === 'admin') {
      await run("UPDATE messages SET readByAdmin = 1 WHERE wargaId = ? AND sender = 'warga'", [wargaId]);
    } else if (by === 'warga') {
      await run("UPDATE messages SET readByWarga = 1 WHERE wargaId = ? AND sender = 'admin'", [wargaId]);
    } else {
      return sendError(res, 400, "Parameter 'by' harus 'admin' atau 'warga'");
    }
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Endpoint tidak ditemukan');
}

// ============================================================================
// FITUR: Server HTTP — CORS, routing API vs file statis
// ============================================================================
const server = http.createServer(async (req, res) => {
  try {
    // FITUR: CORS izinkan semua origin
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      });
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const query = Object.fromEntries(url.searchParams.entries());
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, query);
    } else {
      serveStatic(req, res, pathname);
    }
  } catch (err) {
    console.error('Error:', err);
    if (!res.headersSent) sendError(res, 500, err.message || 'Terjadi kesalahan server');
    else res.end();
  }
});

// FITUR: Start — inisialisasi database dulu (skema + migrasi + default),
// baru dengarkan port. Bila init gagal, proses keluar dengan error jelas.
async function main() {
  await initDb();
  await seedAdminFromEnv();
  server.listen(PORT, () => {
    console.log(`tokoku berjalan di http://localhost:${PORT}`);
    console.log(USE_TURSO ? 'Database: Turso (remote)' : `Database: file lokal ${DB_PATH}`);
  });
}

main().catch((err) => {
  console.error('Gagal memulai server:', err);
  process.exit(1);
});
