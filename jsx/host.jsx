/* AudioFX — sisi ExtendScript (Premiere Pro 26.5)
   Semua fungsi mengembalikan string JSON: {"ok":true,...} atau {"ok":false,"error":"..."} */

function afxJson(v) {
  var t = typeof v;
  if (v === null || t === 'undefined') return 'null';
  if (t === 'number') return isFinite(v) ? String(v) : 'null';
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'string') return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"';
  if (v instanceof Array) { var a = []; for (var i = 0; i < v.length; i++) a.push(afxJson(v[i])); return '[' + a.join(',') + ']'; }
  var o = []; for (var k in v) if (v.hasOwnProperty(k)) o.push(afxJson(k) + ':' + afxJson(v[k])); return '{' + o.join(',') + '}';
}
function afxOk(o) { o = o || {}; o.ok = true; return afxJson(o); }
function afxErr(e) { return afxJson({ ok: false, error: String(e && e.message ? e.message : e) + (e && e.line ? ' (baris ' + e.line + ')' : '') }); }

function afxFindSeq(id) {
  var s = app.project.sequences;
  for (var i = 0; i < s.numSequences; i++) if (s[i].sequenceID === id) return s[i];
  return null;
}
function afxQeTrack(index) { app.enableQE(); return qe.project.getActiveSequence().getAudioTrackAt(index); }

/* Info sequence aktif: track, klip (path media, posisi, efek klip), efek track yang sudah ada */
var AFX_INTRINSIC = { 'Volume': 1, 'Channel Volume': 1, 'Panner': 1, 'Pan': 1 };
function afxGetInfo() {
  try {
    var P = app.project, seq = P.activeSequence;
    if (!seq) return afxErr('Tidak ada sequence aktif. Buka sequence di Timeline dulu.');
    app.enableQE();
    var qs = qe.project.getActiveSequence();
    var tracks = [], at = seq.audioTracks;
    for (var t = 0; t < at.numTracks; t++) {
      var tr = at[t], clips = [], cl = tr.clips;
      for (var c = 0; c < cl.numItems; c++) {
        var it = cl[c], path = '', fxn = [];
        try { path = it.projectItem ? it.projectItem.getMediaPath() : ''; } catch (e1) { path = ''; }
        try { for (var k0 = 0; k0 < it.components.numItems; k0++) { var dn = it.components[k0].displayName; if (!AFX_INTRINSIC[dn]) fxn.push(dn); } } catch (e3) { }
        clips.push({ name: it.name, path: path, start: it.start.seconds, end: it.end.seconds, inPoint: it.inPoint.seconds, fx: fxn.length, fxNames: fxn });
      }
      var fx = [];
      try {
        var qt = qs.getAudioTrackAt(t);
        for (var k = 0; k < qt.numComponents; k++) { var nm = qt.getComponentAt(k).name; if (/^Fx Slot/.test(nm)) fx.push(nm.replace(/^Fx Slot \d+: /, '')); }
      } catch (e2) { }
      tracks.push({ index: t, name: tr.name, muted: tr.isMuted(), clips: clips, trackFx: fx });
    }
    return afxOk({ project: P.name, projectPath: P.path, sequence: seq.name, sequenceID: seq.sequenceID, duration: seq.end / 254016000000, tracks: tracks });
  } catch (e) { return afxErr(e); }
}

/* Pasang efek track lewat QE.
   plan = [{index, replace, stripClip, effects:[{name, slot, params:{nama: nilaiNorm}}]}]
   replace   = efek baru menimpa slot yang sama; sisa efek lama dibuang saat injeksi XML (QE remove() tidak bekerja untuk efek track)
   stripClip = copot efek klip (selain Volume/Panner) di semua klip track itu */
// Daftar komponen QE tidak langsung berubah setelah remove() dalam satu panggilan,
// jadi ambil satu snapshot lalu copot dari indeks terbesar, masing-masing sekali.
function afxStripTrackFx(index) {
  var qt = afxQeTrack(index), list = [];
  for (var k = 0; k < qt.numComponents; k++) { var c = qt.getComponentAt(k); if (/^Fx Slot/.test(c.name)) list.push(c); }
  for (var i = list.length - 1; i >= 0; i--) list[i].remove();
  return list.length;
}
function afxStripClipFx(index) {
  var n = 0, clips = 0, qt = afxQeTrack(index);
  for (var i = 0; i < qt.numItems; i++) {
    var it = qt.getItemAt(i);
    if (it.type !== 'Clip') continue;
    var list = [];
    for (var k = 0; k < it.numComponents; k++) { var c = it.getComponentAt(k); if (!AFX_INTRINSIC[c.name]) list.push(c); }
    for (var j = list.length - 1; j >= 0; j--) list[j].remove();
    n += list.length; if (list.length) clips++;
  }
  return { fx: n, clips: clips };
}
function afxApplyTrackFx(planJson, seqId) {
  try {
    var plan = eval('(' + planJson + ')');
    var seq = app.project.activeSequence;
    if (!seq || seq.sequenceID !== seqId) return afxErr('Sequence aktif berubah. Buka lagi sequence yang dianalisis.');
    app.enableQE();
    var log = [], tech = [];
    for (var i = 0; i < plan.length; i++) {
      var p = plan[i], T = 'A' + (p.index + 1);
      if (p.stripClip) { var sc = afxStripClipFx(p.index); log.push(T + ': efek klip lama dilepas dari ' + sc.clips + ' klip'); tech.push(T + ' strip clip fx ' + sc.fx); }
      if (!p.effects || !p.effects.length) continue;
      var added = 0;
      for (var j = 0; j < p.effects.length; j++) {
        var e = p.effects[j], fxObj = qe.project.getAudioEffectByName(e.name);
        if (!fxObj) { tech.push(T + ': efek "' + e.name + '" tidak ditemukan'); continue; }
        var qt = afxQeTrack(p.index);
        qt.addAudioEffect(fxObj, e.slot, false);
        qt = afxQeTrack(p.index);
        var comp = null;
        for (var k = 0; k < qt.numComponents; k++) { var c = qt.getComponentAt(k); if (c.name === 'Fx Slot ' + (e.slot + 1) + ': ' + e.name) comp = c; }
        var nSet = 0, miss = [];
        if (comp && e.params) for (var pn in e.params) if (e.params.hasOwnProperty(pn)) {
          try { comp.setParamValue(pn, String(e.params[pn])); nSet++; } catch (e3) { miss.push(pn); }
        }
        if (comp) added++;
        tech.push(T + ': ' + e.name + ' slot ' + (e.slot + 1) + ', ' + nSet + ' param' + (miss.length ? ', gagal: ' + miss.join(', ') : '') + (comp ? '' : ' [komponen tidak terbaca]'));
      }
      log.push(T + ': ' + (p.replace ? 'efek track diganti' : 'efek track dipasang') + ' (' + added + ' efek)');
    }
    return afxOk({ log: log, tech: tech });
  } catch (e) { return afxErr(e); }
}

/* Simpan lalu tutup project. Mengembalikan path & ID sequence untuk dibuka lagi. */
function afxSaveAndClose() {
  try {
    var P = app.project, path = P.path, sid = P.activeSequence ? P.activeSequence.sequenceID : '';
    P.save();
    var ok = P.closeDocument(0, 0);
    return afxOk({ path: path, sequenceID: sid, closed: !!ok });
  } catch (e) { return afxErr(e); }
}
function afxSave() { try { app.project.save(); return afxOk({ path: app.project.path }); } catch (e) { return afxErr(e); } }

/* Tutup project, tukar file dengan hasil injeksi, buka lagi.
   Berjalan sepenuhnya di ExtendScript karena panel ikut tertutup saat project ditutup.
   Hasil ditulis ke statusPath (JSON) supaya panel bisa menampilkannya setelah muncul lagi. */
function afxSwapAndReopen(path, tmpPath, seqId, statusPath, prevLog) {
  var log = [], ok = false;
  function writeStatus() {
    try {
      var sf = new File(statusPath); sf.encoding = 'UTF-8'; sf.open('w');
      sf.write(afxJson({ ok: ok, time: new Date().getTime(), path: path, log: log, prevLog: prevLog || '' })); sf.close();
    } catch (e) { }
  }
  try {
    var orig = new File(path), tmp = new File(tmpPath);
    if (!tmp.exists) throw new Error('file hasil injeksi tidak ada');
    app.project.closeDocument(0, 0);
    $.sleep(800);
    var base = decodeURI(orig.name), dir = orig.parent.fsName;
    var oldName = base + '.audiofx-old', old = new File(dir + '/' + oldName);
    if (old.exists) old.remove();
    if (!orig.rename(oldName)) throw new Error('tidak bisa mengganti nama file project (mungkin sedang dipakai)');
    if (!tmp.rename(base)) {
      new File(dir + '/' + oldName).rename(base);
      throw new Error('tidak bisa memasang file hasil injeksi; file asli dikembalikan');
    }
    new File(dir + '/' + oldName).remove();
    ok = true;
    log.push('File project diperbarui');
  } catch (e) {
    log.push('Gagal menukar file: ' + (e.message || e));
  }
  try {
    app.openDocument(path, true, true, true);
    var s = seqId ? afxFindSeq(seqId) : null;
    if (s) app.project.openSequence(s.sequenceID);
    log.push('Project dibuka lagi' + (s ? ' → ' + s.name : ''));
  } catch (e2) { ok = false; log.push('Gagal membuka lagi: ' + (e2.message || e2)); }
  writeStatus();
  return afxJson({ ok: ok, log: log });
}

function afxOpen(path, seqId) {
  try {
    var f = new File(path);
    if (!f.exists) return afxErr('File project tidak ditemukan: ' + path);
    app.openDocument(path, true, true, true);
    var s = seqId ? afxFindSeq(seqId) : null;
    if (s) app.project.openSequence(s.sequenceID);
    return afxOk({ path: app.project.path, sequence: s ? s.name : '' });
  } catch (e) { return afxErr(e); }
}
