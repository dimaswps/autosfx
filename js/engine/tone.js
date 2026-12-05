// Mesin penyetelan adaptif: dari ukuran mentahan -> setelan EQ, kompresor, de-esser, level per mic.
// Tujuan: suara bicara "bulat" (badan penuh, tengah jelas, atas halus) dan volume stabil.
// Semua angka di sini dalam satuan asli (Hz, dB, ms); konversi ke nilai Premiere ada di advise.js.
const D = require('./dsp.js');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SR = 48000;

// Spektrum rata-rata bicara jangka panjang (Byrne dkk. 1994, rata-rata pria+wanita), dB per pita 1/3 oktaf,
// ditambah sedikit "badan" di 100–315 Hz supaya terdengar bulat.
const BYRNE = { 50: 32, 63: 38.6, 80: 43.5, 100: 54.4, 125: 57.7, 160: 56.8, 200: 60.2, 250: 60.3, 315: 59.0, 400: 62.1, 500: 62.1, 630: 60.5, 800: 56.8, 1000: 53.7, 1250: 53.0, 1600: 52.0, 2000: 48.7, 2500: 48.1, 3150: 46.8, 4000: 45.6, 5000: 44.5, 6300: 44.3, 8000: 43.7, 10000: 43.4, 12500: 41.3 };
// Penyesuaian supaya bulat TAPI jelas (versi 1 terlalu tebal di 200–400 Hz -> terdengar mendem):
// badan sedikit di 160–200, bawah-tengah (315–500) sedikit diturunkan, kejelasan 2–5 kHz dinaikkan.
const BODY = { 160: 0.5, 200: 0.5, 315: -1, 400: -1.5, 500: -1, 2000: 1, 2500: 2, 3150: 2.5, 4000: 2, 5000: 1.5, 6300: 1, 8000: 0.5, 12500: -1 };
const TARGET = D.THIRD.map(f => BYRNE[f] + (BODY[f] || 0));

// Susunan EQ tetap (Premiere Parametric Equalizer): low shelf, 5 band, high shelf.
// Batas tiap gain menjaga supaya hasil tidak aneh walau mentahannya ekstrem.
// rng = rentang titik tengah yang boleh dipilih (titik tengah mengikuti letak masalah terbesar)
const EQ_SLOTS = [
  { key: 'ls', type: 'ls', f: 120, q: 0.7071, min: -5, max: 3 },
  { key: 'b1', type: 'pk', f: 220, q: 1.2, min: -6, max: 2.5, rng: [160, 315] },
  { key: 'b2', type: 'pk', f: 450, q: 1.2, min: -6, max: 1.5, rng: [400, 1000] },
  { key: 'b3', type: 'pk', f: 1000, q: 1.0, min: -4, max: 2.5, rng: [800, 2000] },
  { key: 'b4', type: 'pk', f: 2800, q: 1.0, min: -4, max: 4, rng: [2000, 4000] },
  { key: 'b5', type: 'pk', f: 5000, q: 1.4, min: -5, max: 2, rng: [4000, 6300] },
  { key: 'hs', type: 'hs', f: 9000, q: 0.7071, min: -5, max: 4 },
];
const respAt = (slot, g, f, fc) => D.biquadDb(D.biquad(slot.type, fc || slot.f, SR, slot.q, g), f, SR);
function eqResponse(eq, f) { // eq = {hpf, gains:{key:g}}
  let s = 0;
  for (const sl of EQ_SLOTS) { const g = eq.gains[sl.key] || 0; if (g) s += respAt(sl, g, f, eq.freqs && eq.freqs[sl.key]); }
  if (eq.hpf) { const c = D.biquad('hp', eq.hpf, SR, 0.7071); s += 2 * D.biquadDb(c, f, SR); } // HPF ~24 dB/okt
  return s;
}

// Cocokkan EQ ke target. ltas = dB per pita THIRD (frame bicara). Mengembalikan {hpf, gains, dev}.
function matchEq(m) {
  const t = m.tone, ltas = t.ltas;
  // nada dasar menentukan HPF: buang di bawah suara terendah orangnya, aman 60–120 Hz
  const f0lo = m.f0 ? m.f0.lo : 90;
  const hpf = Math.round(clamp(0.7 * f0lo, 60, 120) / 5) * 5;
  // normalisasi: samakan rata-rata 500–2000 Hz
  const ref = (arr) => { let s = 0, n = 0; D.THIRD.forEach((f, i) => { if (f >= 500 && f <= 2000) { s += arr[i]; n++; } }); return s / n; };
  const off = ref(TARGET) - ref(ltas);
  const want = [], w = [];
  D.THIRD.forEach((f, i) => {
    let d = TARGET[i] - (ltas[i] + off);
    d = Math.sign(d) * Math.max(0, Math.abs(d) - 0.75); // abaikan selisih kecil
    // jangan dorong yang tidak ada: di bawah nada dasar atau hampir senyap
    const below = f < Math.max(hpf * 1.3, f0lo * 0.9);
    let wv = 0.7 * d;
    // pita yang dekat lantai noise: boleh dipotong, jangan didorong
    if (t.noise && ltas[i] - t.noise[i] < 15) wv = Math.min(wv, 0);
    want.push(wv);
    w.push(below || ltas[i] < -100 ? 0 : f < 100 ? 0.4 : f > 10000 ? 0.5 : 1);
  });
  // titik tengah tiap band: pita dengan selisih (berbobot, dihaluskan) terbesar di rentangnya
  const freqs = {};
  for (const sl of EQ_SLOTS) {
    if (!sl.rng) { freqs[sl.key] = sl.f; continue; }
    let best = sl.f, bv = -1;
    D.THIRD.forEach((f, i) => {
      if (f < sl.rng[0] || f > sl.rng[1]) return;
      const sm = (want[i] * w[i] * 2 + (want[i - 1] || 0) * (w[i - 1] || 0) + (want[i + 1] || 0) * (w[i + 1] || 0)) / 4;
      if (Math.abs(sm) > bv) { bv = Math.abs(sm); best = f; }
    });
    freqs[sl.key] = best;
  }
  // bass shelf hanya boleh menambah untuk suara rendah (di bawah nada dasar isinya cuma noise)
  const lsMax = f0lo < 110 ? 3 : 0;
  // boost atas dibatasi kalau noise tinggi (boost atas = noise ikut naik)
  const hiCap = m.snr < 22 ? 0.5 : m.snr < 28 ? 2 : 4;
  // turunan koordinat sederhana: cari gain tiap slot yang meminimalkan galat berbobot
  const gains = {}; EQ_SLOTS.forEach(s => { gains[s.key] = 0; });
  const cur = D.THIRD.map(() => 0);
  const err = () => D.THIRD.reduce((e, f, i) => e + w[i] * Math.pow(want[i] - cur[i], 2), 0);
  const recompute = () => D.THIRD.forEach((f, i) => { cur[i] = 0; for (const s of EQ_SLOTS) if (gains[s.key]) cur[i] += respAt(s, gains[s.key], f, freqs[s.key]); });
  for (let it = 0; it < 6; it++) {
    for (const s of EQ_SLOTS) {
      const max = (s.key === 'hs' || s.key === 'b5') ? Math.min(s.max, hiCap) : s.key === 'ls' ? lsMax : s.max;
      let best = gains[s.key], be = Infinity;
      for (let g = s.min; g <= max + 1e-9; g += 0.25) { gains[s.key] = g; recompute(); const e = err(); if (e < be) { be = e; best = g; } }
      gains[s.key] = best; recompute();
    }
  }
  // aturan imbang: tambahan badan (bawah-tengah) tidak boleh melebihi tambahan kejelasan + 1,5 dB
  const body = Math.max(0, gains.ls) + Math.max(0, gains.b1) + Math.max(0, gains.b2);
  const clar = Math.max(0, gains.b3) + Math.max(0, gains.b4) + Math.max(0, gains.b5) + Math.max(0, gains.hs) * 0.5;
  if (body > clar + 1.5) { const f = (clar + 1.5) / body; for (const k of ['ls', 'b1', 'b2']) if (gains[k] > 0) gains[k] *= f; }
  // buang gain yang terlalu kecil supaya EQ tetap bersih
  for (const k in gains) { gains[k] = Math.round(gains[k] * 4) / 4; if (Math.abs(gains[k]) < 0.5) gains[k] = 0; }
  const dev = D.THIRD.map((f, i) => +(TARGET[i] - (ltas[i] + off)).toFixed(1));
  return { hpf, gains, freqs, dev };
}

// Simulasi sederhana: ubah tiap frame bicara (per pita 1/3 okt) dengan EQ lalu kompresor statis
// -> perkiraan loudness & sebaran setelah diproses.
const XO = [150, 1000, 5000];
const bandOf = f => f < XO[0] ? 0 : f < XO[1] ? 1 : f < XO[2] ? 2 : 3;
const KW = D.THIRD.map(f => D.biquadDb(D.biquad('hs', 1681.97, SR, 0.7071, 4), f, SR) + D.biquadDb(D.biquad('hp', 38.13, SR, 0.5003), f, SR));
function simulate(frameThirds, eqDb, comp) {
  const before = [], after = [];
  for (const th of frameThirds) {
    const e = [0, 0, 0, 0], k = [0, 0, 0, 0], k0 = [0, 0, 0, 0];
    th.forEach((v, i) => { if (v < -110) return; const b = bandOf(D.THIRD[i]), p = Math.pow(10, (v + eqDb[i]) / 10); e[b] += p; k[b] += p * Math.pow(10, KW[i] / 10); k0[b] += Math.pow(10, (v + KW[i]) / 10); });
    let tot = 0, tot0 = 0;
    for (let b = 0; b < 4; b++) {
      let gr = 0;
      if (comp && e[b] > 0) { const lv = D.db(e[b]), c = comp[b]; if (lv > c.th) gr = (lv - c.th) * (1 - 1 / c.ratio); }
      tot += k[b] * Math.pow(10, -gr / 10); tot0 += k0[b];
    }
    before.push(D.db(tot0)); after.push(D.db(tot));
  }
  const mean = a => D.db(a.reduce((s, v) => s + Math.pow(10, v / 10), 0) / (a.length || 1));
  const spread = a => D.pct(a, 0.95) - D.pct(a, 0.1);
  return { delta: mean(after) - mean(before), spread0: spread(before), spread1: spread(after) };
}

// Kompresor multiband adaptif: makin naik-turun suaranya, makin kuat.
// Kekuatan diatur lewat "berapa dB bagian keras (p90) diturunkan", jadi tidak pernah kebablasan.
function planComp(m, eq) {
  const t = m.tone, lra = m.lra || 0;
  // LRA bicara yang enak ~4–6 LU; >14 berarti sangat naik-turun
  const k = clamp((lra - 4) / 8, 0, 1);
  const ratio = +(1.8 + 1.4 * k).toFixed(1);          // 1.8 .. 3.2
  const grTop = 2.5 + 5 * k;                            // dB turun pada bagian keras: 2.5 .. 7.5
  const eqBand = [0, 0, 0, 0], n = [0, 0, 0, 0];
  D.THIRD.forEach(f => { const b = bandOf(f); eqBand[b] += eqResponse(eq, f); n[b]++; });
  const T = ['low', 'lowmid', 'mid', 'high'];
  const share = [0.6, 1, 1, 0.5];                       // pita rendah & atas lebih ringan (atas sudah diurus de-esser)
  return t.bands.map((b, i) => {
    const e = eqBand[i] / (n[i] || 1), r = i === 1 || i === 2 ? ratio : Math.max(1.5, +(ratio - 0.5).toFixed(1));
    // pita yang hampir kosong (mis. bass suara tinggi) tidak dikompres
    const empty = b.p90 < t.bands[1].p90 - 18 && b.p90 < t.bands[2].p90 - 18;
    if (empty) return { band: T[i], th: 0, ratio: 1, attack: [30, 15, 8, 3][i], release: [250, 180, 120, 80][i], gr: 0, post90: b.p90 + e };
    const gr = grTop * share[i];
    const th = clamp(b.p90 + e - gr / (1 - 1 / r), -60, -3);
    if (th <= -52) return { band: T[i], th: 0, ratio: 1, attack: [30, 15, 8, 3][i], release: [250, 180, 120, 80][i], gr: 0, post90: b.p90 + e };
    return { band: T[i], th: Math.round(th * 2) / 2, ratio: r, attack: [30, 15, 8, 3][i], release: [250, 180, 120, 80][i], gr: +gr.toFixed(1), post90: b.p90 + e - gr };
  });
}

// De-esser: aktif kalau desis lebih tajam dari bicara biasa (setelah memperhitungkan EQ atas)
function planDeess(m, eq) {
  const s = m.tone.sib, lift = eqResponse(eq, s.freq) - eqResponse(eq, 1000);
  const sharp = s.ratioP95 + lift; // dB: pita desis vs pita vokal pada frame paling berdesis
  if (sharp < -4) return null;
  const amount = clamp((sharp + 4) / 10, 0, 1); // 0 ringan .. 1 kuat
  return { freq: clamp(s.freq, 4500, 9000), th: Math.round(clamp(s.p90 + lift - 2 - 6 * amount, -60, -10)), bw: 3000, amount, sharp };
}

// Rencana lengkap satu mic. frameThirds = pita 1/3 oktaf per frame bicara (untuk simulasi).
function planTrack(m, frameThirds) {
  if (!m || !m.tone) return null;
  const eq = matchEq(m);
  const comp = planComp(m, eq);
  const eqDb = D.THIRD.map(f => eqResponse(eq, f));
  const sim = frameThirds && frameThirds.length ? simulate(frameThirds, eqDb, comp) : { delta: 0, spread0: m.lra, spread1: m.lra };
  const deess = planDeess(m, eq);
  const hum = Math.max(m.hum50 || 0, m.hum60 || 0);
  return {
    eq, comp, deess, sim, lra: m.lra || 0,
    hum: hum > 6 ? { base: (m.hum50 || 0) >= (m.hum60 || 0) ? 50 : 60, prom: hum } : null,
    lufsIn: m.lufs, lufsOut: m.lufs + sim.delta, // perkiraan loudness setelah EQ+kompresor (sebelum gain)
    eqAmount: Math.max(...Object.values(eq.gains).map(Math.abs), 0),
  };
}

// Atur ulang rencana dengan geseran pengguna: amt 0..1.5 (kekuatan), color -3..+3 (hangat .. jernih).
// Kembali: { eq, comp, lufsOut, gain } — gain dihitung ulang supaya volume dialog tetap di target.
function adjust(plan, amt, color, target = MIC_TARGET) {
  const lim = k => EQ_SLOTS.find(s => s.key === k);
  const gains = {};
  for (const sl of EQ_SLOTS) gains[sl.key] = (plan.eq.gains[sl.key] || 0) * amt;
  // warna: jernih = kejelasan & atas naik, badan sedikit turun; hangat = kebalikannya
  gains.b1 -= color * 0.5; gains.b4 += color * 0.8; gains.hs += color * 0.7;
  for (const k in gains) { const sl = lim(k); gains[k] = Math.round(clamp(gains[k], sl.min - 1, sl.max + 1.5) * 4) / 4; if (Math.abs(gains[k]) < 0.25) gains[k] = 0; }
  const eq = { hpf: plan.eq.hpf, freqs: plan.eq.freqs, gains };
  const comp = plan.comp.map(c => Object.assign({}, c, { ratio: c.ratio > 1 ? Math.max(1, +(1 + (c.ratio - 1) * amt).toFixed(1)) : 1 }));
  const eqDb = D.THIRD.map(f => eqResponse(eq, f));
  const sim = plan.frames && plan.frames.length ? simulate(plan.frames, eqDb, comp) : plan.sim;
  const lufsOut = plan.lufsIn + sim.delta + (plan.volDb || 0);
  return { eq, comp, sim, lufsOut, gain: Math.round(clamp(target - lufsOut, -15, 24) * 2) / 2 };
}

// Samakan level antar mic ke target loudness dialog (sebelum master). Gain = PEQ (≤ +15) + sisa di output kompresor.
const MIC_TARGET = -18;
function levelMatch(plans, target = MIC_TARGET) {
  const ok = plans.filter(p => p && isFinite(p.lufsOut) && p.lufsOut > -70);
  for (const p of ok) p.gain = Math.round(clamp(target - p.lufsOut, -15, 24) * 2) / 2;
  return target;
}

// ---------- koreksi per bagian (klip) ----------
// parts = hasil scanClips. Dibanding median track; penyimpangan dihaluskan dengan klip tetangga
// (masalah nyata bertahan beberapa klip, variasi karena kata yang diucapkan tidak).
const median = a => { if (!a.length) return 0; const v = a.slice().sort((x, y) => x - y); return v[v.length >> 1]; };
function partsPlan(parts) {
  const act = (parts || []).filter(p => p.active);
  if (act.length < 6) return { fixes: [], counts: { dull: 0, sharp: 0, boomy: 0, level: 0 } };
  const ref = { dp: median(act.map(p => p.pres - p.mid)), db: median(act.map(p => p.body - p.mid)), da: median(act.map(p => p.air - p.mid)), dl: median(act.map(p => p.lufs)) };
  const raw = act.map(p => ({ p, dp: ref.dp - (p.pres - p.mid), db: (p.body - p.mid) - ref.db, da: ref.da - (p.air - p.mid), dl: ref.dl - p.lufs }));
  const near = (k, j) => raw.filter((r, m) => Math.abs(m - j) <= 1 && Math.abs(r.p.start - raw[j].p.start) <= 40).map(r => r[k]);
  const counts = { dull: 0, sharp: 0, boomy: 0, level: 0 }, fixes = [];
  const shrink = (d, th, k, cap) => Math.abs(d) <= th ? 0 : Math.sign(d) * Math.min(cap, k * (Math.abs(d) - th + 1));
  raw.forEach((r, j) => {
    // nilai tersaring: median diri & tetangga, tapi tidak melebihi nilai diri (supaya tidak "menular" ke klip yang normal)
    const sm = k => { const m = median(near(k, j)); return Math.sign(m) === Math.sign(r[k]) ? Math.sign(m) * Math.min(Math.abs(m), Math.abs(r[k])) : 0; };
    const dp = sm('dp'), db = sm('db'), da = sm('da'), dl = sm('dl');
    const fx = { pres: shrink(dp, 3.5, 0.7, dp > 0 ? 5 : 4), body: -shrink(Math.max(0, db), 4, 0.6, 4), air: 0, gain: shrink(dl, 4, 0.6, 5) };
    if (fx.pres > 0 && da > 4) fx.air = Math.min(3, 0.5 * (da - 2));
    for (const k in fx) { fx[k] = Math.round(fx[k] * 2) / 2; if (Math.abs(fx[k]) < 1.5) fx[k] = 0; } // koreksi kecil tidak terdengar -> lewati
    if (fx.pres > 0) counts.dull++; if (fx.pres < 0) counts.sharp++; if (fx.body < 0) counts.boomy++; if (fx.gain) counts.level++;
    if (fx.pres || fx.body || fx.air || fx.gain) fixes.push({ i: r.p.i, start: r.p.start, end: r.p.end, fx, dev: { dp: +r.dp.toFixed(1), db: +r.db.toFixed(1), dl: +r.dl.toFixed(1) } });
  });
  return { fixes, counts, ref };
}

// Kekuatan noise reduction dari SNR (dB). 0 = tidak perlu.
function denoiseFor(snr) { return snr >= 40 ? 0 : snr >= 32 ? 8 : snr >= 26 ? 15 : snr >= 20 ? 25 : 35; }

// Submix "lem": kompresor ringan pada gabungan mic. Kuatnya dari perkiraan sisa naik-turun (LRA) sesudah proses per mic.
function planGlue(plans) {
  const ok = plans.filter(p => p && p.sim && p.sim.spread0 > 0);
  if (!ok.length) return null;
  const lraAfter = ok.reduce((s, p) => s + p.lra * p.sim.spread1 / p.sim.spread0, 0) / ok.length;
  const k = clamp((lraAfter - 5) / 8, 0, 1);
  return { lraAfter, ratio: +(1.3 + 0.7 * k).toFixed(1), k };
}

// Kompresor lem per pita di gabungan mic: sentuh bagian keras sedikit saja (1–3,5 dB)
function glueComp(plans, glue) {
  if (!glue) return null;
  const ok = plans.filter(p => p && p.comp && p.gain !== undefined);
  if (!ok.length) return null;
  const gr = 1 + 2.5 * glue.k, r = glue.ratio;
  return [0, 1, 2, 3].map(i => {
    const lv = D.db(ok.reduce((s, p) => s + Math.pow(10, (p.comp[i].post90 + p.gain + (p.volDb || 0)) / 10), 0) / ok.length);
    const th = Math.round(clamp(lv - gr / (1 - 1 / r), -60, -3) * 2) / 2;
    if (th <= -45 && i === 0) return { th: 0, ratio: 1, attack: 30, release: 300 };
    return { th, ratio: r, attack: [30, 15, 10, 5][i], release: [300, 200, 150, 100][i] };
  });
}

// Master: perkiraan loudness dialog -> berapa dorongan limiter supaya dialog sekitar target LUFS.
function planMaster(plans, targetLufs = -16) {
  const ok = plans.filter(p => p && p.gain !== undefined);
  if (!ok.length) return null;
  const dlg = D.db(ok.reduce((s, p) => s + Math.pow(10, (p.lufsOut + p.gain) / 10), 0)); // mic dijumlah (bisa bicara bergantian -> perkiraan atas)
  const dlgOne = D.db(ok.reduce((s, p) => s + Math.pow(10, (p.lufsOut + p.gain) / 10), 0) / ok.length);
  const boost = Math.round(clamp(targetLufs - dlgOne, 0, 8) * 2) / 2;
  return { dialogLufs: dlgOne, sumLufs: dlg, boost, target: targetLufs };
}

module.exports = { partsPlan, adjust, MIC_TARGET, XO_HZ: XO, glueComp, TARGET, EQ_SLOTS, matchEq, planComp, planDeess, planTrack, levelMatch, denoiseFor, planGlue, planMaster, eqResponse, simulate };
