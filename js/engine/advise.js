// Saran adaptif: hasil analisis -> saran (bisa dicentang) -> rencana efek.
// Angka teknis dihitung di tone.js; teks untuk pengguna sengaja sederhana, detail teknis masuk `tech` (log).
const { norm } = require('./calib.js');
const TONE = require('./tone.js');
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r1 = v => Math.round(v * 10) / 10;
const P = 'Parametric Equalizer', M = 'Multiband Compressor';
const LOUD_STD = -16, LOUD_MAX = -14; // LUFS dialog: standar / lebih keras (medsos)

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

// Volume klip rata-rata (dB, ditimbang durasi) — dipakai supaya penyamaan level memperhitungkan volume yang sudah diatur editor
function trackVolDb(tr) {
  let e = 0, d = 0;
  for (const c of tr.clips) { const dur = c.end - c.start; if (dur <= 0) continue; e += dur * Math.pow(10, (c.volDb == null ? 0 : clamp(c.volDb, -60, 15)) / 10); d += dur; }
  return d ? 10 * Math.log10(e / d) : 0;
}

const CLIP_OVERLAP = {
  deess: ['DeEsser'],
  comp: ['Dynamics Processing', 'Dynamics', 'Multiband Compressor', 'Single-band Compressor', 'Tube-modeled Compressor', 'Hard Limiter', 'Vocal Enhancer'],
  hum: ['DeHummer'],
  tone: ['Vocal Enhancer', 'Graphic Equalizer (10 Bands)', 'Graphic Equalizer (20 Bands)', 'Graphic Equalizer (30 Bands)', 'Parametric Equalizer', 'Simple Parametric EQ', 'FFT Filter'],
};
const word = (v, a, b, w) => v <= a ? w[0] : v <= b ? w[1] : w[2];

// Kalimat sederhana dari bentuk EQ
function describeEq(g) {
  const out = [];
  if (g.ls + g.b1 >= 1.5) out.push('badan suara ditambah');
  else if (g.ls + g.b1 <= -2) out.push('bass berlebih dikurangi');
  if (g.b2 <= -1.5) out.push('suara "kotak" dikurangi');
  if (g.b3 + g.b4 >= 1.5) out.push('kata-kata diperjelas');
  else if (g.b4 <= -1.5) out.push('bagian yang menusuk dihaluskan');
  if (g.hs >= 1.5) out.push('sedikit lebih terang');
  else if (g.hs <= -1.5 || g.b5 <= -1.5) out.push('ujung atas dihaluskan');
  return out;
}

function trackSuggestions(t, info, plan) {
  const m = t.main, s = [];
  if (!m || !plan) return s;
  const trackInfo = info.tracks[t.index];
  const clipFx = {}; let fxClips = 0;
  for (const c of trackInfo.clips) if (c.fxNames && c.fxNames.length) { fxClips++; c.fxNames.forEach(n => { clipFx[n] = (clipFx[n] || 0) + 1; }); }
  const strip = fxClips ? { id: 'stripclip', title: 'Lepas efek klip lama', detail: fxClips + ' klip punya efek sendiri yang bisa bertabrakan dengan setelan baru. Dilepas supaya hasilnya sesuai analisis (backup tetap dibuat).', tech: Object.keys(clipFx).join(', '), on: true, stripClip: true } : null;
  const overlaps = id => !(strip && strip.on) && (CLIP_OVERLAP[id] || []).some(n => clipFx[n]);
  if (trackInfo.trackFx && trackInfo.trackFx.length) {
    const looksOurs = trackInfo.trackFx.every(n => /Parametric Equalizer|Multiband Compressor|DeEsser|DeHummer|DeNoise/.test(n));
    s.push({ id: 'replace', title: 'Ganti efek track lama', detail: 'Track ini sudah punya setelan sendiri. Nyalakan untuk menggantinya dengan setelan hasil analisis.', tech: trackInfo.trackFx.join(', '), on: looksOurs, replace: true });
  }
  s.push({ id: 'amount', kind: 'slider', title: 'Kekuatan', min: 0, max: 150, step: 10, value: 100, unit: '%', detail: 'Seberapa kuat suara dibentuk & diratakan. Kecilkan kalau terdengar berlebihan.' });
  s.push({ id: 'color', kind: 'slider', title: 'Warna suara', min: -3, max: 3, step: 1, value: 0, left: 'Hangat', right: 'Jernih', detail: 'Geser ke Jernih kalau terdengar mendem, ke Hangat kalau terlalu tajam.' });
  const g = plan.eq.gains, said = describeEq(g);
  const amt = word(plan.eqAmount, 1.5, 3.5, ['sedikit', 'sedang', 'banyak']);
  s.push({ id: 'tone', title: 'Bentuk suara jadi bulat (' + amt + ')', detail: said.length ? said.join(', ').replace(/^./, c => c.toUpperCase()) + '.' : 'Warna suaranya sudah pas; cukup dirapikan sedikit.',
    tech: 'HPF ' + plan.eq.hpf + ' Hz; EQ ' + JSON.stringify(g) + ' @ ' + JSON.stringify(plan.eq.freqs) + '; f0 ' + (m.f0 ? Math.round(m.f0.med) + '/' + Math.round(m.f0.lo) : '?') + ' Hz', on: !overlaps('tone'), overlap: 'tone' });
  const k = plan.comp[1] ? (plan.comp[1].ratio - 1.8) / 1.4 : 0;
  s.push({ id: 'comp', title: 'Ratakan volume bicara (' + word(k, 0.25, 0.65, ['ringan', 'sedang', 'kuat']) + ')', detail: overlaps('comp') ? 'Klipnya sudah punya pengatur volume sendiri. Nyalakan kalau efek klip dilepas.' : (m.lra > 10 ? 'Pelan-kerasnya cukup jauh.' : 'Pelan-kerasnya sudah lumayan rata; cukup dihaluskan.'),
    tech: 'MBC ' + plan.comp.map(c => c.band + ' ' + c.th + 'dB ' + c.ratio + ':1').join(' | ') + '; LRA ' + r1(m.lra) + ' LU; sim ' + r1(plan.sim.spread0) + '→' + r1(plan.sim.spread1), on: !overlaps('comp'), overlap: 'comp' });
  if (plan.deess) s.push({ id: 'deess', title: 'Jinakkan bunyi "s" yang tajam (' + word(plan.deess.amount, 0.3, 0.7, ['ringan', 'sedang', 'kuat']) + ')', detail: overlaps('deess') ? 'Klipnya sudah punya penjinak bunyi "s" sendiri.' : 'Bunyi s/sy cukup menusuk.',
    tech: 'DeEsser ' + plan.deess.th + ' dB @ ' + plan.deess.freq + ' Hz; tajam ' + r1(plan.deess.sharp) + ' dB', on: !overlaps('deess'), overlap: 'deess' });
  if (plan.hum) s.push({ id: 'hum', title: 'Hapus dengung listrik', detail: overlaps('hum') ? 'Klipnya sudah punya penghapus dengung sendiri.' : 'Ada bunyi "nging" dari listrik.', tech: 'DeHummer ' + plan.hum.base + ' Hz; ' + r1(plan.hum.prom) + ' dB', on: !overlaps('hum'), overlap: 'hum' });
  if (plan.gain !== undefined && Math.abs(plan.gain) >= 1) s.push({ id: 'level', title: 'Atur volume dialog', detail: 'Disamakan dengan mic lain dan dibuat cukup keras di atas musik' + (plan.gain > 6 ? ' (sebelumnya volumenya diangkat efek klip lama).' : '.'),
    tech: 'gain ' + r1(plan.gain) + ' dB; LUFS ' + r1(m.lufs) + ' → sesudah EQ/komp ' + r1(plan.lufsOut) + ' → target ' + TONE.MIC_TARGET, on: true });
  if (plan.denoise) s.push({ id: 'trdenoise', title: 'Bersihkan noise khusus mic ini (' + word(plan.denoise, 10, 25, ['ringan', 'sedang', 'kuat']) + ')', detail: 'Mic ini jauh lebih berisik dari yang lain, jadi dibersihkan sendiri supaya mic lain tetap utuh.', tech: 'track DeNoise ' + plan.denoise + '%; SNR ' + Math.round(m.snr) + ' dB', on: true });
  const pp = plan.parts;
  if (pp && pp.fixes.length) {
    const c = pp.counts, bits = [];
    if (c.dull) bits.push(c.dull + ' mendem'); if (c.sharp) bits.push(c.sharp + ' terlalu tajam'); if (c.boomy) bits.push(c.boomy + ' terlalu ngebas'); if (c.level) bits.push(c.level + ' volumenya beda');
    s.push({ id: 'parts', title: 'Rapikan bagian yang beda sendiri (' + pp.fixes.length + ' klip)', detail: 'Klip yang suaranya beda dari biasanya dikoreksi satu-satu: ' + bits.join(', ') + '. Bisa juga diatur manual di kartu "Bagian terpilih".',
      tech: 'parts ' + pp.fixes.length + '/' + pp.active + ' ref ' + JSON.stringify(pp.ref), on: true });
  }
  if (strip) s.push(strip);
  if (m.clips > 0) s.push({ id: 'clip', kind: 'warn', title: 'Ada suara pecah', detail: 'Bagian yang pecah tidak bisa diperbaiki efek. Kalau ada, pakai rekaman cadangan.', tech: m.clips + ' sampel clipping' });
  if (t.foreign && t.foreign.length) s.push({ id: 'foreign', kind: 'warn', title: 'Ada ' + t.foreign.length + ' klip non-mic di sini', detail: 'Klip seperti ' + t.foreign.slice(0, 2).join(', ') + ' ikut kena efek dialog. Sebaiknya pindah ke track SFX.' });
  if (m.snr < 20) s.push({ id: 'noisy', kind: 'warn', title: 'Noise cukup tinggi', detail: 'Dibersihkan lebih kuat; suaranya bisa sedikit berubah.', tech: 'SNR ' + Math.round(m.snr) + ' dB' });
  return s;
}

function statusOf(t, sugg, plan) {
  const m = t.main; if (!m) return 'none';
  const warns = sugg.filter(x => x.kind === 'warn' && x.id !== 'foreign').length;
  if (m.snr < 20 || m.clips > 0 || warns > 1) return 'help';
  return (m.snr < 28 || (plan && plan.eqAmount > 3.5) || m.lra > 12) ? 'ok' : 'good';
}

function advise(analysis, info, types) {
  types = types || defaultTypes(analysis);
  // 1) rencana per mic
  const plans = analysis.tracks.map((t, i) => {
    if (types[i] !== 'mic' || !t.main || !t.main.tone) return null;
    const p = TONE.planTrack(t.main, t.main.tone.frameThirds);
    // volume klip sudah dihitung per jendela di analisis (t.main.volApplied); kalau belum, pakai rata-rata track
    p.volDb = t.main.volApplied ? 0 : trackVolDb(info.tracks[t.index]);
    p.frames = t.main.tone.frameThirds;
    p.lufsOut += p.volDb;
    p.parts = TONE.partsPlan(t.parts);
    p.parts.active = (t.parts || []).filter(x => x.active).length;
    return p;
  });
  const dialogTarget = TONE.levelMatch(plans);
  const perTrack = analysis.tracks.map((t, i) => {
    const sugg = types[i] === 'mic' ? trackSuggestions(t, info, plans[i]) : [];
    return { index: t.index, sugg, status: types[i] === 'mic' ? statusOf(t, sugg, plans[i]) : 'none', plan: plans[i] };
  });
  // 2) gabungan & master
  const global = [];
  const mics = analysis.tracks.filter((t, i) => types[i] === 'mic' && t.main);
  let denoise = 0;
  if (mics.length) {
    // noise reduction di gabungan mic: mengikuti mic yang paling berisik, tapi tidak lebih dari yang dibutuhkan mayoritas + 1 tingkat
    // gabungan: mengikuti mayoritas mic (median). Mic yang jauh lebih berisik dapat pembersih sendiri di track-nya.
    const snrs = mics.map(t => t.main.snr).sort((a, b) => a - b);
    denoise = TONE.denoiseFor(snrs[Math.floor((snrs.length - 1) / 2)]);
    const loud = [];
    analysis.tracks.forEach((t, i) => { const p = plans[i]; if (!p || !t.main) return; const d = TONE.denoiseFor(t.main.snr); p.denoise = d > denoise + 5 ? d : 0; if (p.denoise) loud.push('A' + (t.index + 1)); });
    perTrack.forEach((pt, i) => { if (plans[i] && plans[i].denoise) pt.sugg = trackSuggestions(analysis.tracks[i], info, plans[i]); });
    const tail = loud.length ? ' ' + loud.join(', ') + ' dibersihkan sendiri karena lebih berisik.' : '';
    global.push(denoise
      ? { id: 'denoise', title: 'Bersihkan noise (' + word(denoise, 10, 25, ['ringan', 'sedang', 'kuat']) + ')', detail: 'Disesuaikan dengan kebanyakan mic.' + tail, tech: 'DeNoise ' + denoise + '%; SNR ' + snrs.map(Math.round).join('/') + ' dB', on: true, denoise }
      : { id: 'denoise', kind: 'info', title: 'Noise sudah rendah', detail: 'Pembersih noise di gabungan tidak diperlukan, jadi dimatikan supaya suara tetap utuh.' + tail, tech: 'DeNoise 0%; SNR ' + snrs.map(Math.round).join('/') + ' dB', on: true, denoise: 0 });
    const glue = TONE.planGlue(plans);
    if (glue) global.push({ id: 'glue', title: 'Satukan suara semua mic', detail: 'Kompresi halus di gabungan mic supaya semua orang terdengar satu ruangan.', tech: 'glue ' + glue.ratio + ':1; LRA sesudah ≈ ' + r1(glue.lraAfter), on: true, glue });
    const mst = TONE.planMaster(plans, LOUD_STD);
    if (mst) {
      global.push({ id: 'loud', title: 'Naikkan volume akhir ke standar', detail: 'Dialog dibuat setara video YouTube pada umumnya.', tech: 'dialog ' + r1(mst.dialogLufs) + ' LUFS → ' + LOUD_STD + '; boost ' + mst.boost + ' dB', on: mst.boost >= 1, master: mst });
      global.push({ id: 'louder', title: 'Lebih keras lagi (medsos)', detail: 'Untuk Reels/TikTok. Biarkan mati kalau ragu.', tech: 'target ' + LOUD_MAX + ' LUFS', on: false });
    }
  }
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
    if (t.errors && t.errors.length && !t.main && t.label !== 'empty') warns.push({ track: t.index, title: 'A' + (t.index + 1) + ': audionya tidak bisa dibaca', detail: 'Jenis track ditebak dari nama file saja.' });
  });
  return { types, perTrack, global, warns, dialogTarget };
}

// ---------- rencana akhir dari saran yang dicentang ----------
const SLOT_PEQ = { ls: 'Low Shelf', hs: 'High Shelf', b1: 'EQ Band 1', b2: 'EQ Band 2', b3: 'EQ Band 3', b4: 'EQ Band 4', b5: 'EQ Band 5' };
function peqParams(plan, toneOn, gainDb) {
  const p = { 'High-Pass Filter Enable': 1, 'High-Pass Cutoff Frequency': norm(P, 'High-Pass Cutoff Frequency', plan.eq.hpf), 'Gain': norm(P, 'Gain', clamp(gainDb, -30, 15)) };
  for (const sl of TONE.EQ_SLOTS) {
    const base = SLOT_PEQ[sl.key], g = toneOn ? plan.eq.gains[sl.key] || 0 : 0;
    if (sl.type === 'pk') Object.assign(p, { [base + ' Enable']: g ? 1 : 0, [base + ' Center Frequency']: norm(P, base + ' Center Frequency', (plan.eq.freqs && plan.eq.freqs[sl.key]) || sl.f), [base + ' Gain']: norm(P, base + ' Gain', g), [base + ' Q']: norm(P, base + ' Q', sl.q) });
    else Object.assign(p, { [base + ' Enable']: g ? 1 : 0, [base + ' Frequency']: norm(P, base + ' Frequency', sl.f), [base + ' Gain']: norm(P, base + ' Gain', g) });
  }
  return p;
}
function mbcParams(comp, extraGr = 0) {
  const p = { 'Output Gain': norm(M, 'Output Gain', 0) };
  TONE.XO_HZ.forEach((f, i) => { p['Cutoff ' + (i + 1)] = norm(M, 'Cutoff ' + (i + 1), f); });
  comp.forEach((c, i) => {
    const n = i + 1;
    p['Threshold ' + n] = norm(M, 'Threshold ' + n, clamp(c.th + extraGr, -60, 0));
    p['Ratio ' + n] = norm(M, 'Ratio ' + n, c.ratio);
    p['Attack ' + n] = norm(M, 'Attack ' + n, c.attack);
    p['Release ' + n] = norm(M, 'Release ' + n, c.release);
  });
  return p;
}

// EQ koreksi per klip. LowGraphRange = 0 menandai EQ milik AudioFX (parameter tampilan saja).
const PART_EQ = { body: 250, pres: 3000, air: 8000 };
function clipEqParams(fx) {
  const g = (k) => clamp(fx[k] || 0, -12, 12);
  return {
    'LowGraphRange': 0, 'Bypass': 0, 'High-Pass Filter Enable': 0, 'Low-Pass Filter Enable': 0, 'Low Shelf Enable': 0, 'Low Shelf Gain': norm(P, 'Low Shelf Gain', 0),
    'EQ Band 1 Enable': 0, 'EQ Band 1 Gain': norm(P, 'EQ Band 1 Gain', 0), 'EQ Band 3 Enable': 0, 'EQ Band 3 Gain': norm(P, 'EQ Band 3 Gain', 0), 'EQ Band 5 Enable': 0, 'EQ Band 5 Gain': norm(P, 'EQ Band 5 Gain', 0),
    'EQ Band 2 Enable': g('body') ? 1 : 0, 'EQ Band 2 Center Frequency': norm(P, 'EQ Band 2 Center Frequency', PART_EQ.body), 'EQ Band 2 Q': norm(P, 'EQ Band 2 Q', 1), 'EQ Band 2 Gain': norm(P, 'EQ Band 2 Gain', g('body')),
    'EQ Band 4 Enable': g('pres') ? 1 : 0, 'EQ Band 4 Center Frequency': norm(P, 'EQ Band 4 Center Frequency', PART_EQ.pres), 'EQ Band 4 Q': norm(P, 'EQ Band 4 Q', 0.9), 'EQ Band 4 Gain': norm(P, 'EQ Band 4 Gain', g('pres')),
    'High Shelf Enable': g('air') ? 1 : 0, 'High Shelf Frequency': norm(P, 'High Shelf Frequency', PART_EQ.air), 'High Shelf Gain': norm(P, 'High Shelf Gain', g('air')),
    'Gain': norm(P, 'Gain', clamp(fx.gain || 0, -15, 15)),
  };
}
const fxEmpty = fx => !fx || !(fx.pres || fx.body || fx.air || fx.gain);
// koreksi akhir satu klip = otomatis (kalau dinyalakan) + geseran manual
function partFx(auto, man) {
  const a = auto || {}, m = man || {};
  return { pres: (a.pres || 0) + (m.pres || 0), body: (a.body || 0) + (m.body || 0), air: a.air || 0, gain: (a.gain || 0) + (m.gain || 0) };
}

// manual = { 'track:start(2 desimal)': {pres, body, gain} }; info = afxGetInfo terbaru (untuk melepas EQ koreksi yang tidak dipakai lagi)
function buildPlan(adv, types, manual, info) {
  const trackFx = [], tech = [], clipFx = [];
  manual = manual || {};
  adv.perTrack.forEach((pt, i) => {
    if (types[i] !== 'mic') return;
    const on = id => { const s = pt.sugg.find(x => x.id === id); return !!(s && s.on); };
    const rep = pt.sugg.find(s => s.id === 'replace');
    const step = { index: pt.index, replace: !!(rep && rep.on), stripClip: on('stripclip'), effects: [] };
    let plan = pt.plan;
    if (plan && !(rep && !rep.on)) {
      const val = id => { const x = pt.sugg.find(y => y.id === id); return x ? x.value : null; };
      const amt = (val('amount') == null ? 100 : val('amount')) / 100, color = val('color') || 0;
      const adj = TONE.adjust(plan, amt, color);
      plan = Object.assign({}, plan, { eq: adj.eq, comp: adj.comp, gain: adj.gain });
      if (amt !== 1 || color) tech.push('A' + (pt.index + 1) + ' geseran: kekuatan ' + Math.round(amt * 100) + '%, warna ' + color + ' → EQ ' + JSON.stringify(adj.eq.gains) + ', gain ' + adj.gain);
      const gain = on('level') ? plan.gain || 0 : 0;
      let slot = 0;
      if (plan.denoise && on('trdenoise')) step.effects.push({ name: 'DeNoise', slot: slot++, params: { 'Amount': norm('DeNoise', 'Amount', plan.denoise) } });
      if (plan.hum && on('hum')) step.effects.push({ name: 'DeHummer', slot: slot++, params: { 'Harmonic Base Frequency': norm('DeHummer', 'Harmonic Base Frequency', plan.hum.base), 'Num Harmonics': norm('DeHummer', 'Num Harmonics', 4) } });
      // gain dibagi: sebelum kompresor lewat EQ (maks +15), sisanya di output kompresor
      const comp = on('comp'), gEq = comp ? Math.min(gain, 15) : clamp(gain, -30, 15), gOut = comp ? clamp(gain - gEq, -18, 18) : 0;
      step.effects.push({ name: P, slot: slot++, params: peqParams(plan, on('tone'), gEq) });
      const pre = gEq + (plan.volDb || 0); // volume klip & gain EQ bekerja sebelum kompresor
      if (comp) { const mp = mbcParams(plan.comp, pre); mp['Output Gain'] = norm(M, 'Output Gain', gOut); step.effects.push({ name: M, slot: slot++, params: mp }); }
      if (plan.deess && on('deess')) step.effects.push({ name: 'DeEsser', slot: slot++, params: { 'Threshold': norm('DeEsser', 'Threshold', clamp(plan.deess.th + pre, -80, 0)), 'Center Frequency': norm('DeEsser', 'Center Frequency', plan.deess.freq), 'Bandwidth': norm('DeEsser', 'Bandwidth', plan.deess.bw) } });
    }
    if (step.effects.length || step.stripClip) trackFx.push(step);
    // koreksi per bagian
    const auto = on('parts') && pt.plan && pt.plan.parts ? pt.plan.parts.fixes : [];
    const want = {};
    auto.forEach(f => { want[f.start.toFixed(2)] = { idx: f.i, start: f.start, fx: f.fx }; });
    Object.keys(manual).forEach(k => { const [tr, st] = k.split(':'); if (+tr !== pt.index) return; const w = want[st] || (want[st] = { idx: manual[k].idx, start: +st, fx: null }); w.man = manual[k]; });
    const clips = [];
    Object.keys(want).forEach(st => { const w = want[st], fx = partFx(w.fx, w.man); clips.push({ track: pt.index, idx: w.idx, start: w.start, params: fxEmpty(fx) ? null : clipEqParams(fx), fx }); });
    const it = info && info.tracks[pt.index];
    if (it) it.clips.forEach((c, ci) => { if (c.fix && !want[c.start.toFixed(2)]) clips.push({ track: pt.index, idx: ci, start: c.start, params: null }); });
    if (clips.length) { clipFx.push(...clips); tech.push('A' + (pt.index + 1) + ' parts: ' + clips.map(c => c.start.toFixed(1) + (c.params ? JSON.stringify(c.fx) : ' lepas')).join('; ')); }
    pt.sugg.forEach(s => { if (s.on && s.tech) tech.push('A' + (pt.index + 1) + ' ' + s.id + ': ' + s.tech); });
  });
  const g = id => adv.global.find(x => x.id === id && x.on);
  adv.global.forEach(s => { if (s.on && s.tech) tech.push(s.id + ': ' + s.tech); });

  // gabungan mic: DeNoise + kompresor lem; EQ & Dynamics lama (kalau ada) dibuat netral
  const dn = g('denoise'), glue = g('glue');
  const submixParams = { denoise: { Amount: norm('DeNoise', 'Amount', dn ? dn.denoise : 0) } };
  submixParams.peq = {
    'Low Shelf Gain': norm(P, 'Low Shelf Gain', 0), 'High Shelf Gain': norm(P, 'High Shelf Gain', 0), 'Gain': norm(P, 'Gain', 0),
    'EQ Band 1 Enable': 0, 'EQ Band 2 Enable': 0, 'EQ Band 3 Enable': 0, 'EQ Band 4 Enable': 0, 'EQ Band 5 Enable': 0,
  };
  // Dynamics referensi menaikkan bagian pelan (ikut menaikkan noise) -> kurva dibuat lurus
  submixParams.dynamics = { 'Location2': 0.28648651, 'Value2': 0.28648651, 'Location3': 0.81891894, 'Value3': 0.81891894, 'Make-Up Gain': 0 };
  // kompresor lem: threshold dari level pita gabungan sesudah proses per mic
  const plans = adv.perTrack.filter((pt, i) => types[i] === 'mic' && pt.plan).map(pt => pt.plan);
  const glueComp = plans.length ? TONE.glueComp(plans, glue ? glue.glue : null) : null;
  submixParams.multiband = glueComp ? mbcParams(glueComp) : mbcParams([0, 1, 2, 3].map(() => ({ th: 0, ratio: 1, attack: 10, release: 100 })));
  if (glueComp) tech.push('glue MBC ' + glueComp.map(c => c.th + 'dB ' + c.ratio + ':1').join(' | '));

  // master: batas −1 dB, dorongan supaya dialog mencapai target
  const loud = g('loud'), louder = g('louder');
  const mst = (adv.global.find(x => x.id === 'loud') || {}).master;
  let boost = 0;
  if (mst && (loud || louder)) boost = clamp((louder ? LOUD_MAX : LOUD_STD) - mst.dialogLufs, 0, 15);
  boost = Math.round(boost * 2) / 2;
  tech.push('master: ceiling -1 dB, boost ' + boost + ' dB');
  return {
    trackFx,
    clipFx,
    micIndices: types.map((t, i) => t === 'mic' ? i : -1).filter(i => i >= 0),
    submixParams,
    submixChain: ['denoise', 'multiband'],
    boost,
    limiterParams: { 'Maximum Amplitude': norm('Hard Limiter', 'Maximum Amplitude', -1), 'Input Boost': norm('Hard Limiter', 'Input Boost', boost) },
    tech,
  };
}
module.exports = { advise, buildPlan, defaultTypes, trackVolDb, clipEqParams, partFx };
