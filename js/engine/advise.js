// Aturan saran adaptif: hasil analisis -> saran (bisa dicentang) -> rencana efek.
const { norm } = require('./calib.js');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = v => Math.round(v * 10) / 10;
const REF_DENOISE = 6.83; // % — dari project referensi
const REF_CEILING = -5;   // dB — Hard Limiter master referensi

// Jenis default dari label analisis
function defaultTypes(analysis) {
  const hasClose = analysis.tracks.some(t => t.label === 'mic');
  return analysis.tracks.map(t => {
    if (t.label === 'mic') return 'mic';
    if (t.label === 'mic-far') return hasClose ? 'skip' : 'mic';
    if (t.label === 'music') return 'music';
    if (t.label === 'sfx') return 'sfx';
    return 'skip';
  });
}

// Saran per track Mic. Setiap saran: {id, title, detail, tech, on, ...}
// Teks untuk pengguna dibuat sederhana; angka teknis disimpan di `tech` (hanya untuk log).
const CLIP_OVERLAP = {
  deess: ['DeEsser'],
  comp: ['Dynamics Processing', 'Dynamics', 'Multiband Compressor', 'Single-band Compressor', 'Tube-modeled Compressor', 'Hard Limiter', 'Vocal Enhancer'],
  hum: ['DeHummer'],
};
function trackSuggestions(t, info) {
  const m = t.main, s = [];
  if (!m) return s;
  const tilt = m.tilt || {};
  const trackInfo = info.tracks[t.index];
  // efek klip yang sudah ada
  const clipFx = {}; let fxClips = 0;
  for (const c of trackInfo.clips) if (c.fxNames && c.fxNames.length) { fxClips++; c.fxNames.forEach(n => { clipFx[n] = (clipFx[n] || 0) + 1; }); }
  const clipFxNames = Object.keys(clipFx);
  const strip = { id: 'stripclip', title: 'Lepas efek klip lama', detail: fxClips + ' klip sudah punya efek sendiri (' + clipFxNames.slice(0, 3).join(', ') + (clipFxNames.length > 3 ? ', …' : '') + '). Bisa bertumpuk dengan setelan baru.', on: false, stripClip: true };
  const overlaps = id => !strip.on && (CLIP_OVERLAP[id] || []).some(n => clipFx[n]);
  // efek track yang sudah ada
  if (trackInfo.trackFx && trackInfo.trackFx.length) {
    const looksOurs = trackInfo.trackFx.every(n => /Parametric Equalizer|Multiband Compressor|DeEsser|DeHummer/.test(n));
    s.push({ id: 'replace', title: 'Ganti efek track lama', detail: 'Track ini sudah punya ' + trackInfo.trackFx.join(', ') + '. Nyalakan untuk menggantinya dengan setelan baru; matikan untuk membiarkannya.', on: looksOurs, replace: true });
  }
  // Dengung rendah
  const hp = tilt.rumble > -15 ? 120 : tilt.rumble > -25 ? 100 : 80;
  s.push({ id: 'hpf', title: 'Bersihkan dengung rendah', detail: tilt.rumble > -25 ? 'Ada getaran / suara AC yang cukup terasa.' : 'Pembersihan standar untuk suara bicara.', tech: 'HPF ' + hp + ' Hz; rumble ' + r1(tilt.rumble) + ' dB', on: true,
    peq: { 'High-Pass Filter Enable': 1, 'High-Pass Cutoff Frequency': norm('Parametric Equalizer', 'High-Pass Cutoff Frequency', hp) } });
  if (tilt.mud > -5) {
    const g = -clamp((tilt.mud + 7) * 0.6, 1.5, 4);
    s.push({ id: 'mud', title: 'Kurangi suara "kotak"', detail: 'Suaranya seperti di ruangan sempit.', tech: 'band2 300 Hz ' + r1(g) + ' dB; mud ' + r1(tilt.mud) + ' dB', on: true,
      peq: { 'EQ Band 2 Enable': 1, 'EQ Band 2 Center Frequency': norm('Parametric Equalizer', 'EQ Band 2 Center Frequency', 300), 'EQ Band 2 Gain': norm('Parametric Equalizer', 'EQ Band 2 Gain', g), 'EQ Band 2 Q': norm('Parametric Equalizer', 'EQ Band 2 Q', 1.4) } });
  }
  if (tilt.thin < -9) {
    s.push({ id: 'warm', title: 'Bikin lebih hangat', detail: 'Suaranya agak tipis.', tech: 'low shelf 150 Hz +1.5 dB; thin ' + r1(tilt.thin) + ' dB', on: true,
      peq: { 'Low Shelf Enable': 1, 'Low Shelf Frequency': norm('Parametric Equalizer', 'Low Shelf Frequency', 150), 'Low Shelf Gain': norm('Parametric Equalizer', 'Low Shelf Gain', 1.5) } });
  }
  if (tilt.presence < -13) {
    const g = clamp((-13 - tilt.presence) * 0.5 + 1, 1, 3);
    s.push({ id: 'presence', title: 'Perjelas kata-kata', detail: 'Suaranya agak tumpul.', tech: 'band4 3.5 kHz +' + r1(g) + ' dB; presence ' + r1(tilt.presence) + ' dB', on: true,
      peq: { 'EQ Band 4 Enable': 1, 'EQ Band 4 Center Frequency': norm('Parametric Equalizer', 'EQ Band 4 Center Frequency', 3500), 'EQ Band 4 Gain': norm('Parametric Equalizer', 'EQ Band 4 Gain', g), 'EQ Band 4 Q': norm('Parametric Equalizer', 'EQ Band 4 Q', 1.0) } });
  }
  if (m.dynRange >= 10) {
    const ratio = m.dynRange >= 15 ? 2.5 : 2, th = clamp(m.speechDb - 6, -50, -6);
    const mbc = {}; for (let b = 1; b <= 4; b++) { mbc['Threshold ' + b] = norm('Multiband Compressor', 'Threshold ' + b, th); mbc['Ratio ' + b] = norm('Multiband Compressor', 'Ratio ' + b, ratio); }
    const ov = overlaps('comp');
    s.push({ id: 'comp', title: 'Ratakan volume bicara', detail: ov ? 'Pelan-kerasnya cukup jauh, tapi klip sudah punya kompresor sendiri — nyalakan kalau efek klip dilepas.' : 'Pelan-kerasnya cukup jauh.', tech: 'MBC ' + ratio + ':1 @ ' + r1(th) + ' dBFS; dyn ' + r1(m.dynRange) + ' dB', on: !ov, mbc, thDb: th, ratio, overlap: 'comp' });
  }
  if (tilt.sib > -16) {
    const th = tilt.sib > -12 ? -36 : -30, ov = overlaps('deess');
    s.push({ id: 'deess', title: 'Jinakkan bunyi "s" yang tajam', detail: ov ? 'Klip sudah punya DeEsser sendiri.' : 'Bunyi s/sy cukup menusuk.', tech: 'DeEsser ' + th + ' dB @ 6.5 kHz; sib ' + r1(tilt.sib) + ' dB', on: !ov, overlap: 'deess',
      fx: { name: 'DeEsser', params: { 'Threshold': norm('DeEsser', 'Threshold', th), 'Center Frequency': norm('DeEsser', 'Center Frequency', 6500) } } });
  }
  const hum = Math.max(m.hum50 || 0, m.hum60 || 0);
  if (hum > 6) {
    const base = (m.hum50 || 0) >= (m.hum60 || 0) ? 50 : 60, ov = overlaps('hum');
    s.push({ id: 'hum', title: 'Hapus dengung listrik', detail: ov ? 'Klip sudah punya DeHummer sendiri.' : 'Ada bunyi "nging" dari listrik.', tech: 'DeHummer ' + base + ' Hz; ' + r1(hum) + ' dB', on: !ov, overlap: 'hum',
      fx: { name: 'DeHummer', params: { 'Harmonic Base Frequency': norm('DeHummer', 'Harmonic Base Frequency', base), 'Num Harmonics': norm('DeHummer', 'Num Harmonics', 4) } } });
  }
  const diff = -24 - m.speechDb;
  if (Math.abs(diff) > 3) {
    const g = clamp(diff, -10, 12);
    s.push({ id: 'level', title: 'Samakan volume', detail: 'Mic ini ' + (g > 0 ? 'lebih pelan' : 'lebih keras') + ' dari yang lain. Nyalakan kalau volume klip belum diatur.', tech: 'gain ' + r1(g) + ' dB; speech ' + r1(m.speechDb) + ' dBFS', on: false, gainDb: g,
      peq: { 'Gain': norm('Parametric Equalizer', 'Gain', g) } });
  }
  if (fxClips) s.push(strip);
  // Peringatan
  if (m.clips > 0) s.push({ id: 'clip', kind: 'warn', title: 'Ada suara pecah', detail: 'Bagian yang pecah tidak bisa diperbaiki efek. Kalau ada, pakai rekaman cadangan.', tech: m.clips + ' sampel clipping' });
  if (t.foreign && t.foreign.length) s.push({ id: 'foreign', kind: 'warn', title: 'Ada ' + t.foreign.length + ' klip non-mic di sini', detail: 'Klip seperti ' + t.foreign.slice(0, 2).join(', ') + ' ikut kena efek dialog. Sebaiknya pindah ke track SFX.' });
  if (m.snr < 20) s.push({ id: 'noisy', kind: 'warn', title: 'Noise cukup tinggi', detail: 'Pembersih noise di submix otomatis dinaikkan.', tech: 'SNR ' + Math.round(m.snr) + ' dB' });
  return s;
}

function statusOf(t, sugg) {
  const m = t.main; if (!m) return 'none';
  const warns = sugg.filter(x => x.kind === 'warn' && x.id !== 'foreign').length;
  if (m.snr < 20 || m.clips > 0 || warns > 1) return 'help';
  const fixes = sugg.filter(x => !x.kind && x.on && !/^(hpf|replace|stripclip)$/.test(x.id)).length;
  return (m.snr < 28 || fixes >= 2) ? 'ok' : 'good';
}

function advise(analysis, info, types) {
  types = types || defaultTypes(analysis);
  const perTrack = analysis.tracks.map((t, i) => {
    const sugg = types[i] === 'mic' ? trackSuggestions(t, info) : [];
    return { index: t.index, sugg, status: types[i] === 'mic' ? statusOf(t, sugg) : 'none' };
  });
  const global = [];
  const mics = analysis.tracks.filter((t, i) => types[i] === 'mic' && t.main);
  if (mics.length) {
    const snr = Math.min(...mics.map(t => t.main.snr));
    const amt = snr >= 32 ? REF_DENOISE : snr >= 26 ? 15 : snr >= 20 ? 25 : 35;
    const lvl = amt === REF_DENOISE ? null : amt <= 15 ? 'sedikit lebih kuat' : amt <= 25 ? 'lebih kuat' : 'jauh lebih kuat';
    if (lvl) global.push({ id: 'denoise', title: 'Bersihkan noise ' + lvl, detail: 'Disesuaikan dengan mic yang paling berisik.', tech: 'DeNoise ' + amt + '% (ref ' + REF_DENOISE + '%); SNR min ' + r1(snr) + ' dB', on: true, denoise: amt });
  }
  global.push({ id: 'ceiling', title: 'Master lebih keras', detail: 'Cocok untuk YouTube / medsos. Matikan untuk tetap pakai setelan referensi.', tech: 'ceiling −1 dB (ref ' + REF_CEILING + ' dB)', on: false, ceiling: -1 });
  // peringatan global
  const warns = [];
  for (const d of analysis.duplicates || []) warns.push({ title: 'A' + (d.a + 1) + ' dan A' + (d.b + 1) + ' berisi suara yang sama', detail: 'Kalau dua-duanya nyala, suara jadi dobel. Pakai salah satu saja.' });
  const hasClose = analysis.tracks.some(t => t.label === 'mic');
  const far = analysis.tracks.filter((t, i) => t.label === 'mic-far' && hasClose && types[i] !== 'mic');
  if (far.length) {
    const names = far.map(t => 'A' + (t.index + 1)), unmuted = far.filter(t => !info.tracks[t.index].muted);
    warns.push({ title: names.join(', ') + ' berisi dialog dari mic kamera', detail: 'Disarankan Lewati' + (unmuted.length ? ' dan di-mute supaya suara tidak bergema.' : ' (sudah di-mute).') });
  }
  analysis.tracks.forEach((t, i) => {
    if (t.channelSpread && t.channelSpread.snrGap > 12 && types[i] === 'mic') warns.push({ track: t.index, title: 'A' + (t.index + 1) + ': satu channel jauh lebih bersih', detail: 'Pertimbangkan hanya memakai channel ' + t.channelSpread.best + '.' });
    if (t.errors && t.errors.length && !t.main && t.label !== "empty") warns.push({ track: t.index, title: 'A' + (t.index + 1) + ': audionya tidak bisa dibaca', detail: 'Jenis track ditebak dari nama file saja.' });
  });
  return { types, perTrack, global, warns };
}

// Rencana akhir dari saran yang dicentang
function buildPlan(adv, types) {
  const trackFx = [];
  adv.perTrack.forEach((pt, i) => {
    if (types[i] !== 'mic') return;
    const rep = pt.sugg.find(s => s.id === 'replace'), strip = pt.sugg.find(s => s.id === 'stripclip' && s.on);
    const keepOld = rep && !rep.on;
    const step = { index: pt.index, replace: !!(rep && rep.on), stripClip: !!strip, effects: [] };
    if (!keepOld) {
      const peq = {}, mbc = {}, extra = [];
      for (const s of pt.sugg) if (s.on) { Object.assign(peq, s.peq || {}); Object.assign(mbc, s.mbc || {}); if (s.fx) extra.push(s.fx); }
      // threshold kompresor mengikuti gain penyamaan level (EQ ada sebelum kompresor)
      const lv = pt.sugg.find(s => s.id === 'level' && s.on), cp = pt.sugg.find(s => s.id === 'comp' && s.on);
      if (lv && cp) for (let b = 1; b <= 4; b++) mbc['Threshold ' + b] = norm('Multiband Compressor', 'Threshold ' + b, clamp(cp.thDb + lv.gainDb, -60, 0));
      step.effects = [{ name: 'Parametric Equalizer', slot: 0, params: peq }, { name: 'Multiband Compressor', slot: 1, params: mbc }];
      extra.forEach((f, k) => step.effects.push({ name: f.name, slot: 2 + k, params: f.params }));
    }
    if (step.effects.length || step.stripClip) trackFx.push(step);
  });
  const g = id => adv.global.find(x => x.id === id && x.on);
  const dn = g('denoise'), ce = g('ceiling');
  const tech = [];
  adv.perTrack.forEach(pt => pt.sugg.forEach(s => { if (s.on && s.tech) tech.push('A' + (pt.index + 1) + ' ' + s.id + ': ' + s.tech); }));
  adv.global.forEach(s => { if (s.on && s.tech) tech.push(s.id + ': ' + s.tech); });
  return {
    trackFx,
    micIndices: types.map((t, i) => t === 'mic' ? i : -1).filter(i => i >= 0),
    submixParams: dn ? { denoise: { Amount: norm('DeNoise', 'Amount', dn.denoise) } } : {},
    limiterParams: ce ? { 'Maximum Amplitude': norm('Hard Limiter', 'Maximum Amplitude', ce.ceiling) } : null,
    tech,
  };
}
module.exports = { advise, buildPlan, defaultTypes };
