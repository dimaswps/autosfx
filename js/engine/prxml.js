// Utilitas XML .prproj (Premiere 26.5) berbasis string — cepat untuk file ratusan MB.
const crypto = require('crypto');
const AUDIO_MT = '80b8e3d5-6dca-4195-aefb-cb5f407ab009';
const MATCH = {
  dynamics: 'f76dad9c-77da-477a-9939-eefefc5c23bd',
  multiband: '3981e750-c8ae-40a2-889f-41a01c7efa03',
  peq: '8edcd326-33de-4a4d-985b-f1bf48ed1427',
  denoise: 'c6762838-e451-4d22-9c90-b0eaa734605a',
  limiter: 'e0b23f05-f1a7-4ef7-9b50-7ec3e3002058',
  deesser: 'ffbe710f-cd69-4139-ad26-65603616d9d4',
  dehummer: '25f78adc-442b-4221-8a59-d19d3bf14687',
};

function uuid() { return crypto.randomUUID ? crypto.randomUUID() : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c => (c ^ crypto.randomBytes(1)[0] & 15 >> c / 4).toString(16)); }

class Doc {
  constructor(text) { this.x = text; this.reindex(); }
  reindex() {
    this.idx = new Map();
    const re = /\n\t<(\w+) Object(?:ID|UID)="([^"]+)"/g;
    let m;
    while ((m = re.exec(this.x))) this.idx.set(m[2], { start: m.index + 1, tag: m[1] });
  }
  has(id) { return this.idx.has(id); }
  tagOf(id) { const e = this.idx.get(id); return e ? e.tag : null; }
  span(id) {
    const e = this.idx.get(id);
    if (!e) throw new Error('objek tidak ada: ' + id);
    const lineEnd = this.x.indexOf('\n', e.start);
    if (this.x.slice(e.start, lineEnd).endsWith('/>')) return [e.start, lineEnd];
    const close = '\n\t</' + e.tag + '>';
    return [e.start, this.x.indexOf(close, e.start) + close.length];
  }
  get(id) { const [a, b] = this.span(id); return this.x.slice(a, b); }
  replaceMany(map) {
    const items = [...map.entries()].map(([id, s]) => ({ sp: this.span(id), s })).sort((p, q) => q.sp[0] - p.sp[0]);
    const parts = []; let cur = this.x.length;
    for (const it of items) { parts.push(this.x.slice(it.sp[1], cur), it.s); cur = it.sp[0]; }
    parts.push(this.x.slice(0, cur));
    this.x = parts.reverse().join('');
    this.reindex();
  }
  maxObjectId() {
    let max = 0; const re = /ObjectID="(\d+)"/g; let m;
    while ((m = re.exec(this.x))) if (+m[1] > max) max = +m[1];
    return max;
  }
  findSequence(name) {
    const needle = '\n\t\t<Name>' + name + '</Name>\n';
    const hits = [];
    for (let k = this.x.indexOf(needle); k >= 0; k = this.x.indexOf(needle, k + 1)) {
      const st = this.x.lastIndexOf('\n\t<', k);
      if (this.x.startsWith('\n\t<Sequence ', st)) hits.push(st + 1);
    }
    if (!hits.length) throw new Error('sequence tidak ditemukan di file: ' + name);
    if (hits.length > 1) throw new Error('ada lebih dari satu sequence bernama "' + name + '"');
    return /Object(?:ID|UID)="([^"]+)"/.exec(this.x.slice(hits[0], hits[0] + 300))[1];
  }
  findSequenceById(id) {
    if (this.tagOf(id) !== 'Sequence') throw new Error('sequence dengan ID ' + id + ' tidak ditemukan di file');
    return id;
  }
  audioGroupOf(seqId) {
    const m = new RegExp('<First>' + AUDIO_MT + '</First>\\s*<Second ObjectRef="(\\d+)"/>').exec(this.get(seqId));
    if (!m) throw new Error('AudioTrackGroup tidak ditemukan');
    return m[1];
  }
}
// Sumber objek dari templat JSON: { objects: {id: xml} }
class TplSource {
  constructor(objects) { this.o = objects; }
  has(id) { return id in this.o; }
  get(id) { if (!(id in this.o)) throw new Error('templat tidak punya objek ' + id); return this.o[id]; }
  tagOf(id) { return this.has(id) ? /^\s*<(\w+)/.exec(this.o[id])[1] : null; }
}

const tag = (s, t) => { const m = new RegExp('<' + t + '(?: [^>]*)?>([\\s\\S]*?)</' + t + '>').exec(s); return m ? m[1].trim() : null; };
const allRefs = s => [...s.matchAll(/Object(?:Ref|URef)="([^"]+)"/g)].map(m => m[1]);

// Kumpulkan objek (akar + turunan) dari sumber.
function collect(src, rootId, skip = () => false) {
  const out = {}; const order = [];
  (function walk(id) {
    if (id in out) return;
    out[id] = src.get(id); order.push(id);
    for (const r of allRefs(out[id])) if (!skip(r)) walk(r);
  })(rootId);
  return { rootId, order, objects: out };
}
// Salin hasil collect dengan ObjectID baru. keep(ref) = biarkan referensi apa adanya.
function cloneObjects(col, ctx, keep = () => false) {
  const map = new Map();
  for (const id of col.order) map.set(id, /^\d+$/.test(id) ? String(ctx.next++) : uuid());
  const out = col.order.map(id => {
    let t = col.objects[id].replace(/Object(ID|UID)="([^"]+)"/, (_, k) => 'Object' + k + '="' + map.get(id) + '"');
    return t.replace(/Object(Ref|URef)="([^"]+)"/g, (all, k, r) => {
      if (map.has(r)) return 'Object' + k + '="' + map.get(r) + '"';
      if (keep(r)) return all;
      throw new Error('referensi tak terpetakan: ' + r);
    });
  });
  return { root: map.get(col.rootId), objects: out, map };
}
// Ganti nilai sebuah AudioComponentParam (CurrentValue + StartKeyframe) dalam XML objek param.
function setParamXml(paramXml, v) {
  const s = String(+v.toFixed(8));
  let t = paramXml.replace(/<CurrentValue>[^<]*<\/CurrentValue>/, '<CurrentValue>' + s + '</CurrentValue>');
  t = t.replace(/(<StartKeyframe>-?\d+,)[^,]*/, '$1' + s);
  return t;
}

module.exports = { Doc, TplSource, tag, allRefs, collect, cloneObjects, setParamXml, uuid, MATCH, AUDIO_MT };
