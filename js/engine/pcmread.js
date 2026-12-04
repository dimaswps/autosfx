// Pembaca PCM langsung (tanpa ffmpeg) untuk WAV, MP4/MOV (twos/sowt/lpcm/in24) dan MXF (AES3/BWF).
// readAudio(file, startSec, durSec) -> { sr, channels: [Float32Array...], codec }
const fs = require('fs');

function readAt(fd, pos, len) { const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, pos); return b; }

function decode(buf, bits, le, isFloat, nch) {
  const bps = bits / 8, frames = Math.floor(buf.length / (bps * nch));
  const ch = Array.from({ length: nch }, () => new Float32Array(frames));
  for (let f = 0; f < frames; f++) for (let c = 0; c < nch; c++) {
    const o = (f * nch + c) * bps; let v;
    if (isFloat) v = le ? buf.readFloatLE(o) : buf.readFloatBE(o);
    else if (bits === 16) v = (le ? buf.readInt16LE(o) : buf.readInt16BE(o)) / 32768;
    else if (bits === 24) v = (le ? buf.readIntLE(o, 3) : buf.readIntBE(o, 3)) / 8388608;
    else v = (le ? buf.readInt32LE(o) : buf.readInt32BE(o)) / 2147483648;
    ch[c][f] = v;
  }
  return ch;
}

// ---------- WAV ----------
function readWav(fd, size, t0, dur) {
  let pos = 12, fmt, dataPos, dataLen;
  while (pos + 8 <= size) {
    const h = readAt(fd, pos, 8), id = h.toString('ascii', 0, 4); let len = h.readUInt32LE(4);
    if (id === 'fmt ') fmt = readAt(fd, pos + 8, Math.min(len, 40));
    if (id === 'data') { dataPos = pos + 8; dataLen = len === 0xffffffff ? size - dataPos : len; break; }
    pos += 8 + len + (len & 1);
  }
  const tag = fmt.readUInt16LE(0), nch = fmt.readUInt16LE(2), sr = fmt.readUInt32LE(4), bits = fmt.readUInt16LE(14);
  const isFloat = tag === 3 || (tag === 0xfffe && fmt.readUInt16LE(24) === 3);
  const fb = nch * bits / 8, f0 = Math.round(t0 * sr), n = Math.min(Math.round(dur * sr), Math.floor(dataLen / fb) - f0);
  return { sr, codec: 'wav', channels: decode(readAt(fd, dataPos + f0 * fb, n * fb), bits, true, isFloat, nch) };
}

// ---------- MP4 / MOV ----------
function boxes(fd, start, end) {
  const out = [];
  for (let p = start; p + 8 <= end;) {
    const h = readAt(fd, p, 16); let size = h.readUInt32BE(0); const type = h.toString('ascii', 4, 8); let hdr = 8;
    if (size === 1) { size = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (size === 0) size = end - p;
    out.push({ type, start: p, data: p + hdr, end: p + size }); p += size;
  }
  return out;
}
const child = (fd, b, t) => boxes(fd, b.data, b.end).find(x => x.type === t);
function readMp4(fd, size, t0, dur) {
  const moov = boxes(fd, 0, size).find(b => b.type === 'moov');
  for (const trak of boxes(fd, moov.data, moov.end).filter(b => b.type === 'trak')) {
    const mdia = child(fd, trak, 'mdia');
    const hdlr = readAt(fd, child(fd, mdia, 'hdlr').data, 12).toString('ascii', 8, 12);
    if (hdlr !== 'soun') continue;
    const stbl = child(fd, child(fd, mdia, 'minf'), 'stbl');
    const S = t => { const b = child(fd, stbl, t); return b ? readAt(fd, b.data, b.end - b.data) : null; };
    const stsd = S('stsd'), fourcc = stsd.toString('ascii', 12, 16), e = 16;
    const ver = stsd.readUInt16BE(e + 8);
    let nch = stsd.readUInt16BE(e + 16), bits = stsd.readUInt16BE(e + 18), sr = stsd.readUInt32BE(e + 24) >>> 16;
    let le = fourcc === 'sowt', isFloat = false;
    if (ver === 2) { sr = stsd.readDoubleBE(e + 32); nch = stsd.readUInt32BE(e + 40); bits = stsd.readUInt32BE(e + 48); const fl = stsd.readUInt32BE(e + 52); isFloat = !!(fl & 1); le = !(fl & 2); }
    if (fourcc === 'in24') bits = 24; if (fourcc === 'in32') bits = 32; if (fourcc === 'fl32') { bits = 32; isFloat = true; }
    if (!['twos', 'sowt', 'lpcm', 'in24', 'in32', 'fl32', 'raw '].includes(fourcc)) throw new Error('codec MP4 bukan PCM: ' + fourcc);
    // tabel chunk
    const stsc = S('stsc'), stsz = S('stsz'), stco = S('stco') || S('co64'), is64 = !S('stco');
    const nChunks = stco.readUInt32BE(4), off = i => is64 ? Number(stco.readBigUInt64BE(8 + i * 8)) : stco.readUInt32BE(8 + i * 4);
    const stscN = stsc.readUInt32BE(4), stscE = i => [stsc.readUInt32BE(8 + i * 12), stsc.readUInt32BE(12 + i * 12)];
    const fb = nch * bits / 8;
    const f0 = Math.round(t0 * sr), f1 = f0 + Math.round(dur * sr), parts = [];
    let frame = 0;
    for (let c = 0, k = 0; c < nChunks && frame < f1; c++) {
      while (k + 1 < stscN && stscE(k + 1)[0] - 1 <= c) k++;
      const n = stscE(k)[1]; // jumlah frame per chunk (PCM: 1 sample = 1 frame)
      const a = Math.max(f0, frame), b = Math.min(f1, frame + n);
      if (b > a) parts.push(readAt(fd, off(c) + (a - frame) * fb, (b - a) * fb));
      frame += n;
    }
    void stsz;
    return { sr, codec: 'mp4:' + fourcc, channels: decode(Buffer.concat(parts), bits, le, isFloat, nch) };
  }
  throw new Error('tidak ada track audio');
}

// ---------- MXF dengan tabel indeks (lompat langsung ke frame) ----------
const mxfIndexCache = new Map();
function klvAt(fd, pos) {
  const h = readAt(fd, pos, 25); const lb = h[16]; let len, ll;
  if (lb < 0x80) { len = lb; ll = 1; } else { ll = 1 + (lb & 0x7f); len = 0; for (let i = 1; i < ll; i++) len = len * 256 + h[16 + i]; }
  return { h, len, v: pos + 16 + ll };
}
function mxfIndex(fd, size, key) {
  if (mxfIndexCache.has(key)) return mxfIndexCache.get(key);
  let idx = null;
  try {
    const p = klvAt(fd, 0);
    if (p.h[13] !== 0x02 || p.h[12] !== 0x01) throw 0; // bukan partition pack header
    const v = readAt(fd, p.v, 64), u64 = o => Number(v.readBigUInt64BE(o));
    const hdrBytes = u64(32), idxBytes = u64(40), bodyOffset = u64(52);
    const packEnd = p.v + p.len;
    // lewati fill setelah pack
    let q = packEnd; for (;;) { const k = klvAt(fd, q); if (k.h[0] === 0x06 && k.h[8] === 0x03 && k.h[9] === 0x01 && k.h[10] === 0x02 && k.h[11] === 0x10) q = k.v + k.len; else break; }
    const idxStart = q + hdrBytes, essStart = idxStart + idxBytes;
    if (!idxBytes || bodyOffset !== 0) throw 0;
    const buf = readAt(fd, idxStart, idxBytes);
    const offsets = []; let rate = 0, start = 0;
    for (let o = 0; o + 20 <= buf.length;) {
      const isIdx = buf[0 + o] === 0x06 && buf[4 + o] === 0x02 && buf[5 + o] === 0x53 && buf[13 + o] === 0x10;
      const lb = buf[o + 16]; let len, ll; if (lb < 0x80) { len = lb; ll = 1; } else { ll = 1 + (lb & 0x7f); len = 0; for (let i = 1; i < ll; i++) len = len * 256 + buf[o + 16 + i]; }
      const vs = o + 16 + ll;
      if (buf[o] !== 0x06) break;
      if (isIdx) {
        let segStart = 0;
        for (let t = vs; t + 4 <= vs + len;) {
          const tagv = buf.readUInt16BE(t), l = buf.readUInt16BE(t + 2), d = t + 4;
          if (tagv === 0x3f0b) rate = buf.readInt32BE(d) / buf.readInt32BE(d + 4);
          if (tagv === 0x3f0c) segStart = Number(buf.readBigInt64BE(d));
          if (tagv === 0x3f0a) {
            const n = buf.readUInt32BE(d), el = buf.readUInt32BE(d + 4);
            for (let i = 0; i < n; i++) offsets[segStart + i] = Number(buf.readBigUInt64BE(d + 8 + i * el + 3));
          }
          t = d + l;
        }
        if (!start) start = segStart;
      }
      o = vs + len;
    }
    if (offsets.length && rate) idx = { essStart, offsets, rate };
  } catch (e) { idx = null; }
  mxfIndexCache.set(key, idx);
  return idx;
}
function readMxfIndexed(fd, size, t0, dur, idx) {
  const sr = 48000, spf = sr / idx.rate;
  let f = Math.max(0, Math.floor(t0 * idx.rate));
  const want = new Map(), need = Math.round(dur * sr);
  const skip = Math.round(t0 * sr - Math.round(f * spf));
  let got = 0;
  while (got < need + skip && f < idx.offsets.length && idx.offsets[f] !== undefined) {
    let pos = idx.essStart + idx.offsets[f], end = f + 1 < idx.offsets.length ? idx.essStart + idx.offsets[f + 1] : size;
    let n = 0;
    while (pos < end) {
      const k = klvAt(fd, pos);
      if (k.h[0] === 0x06 && k.h[12] === 0x16) {
        const el = k.h[15];
        const pcm = readAt(fd, k.v, k.len);
        if (!want.has(el)) want.set(el, []);
        want.get(el).push(pcm); n = pcm.length / 3;
      }
      pos = k.v + k.len;
    }
    got += n; f++;
  }
  const els = [...want.keys()].sort((a, b) => a - b);
  return { sr, codec: 'mxf:pcm24/idx', channels: els.map(el => decode(Buffer.concat(want.get(el)), 24, true, false, 1)[0].subarray(skip, skip + need)) };
}

// ---------- MXF (frame-wrapped AES3/BWF, satu elemen per channel) ----------
function readMxf(fd, size, t0, dur, file) {
  const idx = mxfIndex(fd, size, file + ':' + size);
  if (idx) return readMxfIndexed(fd, size, t0, dur, idx);
  const sr = 48000, want = new Map(); let pos = 0, bits = 24, framesSeen = new Map();
  const f0 = Math.round(t0 * sr), f1 = f0 + Math.round(dur * sr);
  const hdr = Buffer.alloc(25);
  while (pos < size) {
    fs.readSync(fd, hdr, 0, 25, pos);
    const lb = hdr[16]; let len, ll;
    if (lb < 0x80) { len = lb; ll = 1; } else { ll = 1 + (lb & 0x7f); len = 0; for (let i = 1; i < ll; i++) len = len * 256 + hdr[16 + i]; }
    const vpos = pos + 16 + ll;
    const isSound = hdr[0] === 0x06 && hdr[1] === 0x0e && hdr[4] === 0x01 && hdr[5] === 0x02 && hdr[12] === 0x16;
    if (isSound) {
      const el = hdr[15], type = hdr[14]; // 0x01 BWF, 0x03 AES3
      let v = readAt(fd, vpos, len), pcm;
      // XDCAM menulis PCM 24-bit mentah per channel walau tipe elemen 0x03; AES3 asli berukuran 4 + n*32 byte.
      if (type === 0x03 && len % 3 !== 0 && (len - 4) % 32 === 0) { // AES3: 4 byte header, lalu sub-frame 32-bit, 8 channel interleave
        const nch = (v[3] & 0x07) + 1 || 8, n = (len - 4) / 4;
        pcm = Buffer.alloc((n / nch) * 3); // ambil channel 0 saja
        for (let i = 0, j = 0; i < n; i += nch, j++) { const w = v.readUInt32LE(4 + i * 4); pcm.writeIntLE(((w >> 4) << 4 >> 8), j * 3, 3); }
      } else pcm = v;
      const seen = framesSeen.get(el) || 0, n = pcm.length / 3;
      const a = Math.max(f0, seen), b = Math.min(f1, seen + n);
      if (b > a) { if (!want.has(el)) want.set(el, []); want.get(el).push(pcm.subarray((a - seen) * 3, (b - seen) * 3)); }
      framesSeen.set(el, seen + n);
      if ([...framesSeen.values()].every(x => x >= f1) && framesSeen.size && want.size === framesSeen.size) break;
    }
    pos = vpos + len;
  }
  const els = [...want.keys()].sort((a, b) => a - b);
  return { sr, codec: 'mxf:pcm' + bits, channels: els.map(el => decode(Buffer.concat(want.get(el)), 24, true, false, 1)[0]) };
}

function readAudio(file, t0 = 0, dur = 10) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, head = readAt(fd, 0, 16);
    if (head.toString('ascii', 0, 4) === 'RIFF' || head.toString('ascii', 0, 4) === 'RF64') return readWav(fd, size, t0, dur);
    if (head.readUInt32BE(0) === 0x060e2b34) return readMxf(fd, size, t0, dur, file);
    return readMp4(fd, size, t0, dur);
  } finally { fs.closeSync(fd); }
}
module.exports = { readAudio };

if (require.main === module) {
  const [f, t0, d] = process.argv.slice(2);
  const r = readAudio(f, +(t0 || 0), +(d || 10));
  console.log(r.codec, r.sr + ' Hz', r.channels.length + ' ch', r.channels[0].length + ' frame');
  r.channels.forEach((c, i) => { let s = 0, p = 0; for (const v of c) { s += v * v; p = Math.max(p, Math.abs(v)); } console.log(' ch' + (i + 1), 'RMS', (10 * Math.log10(s / c.length + 1e-20)).toFixed(1) + ' dBFS', 'peak', (20 * Math.log10(p + 1e-20)).toFixed(1) + ' dBFS'); });
}
