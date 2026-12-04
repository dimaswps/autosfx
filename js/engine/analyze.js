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
      per.push(a.channels.map(ch => D.analyzeWindow(ch, a.sr)));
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

    if (dialog) r.label = isClose(m) ? 'mic' : 'mic-far';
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
  return { tracks: results, duplicates: cls.duplicates, pairs: cls.pairs, anchors: cls.anchors };
}

module.exports = { analyzeSequenceAsync, analyzeSequence, analyzeTrack, guessFromName, pickWindows };
