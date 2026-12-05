// Analisis track audio sequence: baca sampel di bagian klip yang dipakai, ukur kondisi, tebak jenis.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { readAudio } = require('./pcmread.js');
const D = require('./dsp.js');

const WIN = 3;          // detik per jendela
const NWIN = 8;         // jendela per track

// ---------- tebakan dari nama ----------
function guessFromName(name) {
  const n = (name || '').toUpperCase();
  if (/^(ZOOM|TR\d|DJI|LAV|MIC|WIRELESS|RODE|SENNHEISER|H[456]N?_)|_TR\d|\bMIC\b|\bLAV\b/.test(n)) return 'mic';
  if (/\.(MXF|MP4|MOV|MTS|BRAW|R3D|CRM)$/.test(n) && /^(C\d{4}|A\d{3}|B\d{4}|\d{3}_\d{4}|MVI_|DSC|GH\d|P\d{7})/.test(n)) return 'camera';
  if (/SFX|EFFECT|WHOOSH|BEEP|SWOOSH|HIT|IMPACT|TRANSITION|DING|POP|CLICK|SWISH|RISER|BOOM|SQUEAK|TOY|NOISE|AMBIEN/.test(n)) return 'sfx';
  if (/MUSIC|MUSIK|SONG|BGM|BACKSOUND|INSTRUMENTAL|BEAT|LOFI|THEME/.test(n)) return 'music';
  return null;
}

// ---------- pembacaan dengan cadangan ffmpeg ----------
let ffmpegPath;
function findFfmpeg() {
  if (ffmpegPath !== undefined) return ffmpegPath;
  const cands = ['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', 'C:\\ffmpeg\\bin\\ffmpeg.exe'];
  for (const c of cands) { try { execFileSync(c, ['-version'], { stdio: 'ignore', timeout: 4000 }); return (ffmpegPath = c); } catch (e) { /* lanjut */ } }
  return (ffmpegPath = null);
}
function readWindow(file, t0, dur) {
  try { return readAudio(file, Math.max(0, t0), dur); } catch (e) {
    const ff = findFfmpeg();
    if (!ff) throw new Error('format tidak didukung tanpa ffmpeg (' + e.message + ')');
    const sr = 48000;
    const probe = execFileSync(ff, ['-v', 'error', '-ss', String(Math.max(0, t0)), '-i', file, '-t', String(dur), '-vn', '-f', 'f32le', '-acodec', 'pcm_f32le', '-ar', String(sr), '-ac', '2', '-'], { maxBuffer: 1 << 28, timeout: 30000 });
    const f = new Float32Array(probe.buffer, probe.byteOffset, probe.length / 4), n = f.length / 2;
    const ch = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i++) { ch[0][i] = f[2 * i]; ch[1][i] = f[2 * i + 1]; }
    return { sr, codec: 'ffmpeg', channels: ch };
  }
}

// ---------- pemilihan jendela ----------
function clipAt(track, t) { return track.clips.find(c => t >= c.start && t < c.end); }
function pickWindows(track, n = NWIN, len = WIN) {
  const usable = track.clips.filter(c => c.path && c.end - c.start >= len + 0.4);
  const total = usable.reduce((s, c) => s + (c.end - c.start - len), 0);
  if (!usable.length) return [];
  const out = [];
  for (let i = 0; i < n; i++) {
    let target = total * (i + 0.5) / n;
    for (const c of usable) {
      const span = c.end - c.start - len;
      if (target <= span) { const t = c.start + target; out.push({ t, clip: c, src: c.inPoint + (t - c.start) }); break; }
      target -= span;
    }
  }
  return out;
}

// Statistik warna suara dari frame bicara: rata-rata 1/3 oktaf (LTAS), level pita kompresor per frame, sibilance
const XO = [150, 1000, 5000]; // batas pita kompresor multiband
function toneStats(frames, sr) {
  const avg = D.avgSpectrum(frames);
  const ltas = D.thirds(avg, sr);
  const edges = [40, ...XO, Math.min(16000, sr / 2 - 100)];
  const bandsPer = [[], [], [], []], sibPer = [], vocPer = [];
  for (const f of frames) {
    for (let b = 0; b < 4; b++) bandsPer[b].push(D.bandDb(f.ps, sr, edges[b], edges[b + 1]));
    sibPer.push(D.bandDb(f.ps, sr, 4500, 10000)); vocPer.push(D.bandDb(f.ps, sr, 300, 3000));
  }
  const bands = bandsPer.map(v => ({ med: D.pct(v, 0.5), p90: D.pct(v, 0.9), p10: D.pct(v, 0.1) }));
  // frame berdesis = sib jauh di atas vokal; puncak frekuensinya
  const sibIdx = sibPer.map((v, i) => v - vocPer[i]).map((d, i) => [d, i]).sort((x, y) => y[0] - x[0]);
  const top = sibIdx.slice(0, Math.max(3, Math.floor(frames.length * 0.08))).map(([, i]) => frames[i]);
  const ts = D.avgSpectrum(top), df = sr / D.N;
  let pk = 0, pf = 6500; for (let k = Math.ceil(4500 / df); k <= Math.min(ts.length - 1, Math.floor(10000 / df)); k++) { const v = ts[k] + ts[k - 1] + ts[k + 1]; if (v > pk) { pk = v; pf = k * df; } }
  const step = Math.max(1, Math.floor(frames.length / 400));
  const frameThirds = []; for (let i = 0; i < frames.length; i += step) frameThirds.push(D.thirds(frames[i].ps, sr).map(v => Math.round(v * 10) / 10));
  return {
    ltas, bands, frameThirds,
    sib: { freq: Math.round(pf), p90: D.pct(sibPer, 0.9), med: D.pct(sibPer, 0.5), ratioP95: D.pct(sibPer.map((v, i) => v - vocPer[i]), 0.95) },
    voice: { med: D.pct(vocPer, 0.5), p90: D.pct(vocPer, 0.9) },
  };
}

function scaleWin(r, g) {
  const lin = Math.pow(10, g / 10);
  r.envDb = r.envDb.map(v => v + g); r.fullDb = r.fullDb.map(v => v + g); r.noiseDb += g;
  r.lufsBlocks = r.lufsBlocks.map(v => v + g); r.peak *= Math.pow(10, g / 20);
  r.env = r.env.map(v => v * Math.pow(10, g / 20));
  for (const f of r.frames) { f.e += g; for (let k = 0; k < f.ps.length; k++) f.ps[k] *= lin; }
}

// ---------- analisis satu track ----------
function analyzeTrack(track, onProgress) {
  const wins = pickWindows(track);
  const res = { index: track.index, name: track.name, firstClip: track.clips[0] ? track.clips[0].name : '', nClips: track.clips.length, windows: wins.length, errors: [] };
  const durs = track.clips.map(c => c.end - c.start);
  res.avgClipSec = durs.length ? durs.reduce((a, b) => a + b, 0) / durs.length : 0;
  res.nameGuess = guessFromName(res.firstClip);
  if (!wins.length) { res.label = track.clips.length ? 'unknown' : 'empty'; return res; }

  const per = []; // per jendela: array channel
  let sr = 48000, nch = 0;
  wins.forEach((w, i) => {
    try {
      const a = readWindow(w.clip.path, w.src, WIN);
      nch = Math.max(nch, a.channels.length);
      // volume klip (diatur editor) diterapkan supaya ukuran = yang benar-benar terdengar
      const g = w.clip.volDb == null ? 0 : Math.max(-60, Math.min(15, w.clip.volDb));
      per.push(a.channels.map(ch => { const r = D.analyzeWindow(ch, a.sr); if (g) scaleWin(r, g); return r; }));
      sr = Math.min(a.sr, 48000);
    } catch (e) { res.errors.push(path.basename(w.clip.path) + ': ' + e.message); }
    if (onProgress) onProgress((i + 1) / wins.length);
  });
  if (!per.length) { res.label = 'unreadable'; return res; }

  // agregasi per channel
  const chans = [];
  for (let c = 0; c < nch; c++) {
    const ws = per.map(p => p[c]).filter(Boolean);
    const envDb = [].concat(...ws.map(w => w.envDb));
    const noise = D.pct(envDb, 0.10), speech = D.pct(envDb, 0.90), med = D.pct(envDb, 0.5);
    const active = ws.filter(w => D.pct(w.envDb, 0.9) > -55);
    const mod = active.length ? active.reduce((s, w) => s + w.mod, 0) / active.length : 0;
    const frames = [].concat(...ws.map(w => w.frames));
    const fe = frames.map(f => f.e);
    const loudT = D.pct(fe, 0.6), quietT = D.pct(fe, 0.2);
    const loudSp = D.avgSpectrum(frames.filter(f => f.e >= loudT));
    const quietSp = D.avgSpectrum(frames.filter(f => f.e <= quietT));
    const L = loudSp ? D.bandLevels(loudSp, sr) : null;
    const activeEnv = envDb.filter(v => v > noise + 10);
    // --- ukuran untuk penyetelan adaptif (hanya frame bicara aktif) ---
    const nf = D.pct(fe, 0.1), topF = D.pct(fe, 0.97);
    const sp = frames.filter(f => f.e > nf + 12 && f.e > topF - 22);
    const tone = sp.length >= 8 ? toneStats(sp, sr) : null;
    if (tone) { const qf = frames.filter(f => f.e <= D.pct(fe, 0.15)); const qs = qf.length ? D.avgSpectrum(qf) : null; tone.noise = qs ? D.thirds(qs, sr) : null; }
    const blocks = [].concat(...ws.map(w => w.lufsBlocks || []));
    const L1 = D.gatedLoudness(blocks);
    // sebaran loudness per 1 detik (rata-rata 10 blok 400 ms)
    const st = [];
    for (const w of ws) { const b = w.lufsBlocks || []; for (let i = 0; i + 10 <= b.length; i += 5) { const m = 10 * Math.log10(b.slice(i, i + 10).reduce((z, l) => z + Math.pow(10, l / 10), 0) / 10); if (m > L1.lufs - 10) st.push(m); /* hanya suara pemilik mic */ } }
    const f0 = [].concat(...ws.map(w => w.f0 || [])).sort((x, y) => x - y);
    chans.push({
      ch: c + 1,
      peakDb: 20 * Math.log10(Math.max(...ws.map(w => w.peak)) + 1e-9),
      clips: ws.reduce((s, w) => s + w.clip, 0),
      noiseDb: noise, speechDb: speech, snr: speech - noise,
      dynRange: activeEnv.length > 20 ? D.pct(activeEnv, 0.95) - D.pct(activeEnv, 0.5) : 0,
      modDepth: speech - D.pct(envDb, 0.3),
      speechScore: mod,
      activeRatio: active.length / ws.length,
      silent: speech < -70,
      bands: L,
      tilt: L ? {
        rumble: L.rumble - L.low, mud: L.mud - L.mid, thin: L.warm - L.mid, presence: L.presence - L.lowmid,
        sib: L.sib - L.mid, hf: L.hfx - L.vref,
      } : null,
      hum50: quietSp ? D.humProminence(quietSp, sr, 50) : 0,
      hum60: quietSp ? D.humProminence(quietSp, sr, 60) : 0,
      lef: active.length ? active.reduce((s, w) => s + w.lef, 0) / active.length : 0,
      centVar: active.length ? active.reduce((s, w) => s + w.centVar, 0) / active.length : 0,
      volApplied: true, lufs: L1.lufs, lra: st.length > 4 ? D.pct(st, 0.95) - D.pct(st, 0.1) : 0,
      f0: f0.length > 20 ? { med: f0[f0.length >> 1], lo: f0[Math.floor(f0.length * 0.1)], n: f0.length } : null,
      tone,
      winSpeech: ws.map(w => w.mod), winLevel: ws.map(w => D.pct(w.envDb, 0.9)), winNoise: ws.map(w => w.noiseDb), winLef: ws.map(w => w.lef), med,
    });
  }
  res.channels = chans;
  // channel utama: yang aktif & paling "berbicara"
  const live = chans.filter(c => !c.silent);
  res.silentChannels = chans.filter(c => c.silent).map(c => c.ch);
  if (!live.length) { res.label = 'empty'; return res; }
  const main = live.slice().sort((a, b) => (b.speechScore * 2 + b.snr / 40) - (a.speechScore * 2 + a.snr / 40))[0];
  res.main = main;
  res.mainCh = main.ch;
  // perbedaan antar channel (mis. ch1 wireless, ch2 mic kamera)
  if (live.length >= 2) {
    const s = live.slice().sort((a, b) => b.snr - a.snr);
    res.channelSpread = { best: s[0].ch, worst: s[s.length - 1].ch, snrGap: s[0].snr - s[s.length - 1].snr, levelGap: s[0].speechDb - s[s.length - 1].speechDb };
  }
  return res;
}

// ---------- klasifikasi ----------
// Ciri mic dekat: banyak jeda bersih (LEF tinggi) & SNR tinggi.
const isClose = m => m.lef >= 0.38 && m.snr >= 24;
const looksSpeech = m => m.lef >= 0.33 && m.speechScore >= 0.3;

// Ambil pasangan jendela waktu timeline yang sama untuk dua track
function sharedWindows(A, B, n = 5, len = 4) {
  const ts = [];
  for (const c of A.clips) {
    if (!c.path || c.end - c.start < len + 1) continue;
    const t = c.start + (c.end - c.start) / 2 - len / 2;
    const cb = clipAt(B, t), cb2 = clipAt(B, t + len);
    if (cb && cb.path && cb === cb2) ts.push([t, c, cb]);
  }
  if (ts.length < 2) return [];
  const pick = []; for (let k = 0; k < Math.min(n, ts.length); k++) pick.push(ts[Math.floor((k + 0.5) * ts.length / Math.min(n, ts.length))]);
  return pick;
}
function comparePair(info, ra, rb) {
  const A = info.tracks[ra.index], B = info.tracks[rb.index];
  const env = [], wave = [];
  for (const [t, ca, cb] of sharedWindows(A, B)) {
    try {
      const a = readWindow(ca.path, ca.inPoint + (t - ca.start), 4), b = readWindow(cb.path, cb.inPoint + (t - cb.start), 4);
      const xa = a.channels[(ra.mainCh || 1) - 1] || a.channels[0], xb = b.channels[(rb.mainCh || 1) - 1] || b.channels[0];
      if (!xa || !xb || xa.length < 4000 || xb.length < 4000) continue;
      env.push(D.envCorr(D.analyzeWindow(xa, a.sr).env, D.analyzeWindow(xb, b.sr).env).r);
      wave.push(D.waveCorr(xa, a.sr, xb, b.sr).r);
    } catch (e) { /* abaikan jendela */ }
  }
  const med = v => { if (!v.length) return null; const s = v.slice().sort((x, y) => x - y); return +s[Math.floor(s.length / 2)].toFixed(2); };
  return { env: med(env), wave: med(wave), n: env.length };
}

// Bagian bicara di track ini yang terjadi saat semua mic jangkar diam.
// Mic kamera "cadangan" hanya berbunyi saat orang ber-mic bicara (rasio kecil);
// mic wireless orang lain yang masuk kamera punya banyak bicara sendiri (rasio besar).
function ownSpeech(info, r, anchors, n = 8, len = 6) {
  const T = info.tracks[r.index], cand = [];
  for (const c of T.clips) { if (c.path && c.end - c.start >= len + 1) cand.push([c.start + (c.end - c.start) / 2 - len / 2, c]); }
  if (!cand.length) return null;
  const pick = []; for (let k = 0; k < Math.min(n, cand.length); k++) pick.push(cand[Math.floor((k + 0.5) * cand.length / Math.min(n, cand.length))]);
  const envOf = (tr, c, t) => { const w = readWindow(c.path, c.inPoint + (t - c.start), len); const x = w.channels[(tr.mainCh || 1) - 1] || w.channels[0]; return x && x.length > 4000 ? D.analyzeWindow(x, w.sr, { lite: true }).envDb : null; };
  const wins = [], all = { self: [] };
  for (const [t, c] of pick) {
    try {
      const e = envOf(r, c, t); if (!e) continue;
      const others = [];
      for (const a of anchors) {
        const A = info.tracks[a.index], ca = clipAt(A, t), cb = clipAt(A, t + len);
        if (!ca || !ca.path || ca !== cb) continue;
        try { const ea = envOf(a, ca, t); if (ea) { others.push([a.index, ea]); (all[a.index] = all[a.index] || []).push(...ea); } } catch (e2) { /* lewati */ }
      }
      all.self.push(...e); wins.push([e, others]);
    } catch (e1) { /* lewati jendela */ }
  }
  if (wins.length < 2) return null;
  const p95 = v => { const s = v.slice().sort((x, y) => x - y); return s[Math.floor(s.length * 0.95)]; };
  const ref = {}; for (const k in all) ref[k] = p95(all[k]);
  let act = 0, own = 0;
  for (const [e, others] of wins) {
    for (let i = 3; i < e.length - 3; i++) {
      if (e[i] < ref.self - 12) continue;
      act++;
      let talk = false;
      for (const [k, ea] of others) { for (let j = i - 3; j <= i + 3 && !talk; j++) if (ea[j] > ref[k] - 12) talk = true; if (talk) break; }
      if (!talk) own++;
    }
  }
  return act > 200 ? +(own / act).toFixed(2) : null;
}

function pairTodo(results) {
  const live = results.filter(r => r.main);
  // jangkar: mic yang jelas (nama alat rekam mic, atau ciri mic dekat yang kuat)
  const anchors = live.filter(r => r.nameGuess === 'mic' || (isClose(r.main) && looksSpeech(r.main)));
  const others = live.filter(r => !anchors.includes(r));
  const todo = [];
  for (const o of others) for (const a of anchors) todo.push([o, a]);
  for (let i = 0; i < anchors.length; i++) for (let j = i + 1; j < anchors.length; j++) todo.push([anchors[i], anchors[j]]);
  return { anchors, todo };
}
function classifyAll(info, results, onProgress, pairsPre) {
  const { anchors, todo } = pairTodo(results);
  const pairs = pairsPre || todo.map(([x, y], k) => {
    const c = comparePair(info, x, y);
    if (onProgress) onProgress((k + 1) / todo.length);
    return { a: x.index, b: y.index, env: c.env, wave: c.wave };
  });
  const pairOf = (x, y) => pairs.find(p => (p.a === x && p.b === y) || (p.a === y && p.b === x));

  for (const r of results) {
    if (!r.main) continue;
    const m = r.main;
    let dialog, why;
    if (anchors.includes(r)) { dialog = true; why = r.nameGuess === 'mic' ? 'nama file alat rekam mic' : 'ciri mic dekat (jeda bersih, SNR tinggi)'; }
    else if (anchors.length) {
      const cs = anchors.map(a => (pairOf(r.index, a.index) || {}).env).filter(v => v !== null && v !== undefined);
      r.dialogCorr = cs.length ? Math.max(...cs) : null;
      dialog = r.dialogCorr !== null && r.dialogCorr >= 0.45;
      why = r.dialogCorr === null ? 'tidak ada waktu yang tumpang tindih dengan track mic' : (dialog ? 'irama suaranya cocok dengan track mic (' + r.dialogCorr.toFixed(2) + ')' : 'irama suaranya tidak cocok dengan track mic');
    } else { dialog = looksSpeech(m); why = dialog ? 'pola bicara (tanpa track mic pembanding)' : 'tidak ada pola bicara'; }

    if (dialog && !isClose(m) && anchors.length && !anchors.includes(r)) {
      // tiap channel bisa berisi orang berbeda (mis. 2 mic wireless masuk kamera) -> ambil yang tertinggi
      r.ownSpeech = null;
      for (let ch = 1; ch <= 2; ch++) { try { const v = ownSpeech(info, Object.assign({}, r, { mainCh: ch }), anchors); if (v !== null && (r.ownSpeech === null || v > r.ownSpeech)) r.ownSpeech = v; } catch (e) { /* lewati */ } }
      if (r.ownSpeech !== null && r.ownSpeech >= 0.08) { r.closeByOwn = true; why = 'ada suara orang yang tidak terekam di mic lain (' + Math.round(r.ownSpeech * 100) + '%)'; }
      else if (r.ownSpeech !== null) why += '; suaranya selalu sudah ada di mic lain (' + Math.round(r.ownSpeech * 100) + '%)';
    }
    if (dialog) r.label = isClose(m) || r.closeByOwn ? 'mic' : 'mic-far';
    else if (r.nameGuess === 'music' || (r.avgClipSec >= 15 && m.activeRatio > 0.7 && r.nameGuess !== 'sfx')) r.label = 'music';
    else r.label = 'sfx';
    if (r.nameGuess === 'mic' && r.label === 'mic-far') why += '; tapi suaranya terdengar jauh/berisik';
    r.why = why;
    // klip "asing" di track dialog (mis. SFX/musik di track mic): ikut terkena efek dialog
    r.foreign = [];
    if (r.label === 'mic' || r.label === 'mic-far') {
      const T = info.tracks[r.index], dur = {};
      for (const c of T.clips) { const g = guessFromName(c.name); if (g) dur[g] = (dur[g] || 0) + (c.end - c.start); }
      const main = Object.keys(dur).sort((a, b) => dur[b] - dur[a])[0];
      const seen = new Set();
      for (const c of T.clips) {
        const g = guessFromName(c.name);
        if (g === main || (main === 'mic' && g === 'camera') || (main === 'camera' && g === 'mic')) continue;
        if (g === null && main && /^(ZOOM|DJI|TR)/i.test(c.name) === false && !/\.(mp3|m4a|aac|ogg|flac|wav|mp4|mov)$/i.test(c.name)) continue;
        if (!seen.has(c.name)) { seen.add(c.name); r.foreign.push(c.name); }
      }
    }
    r.mixed = r.foreign.length > 0;
  }
  // 2) sumber dobel (sinyal listrik sama) di antara track dialog
  const duplicates = pairs.filter(p => p.wave !== null && p.wave >= 0.6 && ['mic', 'mic-far'].includes(results[p.a].label) && ['mic', 'mic-far'].includes(results[p.b].label));
  return { pairs, duplicates, anchors: anchors.map(a => a.index) };
}

// ---------- pindai per klip (koreksi per bagian) ----------
// Untuk tiap klip mic: warna suara (badan/tengah/kejelasan/atas) & loudness bagian bicara, dibanding rata-rata track.
const PART_BANDS = { body: [150, 400], mid: [400, 1500], pres: [2000, 5000], air: [5000, 10000] };
function scanClips(track, res) {
  if (!res.main) return null;
  const ch = (res.mainCh || 1) - 1, out = [];
  const trackSpeech = res.main.speechDb;
  track.clips.forEach((c, i) => {
    const dur = c.end - c.start;
    if (!c.path || dur < 1.0) return;
    const len = Math.min(3, dur - 0.2);
    // klip panjang diukur di dua titik supaya tidak tergantung satu kata
    const starts = dur >= 7 ? [dur * 0.3 - len / 2, dur * 0.7 - len / 2] : [(dur - len) / 2];
    try {
      const g = c.volDb == null ? 0 : Math.max(-60, Math.min(15, c.volDb));
      let sp = [], env = [], blocks = [], wsr = 48000;
      for (const st of starts) {
        const a = readWindow(c.path, c.inPoint + st, len), x = a.channels[ch] || a.channels[0];
        if (!x || x.length < 8192) continue;
        const w = D.analyzeWindow(x, a.sr, { lite: true }); wsr = w.sr;
        if (g) scaleWin(w, g);
        const top = Math.max(...w.frames.map(f => f.e));
        sp = sp.concat(w.frames.filter(f => f.e > top - 20 && f.e > res.main.noiseDb + 15));
        env = env.concat(w.envDb); blocks = blocks.concat(w.lufsBlocks);
      }
      if (!env.length) return;
      const sp90 = D.pct(env, 0.9);
      const active = sp.length >= 6 && sp90 > trackSpeech - 8; // pemilik mic sedang bicara (bukan bocoran)
      const r = { i, start: c.start, end: c.end, active, speech: +sp90.toFixed(1), n: sp.length };
      if (active) {
        const avg = D.avgSpectrum(sp);
        for (const [k, [lo, hi]] of Object.entries(PART_BANDS)) r[k] = +D.bandDb(avg, wsr, lo, hi).toFixed(1);
        r.lufs = +D.gatedLoudness(blocks).lufs.toFixed(1);
      }
      out.push(r);
    } catch (e) { /* lewati klip yang tidak terbaca */ }
  });
  return out;
}

function analyzeSequence(info, onProgress) {
  const results = [];
  const n = info.tracks.length;
  info.tracks.forEach((t, i) => {
    const r = analyzeTrack(t, f => onProgress && onProgress(0.7 * (i + f) / n, 'Menganalisis A' + (t.index + 1)));
    r.clipKinds = [...new Set(t.clips.map(c => guessFromName(c.name)).filter(Boolean))];
    results.push(r);
  });
  const cls = classifyAll(info, results, f => onProgress && onProgress(0.7 + 0.3 * f, 'Membandingkan track'));
  return { tracks: results, duplicates: cls.duplicates, pairs: cls.pairs, anchors: cls.anchors };
}

// Versi async: memberi jeda ke UI di antara langkah berat
async function analyzeSequenceAsync(info, onProgress, tick) {
  const results = [], n = info.tracks.length;
  for (let i = 0; i < n; i++) {
    const t = info.tracks[i];
    if (onProgress) onProgress(0.7 * i / n, 'Menganalisis A' + (t.index + 1));
    await tick();
    const r = analyzeTrack(t);
    r.clipKinds = [...new Set(t.clips.map(c => guessFromName(c.name)).filter(Boolean))];
    results.push(r);
  }
  const { todo } = pairTodo(results);
  const pairs = [];
  for (let k = 0; k < todo.length; k++) {
    if (onProgress) onProgress(0.7 + 0.3 * k / todo.length, 'Membandingkan track');
    await tick();
    const [x, y] = todo[k], c = comparePair(info, x, y);
    pairs.push({ a: x.index, b: y.index, env: c.env, wave: c.wave });
  }
  const cls = classifyAll(info, results, null, pairs);
  // pindai per klip untuk track mic
  const hasClose = results.some(r => r.label === 'mic');
  const mics = results.filter(r => r.label === 'mic' || (!hasClose && r.label === 'mic-far'));
  for (let k = 0; k < mics.length; k++) {
    if (onProgress) onProgress(0.99, 'Memeriksa tiap bagian A' + (mics[k].index + 1));
    await tick();
    mics[k].parts = scanClips(info.tracks[mics[k].index], mics[k]);
  }
  return { tracks: results, duplicates: cls.duplicates, pairs: cls.pairs, anchors: cls.anchors };
}

module.exports = { ownSpeech, scanClips, XO, toneStats, analyzeSequenceAsync, analyzeSequence, analyzeTrack, guessFromName, pickWindows };
