// MOV → MP4 「着せ替え」：中身（映像・音声データ）は1バイトも触らず、入れ物の情報だけ書き換える。
// 大きなファイルでもメモリに読み込まない（Blobのスライスを組み合わせて出力する）。

const textDecoder = new TextDecoder('latin1');

function fourcc(view, offset) {
  return String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
}
function fourccBytes(s) {
  return new Uint8Array([s.charCodeAt(0), s.charCodeAt(1), s.charCodeAt(2), s.charCodeAt(3)]);
}

export class RemuxError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// ---------- top-level scan (reads only box headers) ----------
export async function readTopLevel(file) {
  const boxes = [];
  const total = file.size;
  let pos = 0;
  while (pos + 8 <= total) {
    const head = new DataView(await file.slice(pos, Math.min(pos + 16, total)).arrayBuffer());
    let size = head.getUint32(0);
    const type = fourcc(head, 4);
    let hdr = 8;
    if (size === 1) {
      if (head.byteLength < 16) throw new RemuxError('broken', 'ファイルが途中で切れてる');
      size = Number(head.getBigUint64(8));
      hdr = 16;
    } else if (size === 0) {
      size = total - pos;
    }
    if (size < hdr) throw new RemuxError('broken', 'ファイルの中身が壊れてるかも');
    if (pos + size > total) {
      if (type === 'mdat') size = total - pos; // 録画途中で切れたファイルでも最後のmdatは救う
      else throw new RemuxError('broken', 'ファイルが途中で切れてる');
    }
    boxes.push({ type, start: pos, size, hdr });
    pos += size;
    if (boxes.length > 20000) throw new RemuxError('broken', '箱が多すぎる');
  }
  return boxes;
}

// ---------- in-memory box tree for moov ----------
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'dinf', 'wave']);

function parseChildren(u8, start, end) {
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos);
    const type = fourcc(view, pos + 4);
    let hdr = 8;
    if (size === 1) { size = Number(view.getBigUint64(pos + 8)); hdr = 16; }
    else if (size === 0) size = end - pos;
    if (size < hdr || pos + size > end) {
      // QuickTimeの「終端マーカー（サイズ0の4バイト）」などは無視
      break;
    }
    const box = { type, raw: u8.subarray(pos + hdr, pos + size) };
    if (CONTAINERS.has(type)) box.children = parseChildren(u8, pos + hdr, pos + size);
    out.push(box);
    pos += size;
  }
  return out;
}

function boxSize(box) {
  let body;
  if (box.children) body = (box.prefix ? box.prefix.length : 0) + box.children.reduce((s, c) => s + boxSize(c), 0);
  else body = box.raw.length;
  return body + 8 > 0xFFFFFFFF ? body + 16 : body + 8;
}

function writeBox(box, out, pos) {
  const size = boxSize(box);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  if (size > 0xFFFFFFFF) {
    view.setUint32(pos, 1);
    out.set(fourccBytes(box.type), pos + 4);
    view.setBigUint64(pos + 8, BigInt(size));
    pos += 16;
  } else {
    view.setUint32(pos, size);
    out.set(fourccBytes(box.type), pos + 4);
    pos += 8;
  }
  if (box.children) {
    if (box.prefix) { out.set(box.prefix, pos); pos += box.prefix.length; }
    for (const c of box.children) pos = writeBox(c, out, pos);
  } else {
    out.set(box.raw, pos);
    pos += box.raw.length;
  }
  return pos;
}

const find = (box, type) => (box.children || []).find(c => c.type === type);
const findPath = (box, path) => path.reduce((b, t) => (b ? find(b, t) : null), box);

// ---------- sample entries ----------
const VIDEO_OK = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'dvh1', 'dvhe', 'mp4v', 'av01', 'vp09']);
const AUDIO_CONFIG = { mp4a: 'esds', alac: 'alac', 'ac-3': 'dac3', 'ec-3': 'dec3', Opus: 'dOps', fLaC: 'dfLa' };

function parseSampleEntries(stsd) {
  const u8 = stsd.raw;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const count = view.getUint32(4);
  const entries = [];
  let pos = 8;
  for (let i = 0; i < count && pos + 8 <= u8.length; i++) {
    const size = view.getUint32(pos);
    const type = fourcc(view, pos + 4);
    if (size < 8 || pos + size > u8.length) throw new RemuxError('broken', 'サンプル情報が壊れてる');
    entries.push({ type, bytes: u8.subarray(pos, pos + size) });
    pos += size;
  }
  return { head: u8.subarray(0, 8), entries };
}

function buildStsd(head, entryBytesList) {
  const total = head.length + entryBytesList.reduce((s, b) => s + b.length, 0);
  const raw = new Uint8Array(total);
  raw.set(head, 0);
  new DataView(raw.buffer).setUint32(4, entryBytesList.length);
  let pos = head.length;
  for (const b of entryBytesList) { raw.set(b, pos); pos += b.length; }
  return raw;
}

function serializeBoxes(list) {
  const total = list.reduce((s, b) => s + boxSize(b), 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const b of list) pos = writeBox(b, out, pos);
  return out;
}

function fixVideoEntry(entry) {
  if (!VIDEO_OK.has(entry.type)) throw new RemuxError('video-codec', `この映像形式（${entry.type}）はMP4に入らない`);
  const FIXED = 86; // VisualSampleEntry の固定部分（ヘッダ込み）
  const b = entry.bytes;
  if (b.length < FIXED) return b;
  const children = parseChildren(b, FIXED, b.length);
  let changed = false;
  for (const c of children) {
    // QuickTime の色情報 nclc → MP4 の nclx
    if (c.type === 'colr' && c.raw.length >= 10 && textDecoder.decode(c.raw.subarray(0, 4)) === 'nclc') {
      const raw = new Uint8Array(11);
      raw.set(fourccBytes('nclx'), 0);
      raw.set(c.raw.subarray(4, 10), 4);
      raw[10] = 0; // limited range（iPhoneの動画はこれ）
      c.raw = raw;
      changed = true;
    }
  }
  if (!changed) return b;
  const body = serializeBoxes(children);
  const out = new Uint8Array(FIXED + body.length);
  out.set(b.subarray(0, FIXED), 0);
  out.set(body, FIXED);
  new DataView(out.buffer).setUint32(0, out.length);
  return out;
}

function fixAudioEntry(entry) {
  const cfgType = AUDIO_CONFIG[entry.type];
  if (!cfgType) throw new RemuxError('audio-codec', `この音声形式（${entry.type.trim()}）はMP4に入らない`);
  const b = entry.bytes;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 36) throw new RemuxError('broken', '音声情報が壊れてる');
  const version = view.getUint16(16);
  let channels = view.getUint16(24);
  let sampleSize = view.getUint16(26) || 16;
  let sampleRate = view.getUint32(32); // 16.16 固定小数
  let childStart;
  if (version === 0) childStart = 36;
  else if (version === 1) childStart = 52;
  else if (version === 2) {
    childStart = 72;
    if (b.length < 72) throw new RemuxError('broken', '音声情報が壊れてる');
    const rate = view.getFloat64(40);
    channels = view.getUint32(48);
    sampleSize = view.getUint32(56) || 16;
    sampleRate = rate > 0 && rate < 65536 ? Math.round(rate) * 65536 : 0;
  } else throw new RemuxError('audio-codec', '知らない音声情報の形式');

  const children = parseChildren(b, childStart, b.length);

  let config = children.find(c => c.type === cfgType);
  if (!config) {
    const wave = children.find(c => c.type === 'wave');
    if (wave) config = (wave.children || []).find(c => c.type === cfgType);
  }
  if (!config) throw new RemuxError('audio-codec', '音声の設定が見つからない');
  const keep = [config, ...children.filter(c => c.type === 'btrt')];
  const body = serializeBoxes(keep);
  const out = new Uint8Array(36 + body.length);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, out.length);
  out.set(b.subarray(4, 8), 4);           // format
  out.set(b.subarray(8, 16), 8);          // reserved + data_reference_index
  // 16..23: reserved (0)
  ov.setUint16(24, Math.min(channels, 0xFFFF));
  ov.setUint16(26, Math.min(sampleSize, 0xFFFF));
  // 28..31: pre_defined / reserved (0)
  ov.setUint32(32, sampleRate >>> 0);
  out.set(body, 36);
  return out;
}

function normalizeHdlr(box, handler) {
  const name = handler === 'vide' ? 'VideoHandler' : 'SoundHandler';
  const raw = new Uint8Array(24 + name.length + 1);
  raw.set(fourccBytes(handler), 8);
  for (let i = 0; i < name.length; i++) raw[24 + i] = name.charCodeAt(i);
  box.raw = raw;
}

function fixMdhdLanguage(box) {
  const u8 = box.raw;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const version = u8[0];
  const off = version === 1 ? 32 : 20;
  if (u8.length < off + 2) return;
  const lang = view.getUint16(off);
  if (lang < 0x400) { // QuickTime の Macintosh 言語コード → MP4 の 'und'
    const copy = new Uint8Array(u8);
    new DataView(copy.buffer).setUint16(off, 0x55C4);
    box.raw = copy;
  }
}

function fixDref(dref) {
  const u8 = dref.raw;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8.length < 8) return;
  const count = view.getUint32(4);
  const copy = new Uint8Array(u8);
  const cv = new DataView(copy.buffer);
  let pos = 8;
  for (let i = 0; i < count && pos + 12 <= copy.length; i++) {
    const size = cv.getUint32(pos);
    const type = fourcc(cv, pos + 4);
    const flags = cv.getUint32(pos + 8) & 0xFFFFFF;
    if (type === 'alis') {
      if (!(flags & 1)) throw new RemuxError('external', '外部ファイルを参照してる動画は着せ替えできない');
      if (size !== 12) throw new RemuxError('external', '外部ファイルを参照してる動画は着せ替えできない');
      copy.set(fourccBytes('url '), pos + 4);
    }
    pos += size || 12;
  }
  dref.raw = copy;
}

function isQuickTimeMeta(box) {
  // MP4の meta は先頭4バイトが version/flags。QuickTime の meta はいきなり子ボックス（hdlr）が来る。
  return box.raw.length >= 8 && textDecoder.decode(box.raw.subarray(4, 8)) === 'hdlr';
}

// ---------- analysis ----------
export function analyzeMoov(moovU8) {
  const moov = { type: 'moov', children: parseChildren(moovU8, 0, moovU8.length) };
  const info = { duration: 0, tracks: [] };
  const mvhd = find(moov, 'mvhd');
  if (mvhd) {
    const v = new DataView(mvhd.raw.buffer, mvhd.raw.byteOffset, mvhd.raw.byteLength);
    const version = mvhd.raw[0];
    const ts = version === 1 ? v.getUint32(20) : v.getUint32(12);
    const dur = version === 1 ? Number(v.getBigUint64(24)) : v.getUint32(16);
    if (ts) info.duration = dur / ts;
  }
  for (const trak of (moov.children || []).filter(c => c.type === 'trak')) {
    const hdlr = findPath(trak, ['mdia', 'hdlr']);
    const handler = hdlr && hdlr.raw.length >= 12 ? textDecoder.decode(hdlr.raw.subarray(8, 12)) : '????';
    const stsd = findPath(trak, ['mdia', 'minf', 'stbl', 'stsd']);
    let codec = '';
    let width = 0, height = 0, samples = 0, trackDur = 0;
    if (stsd) {
      try {
        const { entries } = parseSampleEntries(stsd);
        if (entries[0]) {
          codec = entries[0].type;
          if (handler === 'vide' && entries[0].bytes.length >= 36) {
            const ev = new DataView(entries[0].bytes.buffer, entries[0].bytes.byteOffset, entries[0].bytes.byteLength);
            width = ev.getUint16(32); height = ev.getUint16(34);
          }
        }
      } catch { /* ignore */ }
    }
    const stsz = findPath(trak, ['mdia', 'minf', 'stbl', 'stsz']);
    if (stsz && stsz.raw.length >= 12) samples = new DataView(stsz.raw.buffer, stsz.raw.byteOffset, stsz.raw.byteLength).getUint32(8);
    const mdhd = findPath(trak, ['mdia', 'mdhd']);
    if (mdhd) {
      const v = new DataView(mdhd.raw.buffer, mdhd.raw.byteOffset, mdhd.raw.byteLength);
      const version = mdhd.raw[0];
      const ts = version === 1 ? v.getUint32(20) : v.getUint32(12);
      const dur = version === 1 ? Number(v.getBigUint64(24)) : v.getUint32(16);
      if (ts) trackDur = dur / ts;
    }
    info.tracks.push({ handler, codec, width, height, samples, duration: trackDur, fps: trackDur ? samples / trackDur : 0 });
  }
  return info;
}

export async function probeMovie(file) {
  const top = await readTopLevel(file);
  const moovBox = top.find(b => b.type === 'moov');
  if (!moovBox) throw new RemuxError('no-moov', '動画の目次（moov）が見つからない');
  if (moovBox.size > 256 * 1024 * 1024) throw new RemuxError('too-big', '動画の目次が大きすぎる');
  const moovU8 = new Uint8Array(await file.slice(moovBox.start + moovBox.hdr, moovBox.start + moovBox.size).arrayBuffer());
  const info = analyzeMoov(moovU8);
  const ftyp = top.find(b => b.type === 'ftyp');
  let brand = '';
  if (ftyp) brand = textDecoder.decode(new Uint8Array(await file.slice(ftyp.start + 8, ftyp.start + 12).arrayBuffer()));
  info.brand = brand;
  info.isQuickTime = brand === 'qt  ' || !ftyp;
  info.fragmented = top.some(b => b.type === 'moof');
  info.video = info.tracks.find(t => t.handler === 'vide') || null;
  // HDR（iPhoneのHDR動画はHLG＋Dolby Vision）かどうか：色情報の transfer が PQ(16)/HLG(18)、または Dolby Vision の箱がある
  info.hdr = false;
  for (let i = 4; i + 12 < moovU8.length; i++) {
    if (moovU8[i] === 0x63 && moovU8[i + 1] === 0x6F && moovU8[i + 2] === 0x6C && moovU8[i + 3] === 0x72) { // colr
      const t = textDecoder.decode(moovU8.subarray(i + 4, i + 8));
      if (t === 'nclx' || t === 'nclc') {
        const transfer = (moovU8[i + 10] << 8) | moovU8[i + 11];
        if (transfer === 16 || transfer === 18) { info.hdr = true; break; }
      }
    }
    if (moovU8[i] === 0x64 && moovU8[i + 1] === 0x76 && (moovU8[i + 2] === 0x63 || moovU8[i + 2] === 0x76) && moovU8[i + 3] === 0x43) { info.hdr = true; break; } // dvcC / dvvC
  }
  info.audio = info.tracks.find(t => t.handler === 'soun') || null;
  info._top = top; info._moovU8 = moovU8; info._moovBox = moovBox;
  return info;
}

// ---------- remux ----------
function transformMoov(moovU8) {
  const moov = { type: 'moov', children: parseChildren(moovU8, 0, moovU8.length) };
  const kept = [];
  let hasAvc = false;
  let videoTracks = 0;
  for (const child of moov.children) {
    if (child.type === 'meta' && isQuickTimeMeta(child)) continue; // QuickTime式メタデータは捨てる
    if (child.type !== 'trak') { kept.push(child); continue; }
    const mdia = find(child, 'mdia');
    const hdlr = mdia && find(mdia, 'hdlr');
    const handler = hdlr && hdlr.raw.length >= 12 ? textDecoder.decode(hdlr.raw.subarray(8, 12)) : '';
    if (handler !== 'vide' && handler !== 'soun') continue; // タイムコードや位置メタのトラックは捨てる
    child.children = child.children.filter(c => !['tref', 'tapt', 'load', 'imap', 'matt', 'kmat', 'clip'].includes(c.type) && !(c.type === 'meta' && isQuickTimeMeta(c)));
    normalizeHdlr(hdlr, handler);
    const mdhd = find(mdia, 'mdhd');
    if (mdhd) fixMdhdLanguage(mdhd);
    const minf = find(mdia, 'minf');
    if (!minf) throw new RemuxError('broken', 'トラック情報が足りない');
    minf.children = minf.children.filter(c => c.type !== 'hdlr'); // QuickTime独自のデータハンドラ
    const dref = findPath(minf, ['dinf', 'dref']);
    if (dref) fixDref(dref);
    const stbl = find(minf, 'stbl');
    const stsd = stbl && find(stbl, 'stsd');
    if (!stsd) throw new RemuxError('broken', 'サンプル情報が見つからない');
    const { head, entries } = parseSampleEntries(stsd);
    if (!entries.length) throw new RemuxError('broken', 'サンプル情報が空');
    const fixed = entries.map(e => {
      if (handler === 'vide') {
        if (e.type === 'avc1' || e.type === 'avc3') hasAvc = true;
        return fixVideoEntry(e);
      }
      return fixAudioEntry(e);
    });
    stsd.raw = buildStsd(head, fixed);
    if (handler === 'vide') videoTracks++;
    kept.push(child);
  }
  if (!kept.some(c => c.type === 'trak')) throw new RemuxError('no-tracks', '映像も音声も入ってない');
  moov.children = kept;
  return { moov, hasAvc, videoTracks };
}

function collectChunkTables(box, list = []) {
  for (const c of box.children || []) {
    if (c.type === 'stco' || c.type === 'co64') list.push(c);
    else if (c.children) collectChunkTables(c, list);
  }
  return list;
}

function readChunkOffsets(box) {
  const u8 = box.raw;
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const n = v.getUint32(4);
  const arr = new Array(n);
  if (box.type === 'stco') for (let i = 0; i < n; i++) arr[i] = v.getUint32(8 + i * 4);
  else for (let i = 0; i < n; i++) arr[i] = Number(v.getBigUint64(8 + i * 8));
  return arr;
}

function writeChunkOffsets(box, offsets, use64) {
  const n = offsets.length;
  const raw = new Uint8Array(8 + n * (use64 ? 8 : 4));
  const v = new DataView(raw.buffer);
  v.setUint32(4, n);
  if (use64) for (let i = 0; i < n; i++) v.setBigUint64(8 + i * 8, BigInt(offsets[i]));
  else for (let i = 0; i < n; i++) v.setUint32(8 + i * 4, offsets[i]);
  box.type = use64 ? 'co64' : 'stco';
  box.raw = raw;
}

function buildFtyp(hasAvc) {
  const brands = ['isom', 'iso2', ...(hasAvc ? ['avc1'] : []), 'mp41'];
  const raw = new Uint8Array(8 + brands.length * 4);
  raw.set(fourccBytes('isom'), 0);
  new DataView(raw.buffer).setUint32(4, 0x200);
  brands.forEach((b, i) => raw.set(fourccBytes(b), 8 + i * 4));
  return serializeBoxes([{ type: 'ftyp', raw }]);
}

/**
 * MOV を MP4 に着せ替える。戻り値は Blob（元ファイルのスライスを含むのでメモリをほぼ使わない）。
 * できない場合は RemuxError を投げる（code で理由がわかる）。
 */
export async function remuxMovToMp4(file, probe) {
  const info = probe || await probeMovie(file);
  if (info.fragmented) throw new RemuxError('fragmented', '分割形式の動画は着せ替えできない');
  const top = info._top;
  const moovBox = info._moovBox;
  const { moov, hasAvc } = transformMoov(info._moovU8);

  const ftypBytes = buildFtyp(hasAvc);
  // 出力に残すトップレベルの箱（ftyp と wide は作り直し/削除）
  const keptTop = top.filter(b => b.type !== 'ftyp' && b.type !== 'wide');
  const tables = collectChunkTables(moov);
  const original = tables.map(readChunkOffsets);
  let use64 = tables.map(t => t.type === 'co64');

  for (let attempt = 0; attempt < 3; attempt++) {
    tables.forEach((t, i) => writeChunkOffsets(t, original[i], use64[i]));
    const moovSize = boxSize(moov);
    // 新しい配置を計算
    let cursor = ftypBytes.length;
    const layout = keptTop.map(b => {
      const size = b === moovBox ? moovSize : b.size;
      const item = { box: b, newStart: cursor };
      cursor += size;
      return item;
    });
    const dataBoxes = layout.filter(l => l.box !== moovBox);
    const mapOffset = off => {
      for (const l of dataBoxes) {
        if (off >= l.box.start && off < l.box.start + l.box.size) return l.newStart + (off - l.box.start);
      }
      throw new RemuxError('broken', 'データの位置が合わない');
    };
    let overflow = false;
    const mapped = original.map((offs, i) => {
      const m = offs.map(mapOffset);
      if (!use64[i] && m.some(x => x > 0xFFFFFFFF)) { use64[i] = true; overflow = true; }
      return m;
    });
    if (overflow) continue;
    tables.forEach((t, i) => writeChunkOffsets(t, mapped[i], use64[i]));
    const moovBytes = serializeBoxes([moov]);
    if (moovBytes.length !== moovSize) throw new RemuxError('internal', 'サイズ計算がずれた');
    const parts = [ftypBytes];
    for (const l of layout) {
      parts.push(l.box === moovBox ? moovBytes : file.slice(l.box.start, l.box.start + l.box.size));
    }
    return new Blob(parts, { type: 'video/mp4' });
  }
  throw new RemuxError('internal', '位置の計算が終わらない');
}
