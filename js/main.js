/* AudioFX — UI panel */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const nreq = typeof require === 'function' ? require : (window.cep_node && window.cep_node.require);
  const inCep = !!(window.__adobe_cep__ && nreq);
  const extDir = decodeURIComponent(location.pathname).replace(/^\/([A-Za-z]:)/, '$1').replace(/\/[^/]*$/, '');
  let fs, path, zlib, E = {};
  if (nreq) {
    fs = nreq('fs'); path = nreq('path'); zlib = nreq('zlib');
    const eng = n => nreq(path.join(extDir, 'js', 'engine', n));
    E = { analyze: eng('analyze.js'), advise: eng('advise.js'), inject: eng('inject.js').inject, updater: eng('updater.js'), templates: JSON.parse(fs.readFileSync(path.join(extDir, 'js', 'engine', 'templates.json'), 'utf8')) };
  }

  const TYPES = [['mic', 'Mic'], ['sfx', 'SFX'], ['music', 'Musik'], ['skip', 'Lewati']];
  const STATUS = { good: 'Bagus', ok: 'Lumayan', help: 'Perlu bantuan' };
  const LABEL = { mic: 'Mic dekat', 'mic-far': 'Dialog dari mic kamera', sfx: 'Efek suara', music: 'Musik', empty: 'Kosong', unreadable: 'Tidak terbaca', unknown: '—' };
  let VERSION = '0.0.0';
  try { VERSION = E.updater.localVersion(extDir); } catch (e) { /* abaikan */ }
  const STATUS_FILE = nreq ? nreq('path').join(nreq('os').tmpdir(), 'audiofx-last-run.json') : '';
  const S = { info: null, analysis: null, adv: null, types: [], open: new Set(), busy: false };

  // ---------- util ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('audiofx.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('audiofx.' + k, JSON.stringify(v)); } catch (e) { /* abaikan */ } },
  };
  function evalHost(script) {
    return new Promise((resolve, reject) => {
      if (!window.__adobe_cep__) return reject(new Error('Panel ini harus dibuka di Premiere Pro.'));
      window.__adobe_cep__.evalScript(script, res => {
        let j; try { j = JSON.parse(res); } catch (e) { return reject(new Error('Jawaban Premiere tidak terbaca: ' + String(res).slice(0, 200))); }
        j.ok ? resolve(j) : reject(new Error(j.error));
      });
    });
  }
  const q = s => JSON.stringify(String(s));
  const tick = () => new Promise(r => setTimeout(r, 0));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function log(line) { $('logCard').classList.remove('hidden'); $('log').textContent += line + '\n'; $('log').scrollTop = 1e9; }
  function progress(f, text) {
    $('progress').classList.toggle('hidden', f === null);
    if (f !== null) { $('progBar').style.width = Math.round(f * 100) + '%'; $('progText').textContent = text || ''; }
  }
  function busy(on) {
    S.busy = on;
    ['analyzeBtn', 'reloadBtn', 'applyBtn'].forEach(id => { $(id).disabled = on || (id === 'applyBtn' && !canApply()); });
  }
  const canApply = () => !!S.info && S.types.some(t => t === 'mic');

  // ---------- tema & preferensi ----------
  function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); store.set('theme', t); }
  applyTheme(store.get('theme', 'dark'));
  $('themeBtn').onclick = () => applyTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
  $('ver').textContent = VERSION;
  $('logClose').onclick = () => { $('logCard').classList.add('hidden'); $('log').textContent = ''; };

  // ---------- muat info sequence ----------
  async function loadInfo() {
    try {
      const info = await evalHost('afxGetInfo()');
      const sameSeq = S.info && S.info.sequenceID === info.sequenceID;
      S.info = info;
      $('seqName').textContent = info.sequence;
      $('seqName').title = info.project;
      if (!sameSeq) {
        S.analysis = null; S.adv = null; S.open.clear();
        S.types = info.tracks.map(t => {
          const g = E.analyze ? E.analyze.guessFromName(t.clips[0] && t.clips[0].name) : null;
          return t.clips.length === 0 ? 'skip' : g === 'mic' ? 'mic' : g === 'sfx' ? 'sfx' : g === 'music' ? 'music' : 'skip';
        });
        restoreAnalysisCache();
      }
      render();
    } catch (e) {
      $('seqName').textContent = '—';
      $('trackList').innerHTML = '<p class="muted small">' + esc(e.message) + '</p>';
    }
    busy(false);
  }

  // ---------- analisis ----------
  async function runAnalysis() {
    if (!E.analyze) return log('Node.js tidak aktif di panel ini.');
    busy(true);
    try {
      await loadInfo(); busy(true);
      const t0 = Date.now();
      progress(0, 'Menyiapkan…');
      S.analysis = await E.analyze.analyzeSequenceAsync(S.info, (f, t) => progress(f, t), tick);
      S.adv = E.analyze && E.advise.advise(S.analysis, S.info);
      applySavedSliders();
      S.types = S.adv.types.slice();
      saveAnalysisCache();
      progress(null);
      void t0;
      render();
    } catch (e) { progress(null); log('Analisis gagal: ' + e.message); }
    busy(false);
  }
  function reAdvise() {
    if (!S.analysis) return;
    const prev = S.adv;
    S.adv = E.advise.advise(S.analysis, S.info, S.types);
    // pertahankan centang yang sudah diubah pengguna
    if (prev) {
      S.adv.perTrack.forEach((pt, i) => pt.sugg.forEach(s => { const o = (prev.perTrack[i].sugg || []).find(x => x.id === s.id); if (o) { s.on = o.on; if (o.value !== undefined) s.value = o.value; } }));
      S.adv.global.forEach(s => { const o = prev.global.find(x => x.id === s.id); if (o) s.on = o.on; });
    }
  }

  // ---------- render ----------
  function render() {
    const info = S.info; if (!info) return;
    const an = S.analysis, adv = S.adv;
    const rec = appliedFor(info.sequenceID);
    $('seqHint').innerHTML = rec ? appliedHtml(rec) + (an ? ' Atur kekuatan di bawah, lalu klik Terapkan.' : '') : an ? 'Analisis selesai. Atur kekuatan di bawah (atau per track lewat ▾), lalu klik Terapkan.' : 'Analisis mendengarkan tiap track lalu menyarankan setelan. Belum ada yang berubah sampai kamu klik Terapkan.';
    const list = $('trackList');
    list.innerHTML = '';
    info.tracks.forEach((t, i) => {
      const a = an && an.tracks[i], pt = adv && adv.perTrack[i];
      const type = S.types[i];
      const el = document.createElement('div');
      el.className = 'track' + (type === 'skip' ? ' dim' : '') + (S.open.has(i) ? ' open' : '');
      const first = t.clips[0] ? t.clips[0].name : '(kosong)';
      const why = a ? (LABEL[a.label] || a.label) : (t.clips.length ? t.clips.length + ' klip' : 'Kosong');
      const done = rec && rec.tracks && rec.tracks[t.index];
      const st = pt && pt.status !== 'none' ? '<span class="pill ' + pt.status + '">' + STATUS[pt.status] + '</span>' : (done ? '<span class="pill done" title="' + esc(done.items.join(', ')) + '">Disetel</span>' : '');
      const hasSugg = pt && pt.sugg.length;
      el.innerHTML =
        '<div class="track-head">' +
          '<span class="tno">A' + (t.index + 1) + '</span>' +
          '<div class="tinfo"><div class="tname" title="' + esc(first) + '">' + esc(first) + '</div><div class="twhy">' + esc(why) + '</div></div>' +
          st +
          '<select class="type" aria-label="Jenis track A' + (t.index + 1) + '">' + TYPES.map(([v, l]) => '<option value="' + v + '"' + (v === type ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
          (hasSugg ? '<button class="expand" title="Lihat saran" aria-label="Lihat saran">▾</button>' : '<span style="width:22px"></span>') +
        '</div>' +
        '<div class="sugg"></div>';
      el.querySelector('select').onchange = e => { S.types[i] = e.target.value; reAdvise(); render(); busy(false); };
      if (hasSugg) {
        el.querySelector('.expand').onclick = () => { S.open.has(i) ? S.open.delete(i) : S.open.add(i); el.classList.toggle('open'); };
        const box = el.querySelector('.sugg');
        pt.sugg.forEach(s => box.appendChild(suggEl(s, on => {
          // efek klip dilepas -> saran yang tadinya dimatikan karena dobel ikut dinyalakan
          if (s.id === 'stripclip') { pt.sugg.forEach(x => { if (x.overlap) x.on = on; }); render(); }
        })));
      }
      list.appendChild(el);
    });
    // global
    const g = $('globalList'); g.innerHTML = '';
    if (adv) {
      const mics = adv.perTrack.filter((pt, i) => S.types[i] === 'mic' && pt.sugg.some(x => x.kind === 'slider'));
      if (mics.length) {
        const first = id => mics[0].sugg.find(x => x.id === id);
        const same = id => mics.every(pt => pt.sugg.find(x => x.id === id).value === first(id).value);
        const mk = (id, title, detail) => Object.assign({}, first(id), { id: 'all-' + id, title: title + (same(id) ? '' : ' (beda-beda)'), detail });
        const setAll = (id, v) => { mics.forEach(pt => { pt.sugg.find(x => x.id === id).value = v; }); render(); };
        g.appendChild(sliderEl(mk('amount', 'Kekuatan semua mic', 'Seberapa kuat suara mic dibentuk & diratakan. Per mic bisa diatur lewat ▾.'), v => setAll('amount', v)));
        g.appendChild(sliderEl(mk('color', 'Warna semua mic', 'Geser ke Jernih kalau terdengar mendem, ke Hangat kalau terlalu tajam.'), v => setAll('color', v)));
      }
      adv.global.forEach(s => g.appendChild(suggEl(s)));
    }
    $('busCard').classList.toggle('hidden', !(adv && adv.global.length));
    $('partCard').classList.toggle('hidden', !info.tracks.length);
    // peringatan
    const w = adv ? adv.warns : [];
    $('warnCard').classList.toggle('hidden', !w.length);
    $('warnList').innerHTML = w.map(x => '<div class="w"><div class="t">' + esc(x.title) + '</div><div class="d">' + esc(x.detail) + '</div></div>').join('');
    busy(S.busy);
  }
  function sliderEl(s, onChange) {
    const d = document.createElement('div');
    d.className = 'sg slider';
    const fmt = v => s.unit ? v + s.unit : (v === 0 ? 'Netral' : (v < 0 ? s.left : s.right) + ' ' + Math.abs(v));
    d.innerHTML = '<div class="sl-head"><span class="t">' + esc(s.title) + '</span><span class="v">' + esc(fmt(s.value)) + '</span></div>' +
      '<div class="sl-row">' + (s.left ? '<span class="lab">' + esc(s.left) + '</span>' : '') +
      '<input type="range" min="' + s.min + '" max="' + s.max + '" step="' + s.step + '" value="' + s.value + '">' +
      (s.right ? '<span class="lab">' + esc(s.right) + '</span>' : '') + '</div><div class="d">' + esc(s.detail) + '</div>';
    const inp = d.querySelector('input'), out = d.querySelector('.v');
    inp.oninput = () => { s.value = +inp.value; out.textContent = fmt(s.value); };
    inp.onchange = () => { if (onChange) onChange(s.value); };
    inp.ondblclick = () => { s.value = s.def !== undefined ? s.def : s.unit ? 100 : 0; inp.value = s.value; out.textContent = fmt(s.value); if (onChange) onChange(s.value); };
    return d;
  }
  function suggEl(s, onToggle) {
    if (s.kind === 'slider') return sliderEl(s);
    const d = document.createElement('label');
    d.className = 'sg';
    const warn = s.kind === 'warn' || s.kind === 'info';
    d.innerHTML = (warn ? '<span class="warn-ic' + (s.kind === 'info' ? ' info' : '') + '">' + (s.kind === 'info' ? 'i' : '!') + '</span>' : '<input type="checkbox"' + (s.on ? ' checked' : '') + '>') +
      '<div><div class="t">' + esc(s.title) + '</div><div class="d">' + esc(s.detail) + '</div></div>';
    if (!warn) d.querySelector('input').onchange = e => { s.on = e.target.checked; if (onToggle) onToggle(s.on); };
    return d;
  }

  // ---------- konfirmasi ----------
  function confirmDialog(title, html, infoOnly) {
    return new Promise(res => {
      $('modalTitle').innerHTML = title; $('modalBody').innerHTML = html; $('modal').classList.remove('hidden');
      $('modalNo').classList.toggle('hidden', !!infoOnly); $('modalYes').textContent = infoOnly ? 'Oke' : 'Ya, lanjut';
      const done = v => { $('modal').classList.add('hidden'); res(v); };
      $('modalYes').onclick = () => done(true); $('modalNo').onclick = () => done(false);
    });
  }

  // ---------- terapkan ----------
  function stamp() { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); }
  function basePlan() {
    // tanpa analisis: efek track default + rantai referensi apa adanya
    const trackFx = [], mic = [];
    S.types.forEach((t, i) => {
      if (t !== 'mic') return; mic.push(i);
      if (S.info.tracks[i].trackFx.length) return;
      trackFx.push({ index: i, effects: [{ name: 'Parametric Equalizer', slot: 0, params: {} }, { name: 'Multiband Compressor', slot: 1, params: {} }] });
    });
    return { trackFx, micIndices: mic, submixParams: {}, limiterParams: null, tech: ['tanpa analisis'] };
  }

  async function apply() {
    if (!inCep) return log('Panel ini harus dibuka di Premiere Pro.');
    busy(true);
    try {
      const fresh = await evalHost('afxGetInfo()');
      if (fresh.sequenceID !== S.info.sequenceID) throw new Error('Sequence aktif sudah berganti. Klik Muat ulang dulu.');
      if (fresh.tracks.length !== S.info.tracks.length) throw new Error('Jumlah track berubah sejak dimuat. Klik Muat ulang dulu.');
      S.info = fresh;
      const plan = S.adv ? E.advise.buildPlan(S.adv, S.types, manualFor(fresh.sequenceID), fresh) : basePlan();
      if (!plan.clipFx) plan.clipFx = manualOnlyFx(fresh);
      const A = i => 'A' + (i + 1), list = arr => arr.map(A).join(', ');
      const fresh_ = plan.trackFx.filter(p => p.effects.length && !p.replace).map(p => p.index);
      const repl = plan.trackFx.filter(p => p.effects.length && p.replace).map(p => p.index);
      const strip = plan.trackFx.filter(p => p.stripClip).map(p => p.index);
      const kept = plan.micIndices.filter(i => fresh.tracks[i].trackFx.length && !repl.includes(i));
      const ok = await confirmDialog('Terapkan ke "' + esc(fresh.sequence) + '"?',
        '<ul>' +
        (fresh_.length ? '<li>Setelan suara baru di <b>' + list(fresh_) + '</b></li>' : '') +
        (repl.length ? '<li>Setelan lama diganti di <b>' + list(repl) + '</b></li>' : '') +
        (kept.length ? '<li>Setelan lama dibiarkan di ' + list(kept) + '</li>' : '') +
        (strip.length ? '<li>Efek klip lama dilepas di <b>' + list(strip) + '</b></li>' : '') +
        (plan.clipFx.some(c => c.params) ? '<li>' + plan.clipFx.filter(c => c.params).length + ' klip yang beda sendiri dirapikan</li>' : '') +
        '<li>Suara mic digabung &amp; dirapikan: <b>' + list(plan.micIndices) + '</b></li>' +
        '<li>Pengaman suara pecah dipasang' + (plan.boost ? ', volume akhir dinaikkan' : '') + '</li>' +
        '</ul><p class="muted small">Project ditutup sebentar lalu dibuka lagi. Backup dibuat dulu.</p>');
      if (!ok) { busy(false); return; }
      $('log').textContent = '';
      const techLog = ['AudioFX v' + VERSION + ' — ' + new Date().toString(), 'sequence: ' + fresh.sequence, 'plan: ' + JSON.stringify({ micIndices: plan.micIndices, submixChain: plan.submixChain, limiterParams: plan.limiterParams }), ...plan.tech];
      log('▶ ' + fresh.sequence);

      // 1) efek track & klip via QE
      if (plan.trackFx.length) {
        progress(0.1, 'Memasang setelan track…');
        const r = await evalHost('afxApplyTrackFx(' + q(JSON.stringify(plan.trackFx)) + ',' + q(fresh.sequenceID) + ')');
        r.log.forEach(l => log('  ' + l));
        techLog.push(...(r.tech || []));
      }
      // 1b) koreksi per bagian (EQ di klip; tersimpan langsung)
      if (plan.clipFx.length) {
        progress(0.2, 'Merapikan ' + plan.clipFx.length + ' klip…'); await tick();
        const r = await setClipEq(plan.clipFx, fresh.sequenceID, f => progress(0.2 + 0.1 * f, 'Merapikan klip…'));
        if (r.set) log('  ' + r.set + ' klip dirapikan'); if (r.removed) log('  ' + r.removed + ' koreksi klip dilepas'); if (r.miss) log('  ⚠ ' + r.miss + ' klip tidak ketemu (timeline berubah?)');
        techLog.push('clipFx: ' + JSON.stringify(r));
      }
      // 2) simpan (project tetap terbuka)
      progress(0.3, 'Menyimpan project…');
      const sv = await evalHost('afxSave()');
      const pp = sv.path;
      // 3) backup + injeksi ke file sementara, selagi project masih terbuka
      progress(0.45, 'Membuat backup…');
      const bdir = path.join(path.dirname(pp), 'AudioFX Backup');
      if (!fs.existsSync(bdir)) fs.mkdirSync(bdir);
      const bpath = path.join(bdir, path.basename(pp, '.prproj') + ' ' + stamp() + '.prproj');
      fs.copyFileSync(pp, bpath);
      log('  Backup dibuat');
      techLog.push('backup: ' + bpath);
      progress(0.55, 'Membaca project…'); await tick();
      const xml = zlib.gunzipSync(fs.readFileSync(pp)).toString('utf8');
      progress(0.7, 'Menyiapkan gabungan suara mic…'); await tick();
      const res = E.inject(xml, E.templates, { sequenceId: fresh.sequenceID, micIndices: plan.micIndices, submixParams: plan.submixParams, submixChain: plan.submixChain, limiterParams: plan.limiterParams, trackFxValues: plan.trackFx.filter(p => p.effects.length).map(p => ({ index: p.index, effects: p.effects })), trimTrackFx: plan.trackFx.filter(p => p.replace && p.effects.length).map(p => ({ index: p.index, keep: p.effects.length })) });
      res.report.forEach(l => log('  ' + l));
      try { fs.writeFileSync(bpath.replace(/\.prproj$/, '.log.txt'), techLog.concat(res.report).join('\n'), 'utf8'); } catch (e) { /* abaikan */ }
      progress(0.85, 'Menulis file sementara…'); await tick();
      const tmp = pp + '.audiofx-tmp';
      fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(res.xml, 'utf8')));
      zlib.gunzipSync(fs.readFileSync(tmp)); // pastikan bisa dibaca
      // 4) tutup → tukar → buka lagi, dikerjakan ExtendScript (panel ikut tertutup sementara)
      progress(0.95, 'Menutup & membuka lagi project…');
      log('  Membuka ulang project…');
      store.set('pendingApplied', appliedRecord(fresh, plan));
      store.set('pendingLog', $('log').textContent);
      evalHost('afxSwapAndReopen(' + q(pp) + ',' + q(tmp) + ',' + q(fresh.sequenceID) + ',' + q(STATUS_FILE) + ',' + q($('log').textContent) + ')')
        .then(r => { if (r.ok) saveApplied(); store.set('pendingLog', null); try { fs.unlinkSync(STATUS_FILE); } catch (e) { /* sudah dibaca */ } r.log.filter(l => !/^File project/.test(l)).forEach(l => log('  ' + l)); log(r.ok ? '✔ Selesai. Cek Audio Track Mixer.' : '⚠ Ada masalah. Backup ada di folder AudioFX Backup.'); progress(null); S.info = null; loadInfo(); })
        .catch(e => { log('✖ ' + e.message); progress(null); busy(false); });
      return;
    } catch (e) {
      progress(null);
      log('✖ ' + e.message);
    }
    busy(false);
  }

  // ---------- koreksi per bagian ----------
  // dikirim per 20 klip supaya panel tetap hidup & ada progres
  async function setClipEq(list, seqId, onProg) {
    const tot = { set: 0, removed: 0, miss: 0 };
    for (let i = 0; i < list.length; i += 20) {
      const part = list.slice(i, i + 20).map(c => ({ track: c.track, idx: c.idx, start: c.start, params: c.params }));
      const r = await evalHost('afxSetClipEq(' + q(JSON.stringify(part)) + ',' + q(seqId) + ')');
      tot.set += r.set; tot.removed += r.removed; tot.miss += r.miss;
      if (onProg) onProg(Math.min(1, (i + 20) / list.length));
    }
    return tot;
  }
  const partKey = (t, start) => t + ':' + start.toFixed(2);
  function manualFor(seq) { return (store.get('manual', {}) || {})[seq] || {}; }
  function saveManual(seq, m) { const all = store.get('manual', {}) || {}; all[seq] = m; store.set('manual', all); }
  // tanpa analisis: hanya koreksi manual
  function manualOnlyFx(info) {
    const man = manualFor(info.sequenceID);
    return Object.keys(man).map(k => { const [t, st] = k.split(':'); const fx = E.advise.partFx(null, man[k]); return { track: +t, idx: man[k].idx, start: +st, params: E.advise.clipEqParams(fx), fx }; });
  }
  function autoFix(track, start) {
    const pt = S.adv && S.adv.perTrack.find(p => p.index === track);
    if (!pt || !pt.plan || !pt.plan.parts) return null;
    const on = pt.sugg.find(s => s.id === 'parts'); if (!on || !on.on) return null;
    const f = pt.plan.parts.fixes.find(x => Math.abs(x.start - start) < 0.02);
    return f ? f.fx : null;
  }
  function describeFx(fx) {
    if (!fx) return 'tidak ada';
    const o = [];
    if (fx.pres > 0) o.push('dibuat lebih jernih'); if (fx.pres < 0) o.push('ketajaman dikurangi');
    if (fx.body < 0) o.push('bass dikurangi'); if (fx.body > 0) o.push('bass ditambah');
    if (fx.gain > 0) o.push('volume dinaikkan'); if (fx.gain < 0) o.push('volume diturunkan');
    return o.length ? o.join(', ') : 'tidak ada';
  }
  const PART = { clips: [], seq: null, sl: null };
  function renderPart() {
    const box = $('partSliders'); box.innerHTML = '';
    const cs = PART.clips;
    $('partBody').classList.toggle('hidden', !cs.length);
    if (!cs.length) return;
    const man = manualFor(PART.seq), m0 = man[partKey(cs[0].track, cs[0].start)] || {};
    const autos = cs.map(c => autoFix(c.track, c.start)).filter(Boolean);
    const span = Math.min(...cs.map(c => c.start)), end = Math.max(...cs.map(c => c.end));
    const tracks = [...new Set(cs.map(c => 'A' + (c.track + 1)))].join(', ');
    $('partInfo').innerHTML = '<b>' + cs.length + ' klip</b> di ' + esc(tracks) + ' · ' + tc(span) + '–' + tc(end) +
      '<br>Koreksi otomatis: ' + esc(autos.length ? describeFx(autos[0]) + (autos.length < cs.length ? ' (sebagian klip)' : '') : 'tidak ada') + '.' +
      '<br><span class="muted">Geseran di bawah ditambahkan di atas koreksi otomatis.</span>';
    PART.sl = {
      pres: { title: 'Kejelasan', min: -6, max: 6, step: 1, value: m0.pres || 0, def: 0, left: 'Lembut', right: 'Jernih', detail: 'Geser ke Jernih kalau bagian ini terdengar mendem.' },
      body: { title: 'Bass', min: -6, max: 6, step: 1, value: m0.body || 0, def: 0, left: 'Tipis', right: 'Tebal', detail: 'Kurangi kalau terdengar bindeng/ngebas, tambah kalau terlalu tipis.' },
      gain: { title: 'Volume', min: -6, max: 6, step: 0.5, value: m0.gain || 0, def: 0, unit: ' dB', detail: 'Naikkan/turunkan volume bagian ini saja.' },
    };
    Object.values(PART.sl).forEach(s => box.appendChild(sliderEl(s)));
  }
  const tc = s => { s = Math.max(0, s); const m = Math.floor(s / 60); return m + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };
  // pilihan di timeline dibaca otomatis tiap detik; kartu hanya digambar ulang kalau pilihannya berubah
  const NOT_DIALOG = { sfx: 1, music: 1 };
  let partSig = null;
  async function getPart() {
    if (S.busy || PART.applying || !inCep || document.hidden) return;
    let r; try { r = await evalHost('afxGetSelection()'); } catch (e) { return; }
    const sig = r.sequenceID + '|' + r.clips.map(c => c.track + ':' + c.start.toFixed(2)).join(',');
    if (sig === partSig) return;
    partSig = sig;
    if (S.info && r.sequenceID !== S.info.sequenceID) { PART.clips = []; renderPart(); $('partInfo').textContent = 'Sequence aktif berbeda. Klik Muat ulang dulu.'; return; }
    const ok = c => !NOT_DIALOG[S.types[c.track]];
    PART.seq = r.sequenceID; PART.clips = r.clips.filter(ok);
    renderPart();
    if (!PART.clips.length) $('partInfo').textContent = r.clips.length ? 'Klip yang dipilih ada di track SFX/musik. Pilih klip dialog.' : PART_HINT;
  }
  const PART_HINT = 'Ada bagian yang suaranya masih kurang pas? Pilih klipnya di timeline (Shift untuk beberapa); pengaturannya muncul di sini otomatis.';
  setInterval(getPart, 1000);
  async function applyPart(reset) {
    if (!PART.clips.length) return;
    const man = manualFor(PART.seq), list = [];
    for (const c of PART.clips) {
      const k = partKey(c.track, c.start);
      const m = reset ? null : { idx: c.idx, pres: PART.sl.pres.value, body: PART.sl.body.value, gain: PART.sl.gain.value };
      if (m && (m.pres || m.body || m.gain)) man[k] = m; else delete man[k];
      const fx = E.advise.partFx(autoFix(c.track, c.start), man[k]);
      const empty = !(fx.pres || fx.body || fx.air || fx.gain);
      list.push({ track: c.track, idx: c.idx, start: c.start, params: empty ? null : E.advise.clipEqParams(fx) });
    }
    try {
      PART.applying = true; busy(true); $('partApply').disabled = $('partReset').disabled = true;
      const r = await setClipEq(list, PART.seq);
      saveManual(PART.seq, man);
      if (reset) renderPart();
      $('partInfo').innerHTML += '<br><b>✔ ' + (reset ? 'Dikembalikan' : 'Diterapkan') + ' ke ' + (r.set + r.removed) + ' klip.</b> Langsung terdengar; simpan project seperti biasa.' + (r.miss ? ' ⚠ ' + r.miss + ' klip tidak ketemu.' : '');
    } catch (e) { $('partInfo').textContent = e.message; }
    $('partApply').disabled = $('partReset').disabled = false; PART.applying = false; busy(false);
  }
  $('partApply').onclick = () => applyPart(false);
  $('partReset').onclick = () => applyPart(true);

  $('reloadBtn').onclick = loadInfo;
  $('analyzeBtn').onclick = runAnalysis;
  $('applyBtn').onclick = apply;

  // Hasil dari afxSwapAndReopen ditulis ke file status; panel bisa dimuat sebelum file itu ada
  // (mis. Premiere menahan dialog Link Media), jadi tunggu sampai ~5 menit selama ada log tertunda.
  // ---------- simpan hasil analisis (supaya pengaturan tetap ada setelah project dibuka ulang) ----------
  const cacheFile = seq => path.join(nreq('os').tmpdir(), 'audiofx-analisis-' + String(seq).replace(/[^\w-]/g, '') + '.json');
  function saveAnalysisCache() {
    try { fs.writeFileSync(cacheFile(S.info.sequenceID), JSON.stringify({ time: Date.now(), version: VERSION, analysis: S.analysis, types: S.types })); } catch (e) { /* abaikan */ }
  }
  function applySavedSliders() {
    const rec = appliedFor(S.info.sequenceID);
    if (rec && S.adv) S.adv.perTrack.forEach(pt => { const r = rec.tracks && rec.tracks[pt.index]; if (!r) return; pt.sugg.forEach(x => { if (x.id === 'amount' && r.amount != null) x.value = r.amount; if (x.id === 'color' && r.color != null) x.value = r.color; }); });
  }
  function restoreAnalysisCache() {
    if (!E.advise || !nreq) return;
    try {
      const f = cacheFile(S.info.sequenceID); if (!fs.existsSync(f)) return;
      const c = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (Date.now() - c.time > 14 * 864e5 || c.version !== VERSION || !c.analysis || c.analysis.tracks.length !== S.info.tracks.length) return;
      S.analysis = c.analysis; S.types = c.types;
      S.adv = E.advise.advise(S.analysis, S.info, S.types);
      applySavedSliders();
    } catch (e) { /* analisis ulang saja */ }
  }

  // ---------- catatan "sudah diterapkan" per sequence ----------
  function appliedRecord(info, plan) {
    const tracks = {};
    (S.adv ? S.adv.perTrack : []).forEach((pt, i) => {
      if (S.types[i] !== 'mic') return;
      const v = id => { const x = pt.sugg.find(y => y.id === id); return x ? x.value : null; };
      tracks[pt.index] = { amount: v('amount'), color: v('color'), items: pt.sugg.filter(x => x.on && !x.kind && x.id !== 'replace').map(x => x.title.replace(/ \(.*\)$/, '')) };
    });
    return { seq: info.sequenceID, name: info.sequence, time: Date.now(), version: VERSION, mics: plan.micIndices, tracks, global: S.adv ? S.adv.global.filter(x => x.on && x.kind !== 'info').map(x => x.title.replace(/ \(.*\)$/, '')) : [] };
  }
  function saveApplied() {
    const rec = store.get('pendingApplied', null); if (!rec) return;
    const all = store.get('applied', {}); all[rec.seq] = rec; store.set('applied', all); store.set('pendingApplied', null);
  }
  function appliedFor(seqId) { return (store.get('applied', {}) || {})[seqId] || null; }
  function appliedHtml(rec) {
    const d = new Date(rec.time), p = n => String(n).padStart(2, '0');
    const when = p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    return '<b>Sudah diterapkan ' + when + '</b> ke ' + rec.mics.map(i => 'A' + (i + 1)).join(', ') + '.';
  }
  function showLastRun() {
    if (!STATUS_FILE) return;
    const pending = store.get('pendingLog', null);
    let tries = 0;
    const look = () => {
      try {
        if (fs.existsSync(STATUS_FILE)) {
          const st = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
          fs.unlinkSync(STATUS_FILE);
          store.set('pendingLog', null);
          if (Date.now() - st.time > 15 * 60 * 1000) return;
          $('log').textContent = st.prevLog || pending || '';
          st.log.filter(l => !/^File project/.test(l)).forEach(l => log('  ' + l));
          log(st.ok ? '✔ Selesai. Cek Audio Track Mixer.' : '⚠ Ada masalah. Backup ada di folder AudioFX Backup.');
          if (st.ok) { saveApplied(); render(); }
          return;
        }
      } catch (e) { /* abaikan */ }
      if (pending && ++tries < 150) setTimeout(look, 2000);
      else if (pending) store.set('pendingLog', null);
    };
    look();
  }

  // ---------- update dari GitHub ----------
  let UPD = null;
  async function checkUpdate(manual) {
    if (!E.updater) return;
    const btn = $('updBtn');
    btn.classList.add('spin');
    try {
      UPD = await E.updater.check(extDir);
      $('updDot').classList.toggle('hidden', !UPD.newer);
      btn.title = !UPD.configured ? 'Update belum diatur' : UPD.newer ? 'Update tersedia: v' + UPD.remote : 'Sudah versi terbaru (v' + UPD.local + ')';
      if (manual) {
        if (!UPD.configured) await confirmDialog('Update belum diatur', '<p>Alamat GitHub belum diisi di file <b>update.json</b> panel ini.</p>', true);
        else if (!UPD.newer) await confirmDialog('Sudah versi terbaru', '<p>AudioFX v' + esc(UPD.local) + ' adalah versi terbaru.</p>', true);
        else if (await confirmDialog('Update ke v' + esc(UPD.remote) + '?', '<p>Versi sekarang v' + esc(UPD.local) + '. Panel akan dimuat ulang setelah update. Project tidak disentuh.</p>')) await runUpdate();
      }
    } catch (e) { btn.title = 'Gagal cek update'; if (manual) await confirmDialog('Gagal cek update', '<p>' + esc(e.message) + '</p>', true); }
    btn.classList.remove('spin');
  }
  async function runUpdate() {
    busy(true); $('updBtn').classList.add('spin');
    try {
      await E.updater.install(extDir, UPD, t => progress(0.5, t));
      progress(1, 'Memuat ulang panel…');
      await reloadHost();
      setTimeout(() => location.reload(), 400);
    } catch (e) { progress(null); log('✖ Update gagal: ' + e.message); busy(false); $('updBtn').classList.remove('spin'); }
  }
  function reloadHost() {
    return new Promise(r => { if (!window.__adobe_cep__) return r(); window.__adobe_cep__.evalScript('$.evalFile(' + JSON.stringify(extDir + '/jsx/host.jsx') + ')', () => r()); });
  }
  $('updBtn').onclick = () => { if (!S.busy) checkUpdate(true); };

  if (inCep) { reloadHost().then(() => { showLastRun(); loadInfo(); }); setTimeout(() => checkUpdate(false), 1500); }
  else { $('seqName').textContent = 'Pratinjau (di luar Premiere)'; $('trackList').innerHTML = '<p class="muted small">Buka panel ini di Premiere Pro: Window → Extensions → AudioFX.</p>'; busy(false); $('applyBtn').disabled = true; }
})();
