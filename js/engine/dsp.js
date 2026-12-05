// DSP dasar untuk analisis: FFT, biquad, metrik per jendela audio.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}
const hannCache = {};
function hann(n) { return hannCache[n] || (hannCache[n] = Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)))); }

// Biquad RBJ
function biquad(type, f, sr, q = 0.7071, gainDb = 0) {
  const w = 2 * Math.PI * f / sr, cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q), A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'hs' || type === 'ls') {
    const sq = 2 * Math.sqrt(A) * al, g = type === 'hs' ? 1 : -1;
    b0 = A * ((A + 1) + g * (A - 1) * cs + sq); b1 = -2 * g * A * ((A - 1) + g * (A + 1) * cs); b2 = A * ((A + 1) + g * (A - 1) * cs - sq);
    a0 = (A + 1) - g * (A - 1) * cs + sq; a1 = 2 * g * ((A - 1) - g * (A + 1) * cs); a2 = (A + 1) - g * (A - 1) * cs - sq;
  } else if (type === 'pk') {
    b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
  } else {
    a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al;
    if (type === 'hp') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; } else { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; }
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
// Respons magnitudo (dB) biquad pada frekuensi f
function biquadDb(c, f, sr) {
  const w = 2 * Math.PI * f / sr, c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
  const nr = c.b0 + c.b1 * c1 + c.b2 * c2, ni = -(c.b1 * s1 + c.b2 * s2), dr = 1 + c.a1 * c1 + c.a2 * c2, di = -(c.a1 * s1 + c.a2 * s2);
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di) + 1e-30);
}
function filt(x, c) {
  const y = new Float32Array(x.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = c.b0 * x[i] + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2; x2 = x1; x1 = x[i]; y2 = y1; y1 = v; y[i] = v; }
  return y;
}
// Turunkan ke <= 48 kHz
function toMax48k(x, sr) {
  if (sr <= 48000) return { x, sr };
  const f = Math.round(sr / 48000), lp = filt(filt(x, biquad('lp', 20000, sr)), biquad('lp', 20000, sr));
  const y = new Float32Array(Math.floor(x.length / f)); for (let i = 0; i < y.length; i++) y[i] = lp[i * f];
  return { x: y, sr: sr / f };
}
const db = p => 10 * Math.log10(p + 1e-20);
function pct(arr, p) { if (!arr.length) return -120; const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }

const N = 4096;
const BANDS = { rumble: [20, 80], low: [80, 200], warm: [120, 250], mud: [200, 400], lowmid: [400, 1000], mid: [1000, 2000], presence: [2000, 5000], sib: [5000, 9000], air: [9000, 16000], voice: [300, 3400], hfx: [4000, 10000], vref: [300, 3000] };

// Analisis satu channel satu jendela -> data mentah yang nanti diagregasi
function analyzeWindow(x0, sr0, opts) {
  const { x, sr } = toMax48k(x0, sr0);
  // peak & clipping (di sampel asli)
  let peak = 0, clip = 0, run = 0;
  for (let i = 0; i < x0.length; i++) { const a = Math.abs(x0[i]); if (a > peak) peak = a; if (a >= 0.999) { if (++run === 3) clip++; } else run = 0; }
  // envelope 10 ms pita vokal (300–3400)
  const v = filt(filt(x, biquad('hp', 300, sr)), biquad('lp', 3400, sr));
  const hop = Math.round(sr / 100), env = [], envDb = [], fullDb = [];
  for (let i = 0; i + hop <= x.length; i += hop) {
    let s = 0, s2 = 0; for (let k = i; k < i + hop; k++) { s += v[k] * v[k]; s2 += x[k] * x[k]; }
    env.push(Math.sqrt(s / hop)); envDb.push(db(s / hop)); fullDb.push(db(s2 / hop));
  }
  // spektrum modulasi envelope (ritme suku kata 2–8 Hz)
  let mod = 0;
  { const M = 512, re = new Float64Array(M), im = new Float64Array(M), n = Math.min(env.length, M);
    let mean = 0; for (let i = 0; i < n; i++) mean += env[i]; mean /= n || 1;
    const w = hann(n); for (let i = 0; i < n; i++) re[i] = (env[i] - mean) * w[i];
    fft(re, im);
    let sp = 0, tot = 0; for (let k = 1; k < M / 2; k++) { const f = k * 100 / M, p = re[k] * re[k] + im[k] * im[k]; if (f >= 0.5 && f <= 25) tot += p; if (f >= 2 && f <= 8) sp += p; }
    mod = tot > 0 ? sp / tot : 0; }
  // spektrum per frame (N=4096, hop N/2), dikelompokkan nanti berdasarkan keras/pelan
  const frames = [];
  const w = hann(N), re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i + N <= x.length; i += N / 2) {
    let e = 0;
    for (let k = 0; k < N; k++) { re[k] = x[i + k] * w[k]; im[k] = 0; e += x[i + k] * x[i + k]; }
    fft(re, im);
    const ps = new Float32Array(N / 2); for (let k = 0; k < N / 2; k++) ps[k] = re[k] * re[k] + im[k] * im[k];
    frames.push({ e: db(e / N), ps });
  }
  // rasio frame berenergi rendah (ciri bicara: banyak jeda), dihitung per 1 detik
  let lef = 0, nb = 0;
  for (let i = 0; i + 100 <= env.length; i += 100) {
    let m = 0; for (let k = i; k < i + 100; k++) m += env[k] * env[k]; m = Math.sqrt(m / 100);
    if (m < 1e-5) continue;
    let low = 0; for (let k = i; k < i + 100; k++) if (env[k] < 0.5 * m) low++;
    lef += low / 100; nb++;
  }
  lef = nb ? lef / nb : 0;
  // variasi pusat spektrum antar frame (bicara berubah cepat antar vokal/konsonan)
  const cents = frames.map(f => { let s = 0, w = 0; for (let k = 2; k < f.ps.length; k++) { s += k * f.ps[k]; w += f.ps[k]; } return w > 0 ? s / w * sr / N : 0; });
  let cm = 0; cents.forEach(c => cm += c); cm /= cents.length || 1;
  let cv = 0; cents.forEach(c => cv += (c - cm) * (c - cm)); cv = Math.sqrt(cv / (cents.length || 1)) / (cm || 1);
  // loudness gaya BS.1770 (K-weighting), blok 400 ms hop 100 ms
  const kx = filt(filt(x, biquad('hs', 1681.97, sr, 0.7071, 4.0)), biquad('hp', 38.13, sr, 0.5003));
  const blk = Math.round(0.4 * sr), bh = Math.round(0.1 * sr), lufsBlocks = [];
  for (let i = 0; i + blk <= kx.length; i += bh) { let z = 0; for (let k = i; k < i + blk; k++) z += kx[k] * kx[k]; lufsBlocks.push(-0.691 + db(z / blk)); }
  return { sr, peak, clip, envDb, fullDb, env, mod, lef, centVar: cv, frames, noiseDb: pct(envDb, 0.1), lufsBlocks, f0: opts && opts.lite ? [] : pitchTrack(x, sr, env) };
}

// Nada dasar suara (autokorelasi, 60–400 Hz) pada frame bersuara
function pitchTrack(x, sr, env) {
  const f = Math.max(1, Math.floor(sr / 8000)), fs = sr / f;
  const lp = filt(filt(x, biquad('lp', 900, sr)), biquad('hp', 50, sr));
  const y = new Float32Array(Math.floor(lp.length / f)); for (let i = 0; i < y.length; i++) y[i] = lp[i * f];
  const W = Math.round(0.04 * fs), H = Math.round(0.02 * fs), lo = Math.floor(fs / 400), hi = Math.ceil(fs / 60), out = [];
  let emax = 0; for (const e of env) if (e > emax) emax = e;
  for (let i = 0; i + W + hi < y.length; i += H) {
    const ei = Math.min(env.length - 1, Math.floor(i * f / sr * 100)); if (env[ei] < emax * 0.25) continue;
    let e0 = 0; for (let k = 0; k < W; k++) e0 += y[i + k] * y[i + k]; if (e0 <= 1e-12) continue;
    let best = 0, lag = 0, prev = 1;
    for (let L = lo; L <= hi; L++) {
      let r = 0, e1 = 0; for (let k = 0; k < W; k++) { r += y[i + k] * y[i + k + L]; e1 += y[i + k + L] * y[i + k + L]; }
      const v = r / Math.sqrt(e0 * e1 + 1e-20);
      if (v > best && v > prev - 1) { best = v; lag = L; }
      if (best > 0.85 && v < best - 0.2) break; // ambil puncak pertama yang kuat (hindari oktaf bawah)
      prev = v;
    }
    if (best > 0.6 && lag) out.push(fs / lag);
  }
  return out;
}
// Pita 1/3 oktaf, daya pita dalam dBFS (RMS) dari spektrum frame Hann N titik
const THIRD = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500];
function bandDb(ps, sr, lo, hi) {
  const df = sr / N; let s = 0;
  for (let i = Math.max(1, Math.ceil(lo / df)); i <= Math.min(ps.length - 1, Math.floor(hi / df)); i++) s += ps[i];
  return db(2 * s / (N * N * 0.375));
}
const R6 = Math.pow(2, 1 / 6);
const thirds = (ps, sr) => THIRD.map(fc => fc * R6 < sr / 2 ? bandDb(ps, sr, fc / R6, fc * R6) : -120);
// Loudness terintegrasi bergerbang (−70 LUFS absolut, −10 LU relatif)
function gatedLoudness(blocks) {
  const mean = ls => 10 * Math.log10(ls.reduce((s, l) => s + Math.pow(10, l / 10), 0) / ls.length);
  const g1 = blocks.filter(l => l > -70); if (!g1.length) return { lufs: -70, gated: [] };
  const rel = mean(g1) - 10, g2 = g1.filter(l => l > rel);
  return { lufs: g2.length ? mean(g2) : mean(g1), gated: g2 };
}

// Korelasi bentuk gelombang (sumber listrik sama -> tinggi; bocoran akustik -> rendah)
function down16k(x, sr) {
  const f = Math.max(1, Math.round(sr / 16000));
  const lp = filt(filt(x, biquad('lp', 6000, sr)), biquad('lp', 6000, sr));
  const y = new Float64Array(Math.floor(x.length / f)); for (let i = 0; i < y.length; i++) y[i] = lp[i * f];
  return y;
}
function waveCorr(a, srA, b, srB) {
  const A = down16k(a, srA), B = down16k(b, srB);
  let M = 1; while (M < A.length + B.length) M <<= 1;
  const ar = new Float64Array(M), ai = new Float64Array(M), br = new Float64Array(M), bi = new Float64Array(M);
  let ea = 0, eb = 0;
  for (let i = 0; i < A.length; i++) { ar[i] = A[i]; ea += A[i] * A[i]; }
  for (let i = 0; i < B.length; i++) { br[i] = B[i]; eb += B[i] * B[i]; }
  fft(ar, ai); fft(br, bi);
  for (let k = 0; k < M; k++) { const r = ar[k] * br[k] + ai[k] * bi[k], i = ai[k] * br[k] - ar[k] * bi[k]; ar[k] = r; ai[k] = -i; }
  fft(ar, ai); // konjugat trik: hasil = M * xcorr (terbalik)
  let best = 0, lag = 0; const maxLag = 16000; // ±1 s
  for (let k = 0; k < M; k++) { const l = k < M / 2 ? k : k - M; if (Math.abs(l) > maxLag) continue; const v = Math.abs(ar[k]) / M; if (v > best) { best = v; lag = l; } }
  return { r: best / Math.sqrt(ea * eb + 1e-20), lagMs: lag / 16 };
}

function bandLevels(ps, sr) {
  const out = {}, df = sr / N;
  for (const [k, [a, b]] of Object.entries(BANDS)) { let s = 0; for (let i = Math.ceil(a / df); i <= Math.min(ps.length - 1, Math.floor(b / df)); i++) s += ps[i]; out[k] = db(s); }
  return out;
}
// Tonjolan dengung listrik: rata-rata tonjolan harmonik 1..4 terhadap tetangganya (dB)
function humProminence(ps, sr, base) {
  const df = sr / N; let tot = 0, n = 0;
  for (let h = 2; h <= 5; h++) {
    const k = Math.round(h * base / df); if (k < 6 || k + 6 >= ps.length) continue; n++;
    const pk = Math.max(ps[k - 1], ps[k], ps[k + 1]);
    const nb = (ps[k - 5] + ps[k - 4] + ps[k + 4] + ps[k + 5]) / 4;
    tot += db(pk) - db(nb);
  }
  return n ? tot / n : 0;
}
function avgSpectrum(frames) {
  if (!frames.length) return null;
  const acc = new Float64Array(frames[0].ps.length);
  for (const f of frames) for (let k = 0; k < acc.length; k++) acc[k] += f.ps[k];
  for (let k = 0; k < acc.length; k++) acc[k] /= frames.length;
  return acc;
}
// Korelasi envelope dengan pencarian lag (±maxLag frame 10 ms)
function envCorr(a, b, maxLag = 40) {
  let best = -1, bestLag = 0;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sa = 0, sb = 0, n = 0;
    for (let i = 0; i < a.length; i++) { const j = i + lag; if (j < 0 || j >= b.length) continue; sa += a[i]; sb += b[j]; n++; }
    if (n < 50) continue;
    const ma = sa / n, mb = sb / n; let num = 0, da = 0, dbb = 0;
    for (let i = 0; i < a.length; i++) { const j = i + lag; if (j < 0 || j >= b.length) continue; const x = a[i] - ma, y = b[j] - mb; num += x * y; da += x * x; dbb += y * y; }
    const r = num / Math.sqrt(da * dbb + 1e-20);
    if (r > best) { best = r; bestLag = lag; }
  }
  return { r: best, lagMs: bestLag * 10 };
}
module.exports = { analyzeWindow, bandLevels, humProminence, avgSpectrum, envCorr, waveCorr, pct, db, N, filt, biquad, biquadDb, THIRD, thirds, bandDb, gatedLoudness, pitchTrack };
