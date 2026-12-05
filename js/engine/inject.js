// Injeksi submix Dialog + routing + Hard Limiter ke XML .prproj (Premiere 26.5).
// inject(xml, templates, opts) -> { xml, report, mode }
// opts: { sequenceId|sequenceName, micIndices:[0-based], submixParams:{ denoise:{Amount}, peq:{...}, multiband:{...} } (nilai 0–1),
//         limiterParams:{ 'Maximum Amplitude', 'Input Boost', ... }|null, limiter:false, trimTrackFx:[{index, keep}] }
// Kalau sequence sudah punya submix, submix pertama dipakai ulang ("mode perbarui"):
// routing semua track disusun ulang, DeNoise & batas Hard Limiter disetel ulang.
const crypto = require('crypto');
const { unit } = require('./calib.js');
const { Doc, TplSource, tag, allRefs, cloneObjects, setParamXml, uuid, MATCH } = require('./prxml.js');

function applyParamOverrides(objects, overrides) {
  if (!overrides) return objects;
  const left = new Set(Object.keys(overrides));
  const out = objects.map(s => {
    if (!/^\s*<AudioComponentParam /.test(s)) return s;
    const name = tag(s, 'Name');
    if (name in overrides) {
      left.delete(name);
      if (!/<CurrentValue>/.test(s)) s = s.replace(/(\n\t\t<Name>)/, '\n\t\t<CurrentValue>0</CurrentValue>$1');
      return setParamXml(s, overrides[name]);
    }
    return s;
  });
  if (left.size) throw new Error('parameter tidak ditemukan di templat: ' + [...left].join(', '));
  return out;
}
// Nilai parameter di templat (nilai referensi)
function tplValues(f) {
  const v = {};
  for (const s of Object.values(f.objects)) if (/^\s*<AudioComponentParam /.test(s)) { const n = tag(s, 'Name'), c = tag(s, 'CurrentValue'); if (n && c !== null) v[n] = +c; }
  return v;
}
const setComponentId = (s, n) => s.replace(/(<\/Params>\s*<ID>)\d+(<\/ID>)/, '$1' + n + '$2');
const reindex = (inner, el) => { let i = 0; return inner.replace(new RegExp('<' + el + ' Index="\\d+"', 'g'), () => '<' + el + ' Index="' + (i++) + '"'); };
const setComponents = (chain, ids) => chain.replace(/(<Components Version="1">\n)[\s\S]*?(\t\t\t<\/Components>)/,
  (a, p, q) => p + ids.map((r, i) => '\t\t\t\t<Component Index="' + i + '" ObjectRef="' + r + '"/>\n').join('') + q);
const setSources = (inlet, uids) => inlet.replace(/(<Sources Version="1">\n)[\s\S]*?(\t\t<\/Sources>)/,
  (a, p, q) => p + uids.map((u, i) => '\t\t\t<Source Index="' + i + '" ObjectURef="' + u + '"/>\n').join('') + q);
const sourcesOf = inlet => [...inlet.matchAll(/<Source Index="\d+" Object(?:URef|Ref)="([^"]+)"\/>/g)].map(m => m[1]);
const mixTrackId = s => +/<Track Version="\d+">[\s\S]*?<ID>(\d+)<\/ID>/.exec(s)[1];
const componentsOf = chain => [...chain.matchAll(/<Component Index="\d+" ObjectRef="([^"]+)"\/>/g)].map(m => m[1]);

// Atur <Assign> di AudioTrack. target null = ke Master (tag dihapus).
function withAssign(t, target) {
  const a = t.indexOf('<AudioTrack Version'), b = t.indexOf('</AudioTrack>', a);
  let at = t.slice(a, b).replace(/\n\t\t\t<Assign>\d+<\/Assign>/, '');
  if (target != null) {
    at = at.replace(/(\n\t\t\t<ID>[0-9a-f-]{36}<\/ID>)/, '$1\n\t\t\t<Assign>' + target + '</Assign>');
    if (!at.includes('<Assign>' + target + '</Assign>')) throw new Error('gagal mengatur routing track');
  }
  return t.slice(0, a) + at + t.slice(b);
}
const assignOf = t => {
  const a = t.indexOf('<AudioTrack Version'), b = t.indexOf('</AudioTrack>', a);
  const m = /\n\t\t\t<Assign>(\d+)<\/Assign>/.exec(t.slice(a, b));
  return m ? +m[1] : null;
};

// Ubah nilai parameter (berdasarkan nama) pada sebuah filter yang sudah ada di dokumen
function setFilterParams(doc, compId, values, changes) {
  const comp = changes.get(compId) || doc.get(compId);
  const refs = [...comp.matchAll(/<Param Index="\d+" ObjectRef="(\d+)"\/>/g)].map(m => m[1]);
  const left = new Set(Object.keys(values));
  for (const r of refs) {
    const p = changes.get(r) || doc.get(r);
    const n = tag(p, 'Name');
    if (n in values) { changes.set(r, setParamXml(/<CurrentValue>/.test(p) ? p : p.replace(/(\n\t\t<Name>)/, '\n\t\t<CurrentValue>0</CurrentValue>$1'), values[n])); left.delete(n); }
  }
  return [...left];
}
const findFilter = (doc, ids, match) => ids.find(r => doc.tagOf(r) === 'AudioFilterComponent' && tag(doc.get(r), 'FilterMatchName') === match);


// ---------- blok data internal efek (OpaqueData)
// Untuk DeNoise & Hard Limiter, Premiere memakai nilai di blok ini, bukan di AudioComponentParam.
// BinaryHash = 12 byte unik + panjang blok + 12 (hex). Premiere tidak memeriksa isi hash, cukup unik.
const OPQ = /<OpaqueData Encoding="base64" BinaryHash="([^"]+)"(?:\/>|>([^<]*)<\/OpaqueData>)/;
function blobHash(len) { const h = crypto.randomBytes(12).toString('hex'); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20, 24) + (len + 12).toString(16).padStart(8, '0'); }
function readBlob(compStr, fullText) {
  const m = OPQ.exec(compStr); if (!m) return null;
  if (m[2]) return Buffer.from(m[2], 'base64');
  const k = fullText.indexOf('BinaryHash="' + m[1] + '">'); if (k < 0) return null;
  const a = fullText.indexOf('>', k) + 1, b = fullText.indexOf('<', a);
  return Buffer.from(fullText.slice(a, b), 'base64');
}
const writeBlob = (compStr, buf) => compStr.replace(OPQ, '<OpaqueData Encoding="base64" BinaryHash="' + blobHash(buf.length) + '">' + buf.toString('base64') + '</OpaqueData>');
// Nilai di blok = parameter ke-(i+1) dalam urutan <Param Index>. Dua format:
//  - biner ' nafetS' (DeNoise: 0–1; Multiband Compressor: satuan asli), float32 LE mulai offset 12
//  - XML prop.map dengan ParamList berisi nilai ternormalisasi (PEQ, Dynamics, Hard Limiter)
const FXNAME = { peq: 'Parametric Equalizer', multiband: 'Multiband Compressor', denoise: 'DeNoise', limiter: 'Hard Limiter', dynamics: 'Dynamics Processing', deesser: 'DeEsser', dehummer: 'DeHummer' };
const KEYOF = Object.fromEntries(Object.entries(FXNAME).map(([k, v]) => [v, k]));
const NAMES = {};
function paramNames(T, key) {
  if (NAMES[key]) return NAMES[key];
  const f = T.filters[key], root = f.objects[f.rootId];
  return (NAMES[key] = [...root.matchAll(/<Param Index="\d+" ObjectRef="(\d+)"/g)].map(m => tag(f.objects[m[1]], 'Name')));
}
// nama parameter langsung dari filter di dokumen (untuk efek yang tidak ada di templat)
const docNames = (doc, compStr, changes) => [...compStr.matchAll(/<Param Index="\d+" ObjectRef="(\d+)"\/>/g)].map(m => tag((changes && changes.get(m[1])) || doc.get(m[1]), 'Name'));
function patchValues(T, key, compStr, fullText, vals, names) {
  const buf = readBlob(compStr, fullText); if (!buf) return null;
  names = names || paramNames(T, key);
  const idx = n => names.indexOf(n) - 1;
  let nb;
  if (buf.length >= 16 && buf.slice(1, 8).toString('latin1') === ' nafetS') {
    // biner: DeNoise 0–1, efek lain (Multiband, DeEsser, DeHummer) satuan asli
    nb = Buffer.from(buf); const cnt = buf.readUInt32LE(8);
    for (const [n, v] of Object.entries(vals)) {
      const i = idx(n); if (i < 0 || i >= cnt || 16 + 4 * i > buf.length) return null;
      nb.writeFloatLE(key === 'denoise' ? v : unit(FXNAME[key], n, v), 12 + 4 * i);
    }
  } else {
    const t = buf.toString('latin1');
    const r = /(<key>ParamList<\/key>\s*<array>\s*<array\.type><float\/><\/array\.type>)([\s\S]*?)(<\/array>)/, m = r.exec(t);
    if (!m) return null;
    const fl = m[2].match(/<float>[^<]*<\/float>/g) || [];
    for (const [n, v] of Object.entries(vals)) { const i = idx(n); if (i < 0 || i >= fl.length) return null; fl[i] = '<float>' + (+(+v).toFixed(8)) + '</float>'; }
    let k = 0;
    nb = Buffer.from(t.replace(r, (a, p, body, q) => p + body.replace(/<float>[^<]*<\/float>/g, () => fl[k++]) + q), 'latin1');
  }
  return writeBlob(compStr, nb);
}

function inject(xml, T, opts) {
  const doc = new Doc(xml);
  const report = [];
  const ctx = { next: doc.maxObjectId() + 1 };
  const newObjs = [];
  const changes = new Map();
  const iOf = id => newObjs.findIndex(s => s.includes('ObjectID="' + id + '"'));

  const seqId = opts.sequenceId ? doc.findSequenceById(opts.sequenceId) : doc.findSequence(opts.sequenceName);
  const agId = doc.audioGroupOf(seqId);
  let ag = doc.get(agId);
  const trackUids = [...tag(ag, 'Tracks').matchAll(/<Track Index="\d+" ObjectURef="([^"]+)"/g)].map(m => m[1]);
  const masterId = /<MasterTrack ObjectRef="(\d+)"/.exec(ag)[1];
  const micUids = opts.micIndices.map(i => { if (!trackUids[i]) throw new Error('track A' + (i + 1) + ' tidak ada di file'); return trackUids[i]; });
  if (!micUids.length) throw new Error('tidak ada track Mic yang dipilih');
  const micSet = new Set(micUids);
  const subRefs = [...ag.matchAll(/<SubMixTrack Index="\d+" ObjectRef="(\d+)"\/>/g)].map(m => m[1]);
  const master = doc.get(masterId);
  const mInletId = /<Inlet ObjectRef="(\d+)"/.exec(master)[1];
  let mInl = doc.get(mInletId);
  const refDenoise = tplValues(T.filters.denoise).Amount;
  const wantDenoise = opts.submixParams && opts.submixParams.denoise && opts.submixParams.denoise.Amount != null ? opts.submixParams.denoise.Amount : refDenoise;
  // nilai submix per efek (ternormalisasi); DeNoise selalu disetel
  const subVals = key => {
    const v = Object.assign({}, opts.submixParams && opts.submixParams[key] || {});
    if (key === 'denoise') v.Amount = wantDenoise;
    return Object.keys(v).length ? v : null;
  };
  let subId, subTrackId, mode;

  if (!subRefs.length) {
    // ---------- submix baru dari templat
    mode = 'baru';
    subTrackId = +tag(ag, 'NextTrackID');
    const sub = cloneObjects({ rootId: T.submix.rootId, order: Object.keys(T.submix.objects), objects: T.submix.objects }, ctx);
    newObjs.push(...sub.objects);
    subId = sub.root;
    let subStr = newObjs[iOf(subId)];
    subStr = subStr.replace(/(<Panner ObjectRef="\d+"\/>\s*<ID>)[^<]+(<\/ID>)/, '$1' + uuid() + '$2');
    subStr = subStr.replace(/(<Track Version="4">[\s\S]*?<ID>)\d+(<\/ID>)/, '$1' + subTrackId + '$2');
    newObjs[iOf(subId)] = subStr;
    void TplSource;

    const fxIds = (opts.submixChain || T.submixOrder || ['dynamics', 'multiband', 'peq', 'denoise']).map((key, i) => {
      const f = T.filters[key];
      const c = cloneObjects({ rootId: f.rootId, order: Object.keys(f.objects), objects: f.objects }, ctx);
      const vals = subVals(key);
      const objs = applyParamOverrides(c.objects, vals);
      objs[0] = setComponentId(objs[0], 3 + i);
      if (vals) { const pb = patchValues(T, key, objs[0], '', vals); if (!pb) throw new Error('blok ' + key + ' di templat tidak dikenali'); objs[0] = pb; }
      newObjs.push(...objs);
      return c.root;
    });
    const chainId = /<Components ObjectRef="(\d+)"/.exec(subStr)[1];
    const chainStr = newObjs[iOf(chainId)];
    newObjs[iOf(chainId)] = setComponents(chainStr, [...fxIds, ...componentsOf(chainStr)]);
    const subInletId = /<Inlet ObjectRef="(\d+)"/.exec(subStr)[1];
    newObjs[iOf(subInletId)] = setSources(newObjs[iOf(subInletId)], micUids);
    ag = ag.replace(/(<MasterTrack ObjectRef="\d+"\/>\n)/, '$1\t\t<SubMixTracks Version="1">\n\t\t\t<SubMixTrack Index="0" ObjectRef="' + subId + '"/>\n\t\t</SubMixTracks>\n');
    ag = ag.replace(/<NextTrackID>\d+<\/NextTrackID>/, '<NextTrackID>' + (subTrackId + 1) + '</NextTrackID>');
    changes.set(agId, ag);
    report.push('Gabungan suara mic dibuat');
    for (const u of micUids) changes.set(u, withAssign(doc.get(u), subTrackId));
    for (const u of micUids) mInl = mInl.replace(new RegExp('\\t\\t\\t<Source Index="\\d+" ObjectURef="' + u + '"/>\\n'), '');
    mInl = mInl.replace(/(\t\t<\/Sources>)/, '\t\t\t<Source Index="0" ObjectRef="' + subId + '"/>\n$1');
  } else {
    // ---------- perbarui submix yang sudah ada
    mode = 'perbarui';
    subId = subRefs[0];
    const subStr = doc.get(subId);
    subTrackId = mixTrackId(subStr);
    const otherSubs = subRefs.slice(1).map(r => ({ id: r, tid: mixTrackId(doc.get(r)), inlet: /<Inlet ObjectRef="(\d+)"/.exec(doc.get(r))[1] }));
    const subInletId = /<Inlet ObjectRef="(\d+)"/.exec(subStr)[1];
    const before = sourcesOf(doc.get(subInletId));
    let moved = 0, back = 0;
    for (const u of trackUids) {
      const t = doc.get(u), cur = assignOf(t);
      if (micSet.has(u)) { if (cur !== subTrackId) moved++; changes.set(u, withAssign(t, subTrackId)); }
      else if (cur === subTrackId || before.includes(u)) { back++; changes.set(u, withAssign(t, null)); }
    }
    changes.set(subInletId, setSources(doc.get(subInletId), micUids));
    // mic yang tadinya ke submix lain dilepas dari sana
    for (const o of otherSubs) {
      const inl = doc.get(o.inlet), src = sourcesOf(inl);
      if (src.some(u => micSet.has(u))) changes.set(o.inlet, setSources(inl, src.filter(u => !micSet.has(u))));
    }
    const msrc = sourcesOf(mInl);
    for (const u of micUids) mInl = mInl.replace(new RegExp('\\t\\t\\t<Source Index="\\d+" ObjectURef="' + u + '"/>\\n'), '');
    const backUids = trackUids.filter(u => !micSet.has(u) && (assignOf(doc.get(u)) === subTrackId || before.includes(u)) && !msrc.includes(u));
    for (const u of backUids) mInl = mInl.replace(/(\t\t<\/Sources>)/, '\t\t\t<Source Index="0" ObjectURef="' + u + '"/>\n$1');
    if (!msrc.includes(subId)) mInl = mInl.replace(/(\t\t<\/Sources>)/, '\t\t\t<Source Index="0" ObjectRef="' + subId + '"/>\n$1');
    report.push('Gabungan suara mic diperbarui' + (moved ? '; ' + moved + ' track ditambahkan' : '') + (back ? '; ' + back + ' track dikeluarkan' : ''));
    // setel ulang efek submix (DeNoise, EQ, kompresor, dll.) — nilai efektif ada di blok internal
    const chainId = /<Components ObjectRef="(\d+)"/.exec(subStr)[1];
    const subComps = componentsOf(doc.get(chainId));
    let okN = 0, bad = [];
    for (const key of Object.keys(MATCH)) {
      if (key === 'limiter') continue;
      const vals = subVals(key); if (!vals) continue;
      const fid = findFilter(doc, subComps, MATCH[key]);
      if (!fid) { if (key === 'denoise') report.push('Pembersih noise tidak ditemukan di gabungan suara'); continue; }
      setFilterParams(doc, fid, vals, changes);
      const pb = patchValues(T, key, changes.get(fid) || doc.get(fid), doc.x, vals);
      if (pb) { changes.set(fid, pb); okN++; } else bad.push(key);
    }
    // efek yang dibutuhkan tapi belum ada di submix -> ditambahkan sesudah efek yang sudah ada
    const missing = (opts.submixChain || []).filter(key => !findFilter(doc, subComps, MATCH[key]));
    if (missing.length) {
      const cidOf = r => +(((/<\/Params>\s*<ID>(\d+)<\/ID>/.exec(doc.get(r))) || /<ID>(\d+)<\/ID>/.exec(doc.get(r)) || [0, 0])[1]);
      let nextCid = Math.max(2, ...subComps.map(cidOf)) + 1;
      const added = missing.map(key => {
        const f = T.filters[key], vals = subVals(key);
        const c = cloneObjects({ rootId: f.rootId, order: Object.keys(f.objects), objects: f.objects }, ctx);
        const objs = applyParamOverrides(c.objects, vals);
        objs[0] = setComponentId(objs[0], nextCid++);
        if (vals) { const pb = patchValues(T, key, objs[0], '', vals); if (!pb) throw new Error('blok ' + key + ' di templat tidak dikenali'); objs[0] = pb; }
        newObjs.push(...objs);
        return c.root;
      });
      const isF = r => doc.tagOf(r) === 'AudioFilterComponent';
      const filt = subComps.filter(isF), rest = subComps.filter(r => !isF(r));
      changes.set(chainId, setComponents(doc.get(chainId), [...filt, ...added, ...rest]));
    }
    report.push(bad.length ? 'Sebagian setelan gabungan suara tidak bisa disetel (' + bad.join(', ') + '); cek manual' : 'Setelan gabungan suara disesuaikan');
  }
  mInl = mInl.replace(/<Sources Version="1">[\s\S]*?<\/Sources>/, s => reindex(s, 'Source'));
  changes.set(mInletId, mInl);
  report.push(micUids.length + ' mic digabung');

  // ---------- buang efek track lama (QE tidak bisa mencopot efek track)
  // Sisakan `keep` efek terbaru (ID komponen terbesar = yang baru dipasang AudioFX).
  for (const tr of opts.trimTrackFx || []) {
    const u = trackUids[tr.index]; if (!u) continue;
    const t = changes.get(u) || doc.get(u);
    const a = t.indexOf('<AudioTrack Version'), b = t.indexOf('</AudioTrack>', a);
    const m = /<Components ObjectRef="(\d+)"/.exec(t.slice(a, b)); if (!m) continue;
    const chain = doc.get(m[1]), ids = componentsOf(chain);
    const filters = ids.filter(r => doc.tagOf(r) === 'AudioFilterComponent');
    if (filters.length <= tr.keep) continue;
    const cid = r => +((/<\/Params>\s*<ID>(\d+)<\/ID>/.exec(doc.get(r)) || /<ID>(\d+)<\/ID>/.exec(doc.get(r)) || [0, 0])[1]);
    const keepSet = new Set(filters.slice().sort((x, y) => cid(y) - cid(x)).slice(0, tr.keep));
    changes.set(m[1], setComponents(chain, ids.filter(r => doc.tagOf(r) !== 'AudioFilterComponent' || keepSet.has(r))));
    report.push('A' + (tr.index + 1) + ': setelan lama dibersihkan');
  }

  // ---------- nilai efek track (QE setParamValue tidak tersimpan untuk efek track -> tulis langsung, termasuk blok internal)
  for (const tr of opts.trackFxValues || []) {
    const u = trackUids[tr.index]; if (!u) continue;
    const t = changes.get(u) || doc.get(u);
    const a = t.indexOf('<AudioTrack Version'), b = t.indexOf('</AudioTrack>', a);
    const m = /<Components ObjectRef="(\d+)"/.exec(t.slice(a, b)); if (!m) continue;
    const chain = changes.get(m[1]) || doc.get(m[1]);
    const cid = r => +((/<\/Params>\s*<ID>(\d+)<\/ID>/.exec(doc.get(r)) || /<ID>(\d+)<\/ID>/.exec(doc.get(r)) || [0, 0])[1]);
    const filters = componentsOf(chain).filter(r => doc.tagOf(r) === 'AudioFilterComponent');
    let ok = 0; const bad = [];
    for (const fx of tr.effects) {
      const key = KEYOF[fx.name]; if (!key || !MATCH[key]) { bad.push(fx.name); continue; }
      const cand = filters.filter(r => tag(doc.get(r), 'FilterMatchName') === MATCH[key]).sort((x, y) => cid(y) - cid(x));
      if (!cand.length) { bad.push(fx.name); continue; }
      const fid = cand[0], left = setFilterParams(doc, fid, fx.params, changes);
      const pb = patchValues(T, key, changes.get(fid) || doc.get(fid), doc.x, fx.params, docNames(doc, doc.get(fid), changes));
      if (pb && !left.length) { changes.set(fid, pb); ok++; } else { if (pb) changes.set(fid, pb); bad.push(fx.name + (left.length ? ' (' + left.join(', ') + ')' : '')); }
    }
    report.push('A' + (tr.index + 1) + ': ' + ok + ' efek disetel' + (bad.length ? '; gagal: ' + bad.join(', ') : ''));
  }

  // ---------- Hard Limiter Master
  const mChainId = /<Components ObjectRef="(\d+)"/.exec(tag(master, 'AudioTrack'))[1];
  let mChain = doc.get(mChainId);
  const existing = componentsOf(mChain);
  const lim = findFilter(doc, existing, MATCH.limiter);
  const refLim = tplValues(T.filters.limiter);
  if (opts.limiter === false) report.push('Pengaman suara pecah dilewati');
  else if (lim) {
    const want = Object.assign({ 'Maximum Amplitude': refLim['Maximum Amplitude'] }, opts.limiterParams || {});
    setFilterParams(doc, lim, want, changes);
    const pb = patchValues(T, 'limiter', changes.get(lim) || doc.get(lim), doc.x, want);
    if (pb) changes.set(lim, pb);
    report.push(pb ? 'Pengaman suara pecah disetel' : 'Pengaman suara pecah tidak bisa disetel; cek manual');
  } else {
    const f = T.filters.limiter;
    const c = cloneObjects({ rootId: f.rootId, order: Object.keys(f.objects), objects: f.objects }, ctx);
    const objs = applyParamOverrides(c.objects, opts.limiterParams);
    if (opts.limiterParams) { const pb = patchValues(T, 'limiter', objs[0], '', opts.limiterParams); if (pb) objs[0] = pb; }
    const ids = existing.map(r => +(((/<\/Params>\s*<ID>(\d+)<\/ID>/.exec(doc.get(r))) || /<ID>(\d+)<\/ID>/.exec(doc.get(r)) || [0, 0])[1]));
    objs[0] = setComponentId(objs[0], Math.max(2, ...ids) + 1);
    newObjs.push(...objs);
    mChain = setComponents(mChain, [c.root, ...existing]);
    changes.set(mChainId, mChain);
    report.push('Pengaman suara pecah dipasang');
  }

  doc.replaceMany(changes);
  if (newObjs.length) {
    const k = doc.x.lastIndexOf('\n</PremiereData>');
    if (k < 0) throw new Error('akhir file tidak dikenali');
    doc.x = doc.x.slice(0, k) + '\n' + newObjs.join('\n') + doc.x.slice(k);
    doc.reindex();
  }
  // pemeriksaan integritas
  for (const s of [...newObjs, ...changes.values()]) for (const r of allRefs(s)) if (!doc.has(r)) throw new Error('referensi hilang setelah injeksi: ' + r);
  return { xml: doc.x, report, mode };
}
module.exports = { inject };
