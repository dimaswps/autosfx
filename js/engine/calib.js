// Kalibrasi nilai ternormalisasi (0–1) Premiere 26.5 <-> satuan asli.
// Diukur 2026-12-04 lewat Effect Controls (semua linear).
const lin = (min, max) => ({
  toNorm: v => Math.min(1, Math.max(0, (v - min) / (max - min))),
  toUnit: n => min + n * (max - min),
});
const step = (min, max, steps) => ({ // diskrit, mis. jumlah harmonik 1..8
  toNorm: v => Math.min(1, Math.max(0, (Math.round(v) - min) / (max - min))),
  toUnit: n => Math.round(min + n * (max - min)), steps,
});

const C = {
  'Parametric Equalizer': {
    freq: lin(20, 24000),          // semua frekuensi PEQ (shelf, band, HP/LP)
    gain: lin(-48, 48),            // gain band/shelf, dB
    q: lin(0, 10000),
    'Gain': lin(-96, 48),          // gain output (0,6667 = 0 dB; 0,911 = +35,2 dB — dicek di Track Fx Editor 2026-12-05)
  },
  'Hard Limiter': {
    'Maximum Amplitude': lin(-100, 0),
    'Input Boost': lin(-100, 50),
    'Look-Ahead Time': lin(5, 20),
    'Release Time': lin(40, 200),
  },
  'DeEsser': {
    'Threshold': lin(-80, 0),
    'Center Frequency': lin(500, 12000),
    'Bandwidth': lin(100, 7500),
  },
  'DeHummer': {
    'Harmonic Base Frequency': lin(20, 20000),
    'Harmonic Base Q': lin(30, 3000),
    'Harmonic Base Gain': lin(-80, 5),
    'Harmonic Slope': lin(0, 100),
    'Num Harmonics': step(1, 8, 8),
  },
  'Multiband Compressor': {
    'Output Gain': lin(-18, 18),
    threshold: lin(-60, 0),
    ratio: lin(1, 30),
    attack: lin(0, 500),
    release: lin(0, 5000),
    cutoff: lin(20, 20000),
    'LMAX: Threshold': lin(-20, 0),
    'CrossOver Q': lin(0, 1),
  },
  'DeNoise': { 'Amount': lin(0, 100) },
};

function mapOf(fx, param) {
  const t = C[fx];
  let m = t[param];
  if (!m && fx === 'Parametric Equalizer') m = /Freq/i.test(param) ? t.freq : /Gain/.test(param) ? t.gain : /\bQ\b/.test(param) ? t.q : null;
  if (!m && fx === 'Multiband Compressor') m = /^Threshold/.test(param) ? t.threshold : /^Ratio/.test(param) ? t.ratio : /^Attack/.test(param) ? t.attack : /^Release/.test(param) ? t.release : /^Cutoff/.test(param) ? t.cutoff : null;
  if (!m) throw new Error('belum dikalibrasi: ' + fx + ' / ' + param);
  return m;
}
// norm(efek, namaParam, nilaiSatuan) -> nilai 0–1 untuk setParamValue / XML
const norm = (fx, param, v) => mapOf(fx, param).toNorm(v);
// unit(efek, namaParam, nilaiNorm) -> satuan asli (untuk blok biner Multiband Compressor)
const unit = (fx, param, n) => mapOf(fx, param).toUnit(n);
module.exports = { norm, unit, C };
