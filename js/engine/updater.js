// Update panel dari repo GitHub publik (tanpa dependensi).
// Konfigurasi di update.json: { "repo": "pemilik/nama-repo", "branch": "main" }
// Versi dibaca dari CSXS/manifest.xml (ExtensionBundleVersion) — cukup naikkan versi di sana lalu push.
const https = require('https');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');

function get(url, asText, depth = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'AudioFX-panel', 'Cache-Control': 'no-cache' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 5) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).toString(), asText, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => { const b = Buffer.concat(chunks); resolve(asText ? b.toString('utf8') : b); });
    });
    req.setTimeout(30000, () => req.destroy(new Error('waktu habis')));
    req.on('error', reject);
  });
}

const versionOf = manifest => { const m = /ExtensionBundleVersion="([\d.]+)"/.exec(manifest); return m ? m[1] : null; };
function cmpVer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
function readConfig(extDir) {
  try { return JSON.parse(fs.readFileSync(path.join(extDir, 'update.json'), 'utf8')); } catch (e) { return {}; }
}
function localVersion(extDir) { return versionOf(fs.readFileSync(path.join(extDir, 'CSXS', 'manifest.xml'), 'utf8')); }

// Cek versi terbaru. Plugin boleh ada di akar repo atau di subfolder AudioFX/.
async function check(extDir) {
  const cfg = readConfig(extDir);
  if (!cfg.repo || !/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) return { configured: false, local: localVersion(extDir) };
  const branch = cfg.branch || 'main';
  const local = localVersion(extDir);
  let remote = null, dir = '';
  for (const d of [cfg.dir || '', 'AudioFX/']) {
    try { remote = versionOf(await get('https://raw.githubusercontent.com/' + cfg.repo + '/' + branch + '/' + d + 'CSXS/manifest.xml?t=' + Date.now(), true)); dir = d; break; } catch (e) { /* coba berikutnya */ }
  }
  if (!remote) throw new Error('belum ada AudioFX di repo ' + cfg.repo + ' (repo masih kosong, belum publik, atau branch bukan ' + branch + ')');
  return { configured: true, local, remote, newer: cmpVer(remote, local) > 0, repo: cfg.repo, branch, dir };
}

// Pembaca ZIP minimal (stored / deflate)
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('file zip rusak');
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('direktori zip rusak');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8').split('\\').join('/');
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.slice(ds, ds + csize);
    out.push({ name, data: method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : (() => { throw new Error('kompresi zip tidak didukung'); })() });
  }
  return out;
}

const SKIP = /(^|\/)(\.debug|\.git[^/]*|install\.bat|install\.command|update\.json|README\.md)$/;

// Unduh & pasang. Mengembalikan jumlah file yang ditulis.
async function install(extDir, info, onProgress = () => {}, zipBuf = null) {
  onProgress('Mengunduh…');
  const zip = zipBuf || await get('https://codeload.github.com/' + info.repo + '/zip/refs/heads/' + info.branch, false);
  onProgress('Membuka paket…');
  const files = unzip(zip);
  // cari folder yang berisi CSXS/manifest.xml
  const man = files.find(f => /(^|\/)CSXS\/manifest\.xml$/.test(f.name) && f.name.startsWith(files[0].name.split('/')[0] + '/' + info.dir));
  if (!man) throw new Error('manifest tidak ditemukan di paket');
  const root = man.name.slice(0, man.name.length - 'CSXS/manifest.xml'.length);
  const items = files.filter(f => f.name.startsWith(root)).map(f => ({ rel: f.name.slice(root.length), data: f.data })).filter(f => f.rel && !SKIP.test(f.rel));
  if (!items.some(f => f.rel === 'index.html')) throw new Error('paket tidak lengkap (index.html tidak ada)');
  // tulis ke folder sementara dulu, baru salin — kalau gagal di tengah, panel lama tetap utuh
  onProgress('Memasang…');
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'audiofx-upd-'));
  for (const f of items) { const t = path.join(stage, f.rel); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, f.data); }
  for (const f of items) { const t = path.join(extDir, f.rel); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(path.join(stage, f.rel), t); }
  try { fs.rmSync(stage, { recursive: true, force: true }); } catch (e) { /* abaikan */ }
  return items.length;
}

module.exports = { check, install, unzip, cmpVer, localVersion };
