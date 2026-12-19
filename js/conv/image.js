// 画像：PNG・JPG・WebP・HEIC・AVIF・GIF・BMP → PNG・JPG・WebP・AVIF・GIF・BMP・PDF
import { WorkerClient, CANVAS_LIMIT, checkCancel, loadScript } from '../util.js';

export const imageWorker = new WorkerClient(new URL('../workers/image-worker.js', import.meta.url), { type: 'module' });

const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif', bmp: 'image/bmp' };
export const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp', avif: 'avif', gif: 'gif', bmp: 'bmp' };
export const LOSSY = new Set(['jpeg', 'webp', 'avif']);

// 中身の先頭バイトで種類を判定（拡張子より確実）
export function sniffImage(u8, ext) {
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) return 'png';
  if (u8[0] === 0xFF && u8[1] === 0xD8) return 'jpeg';
  if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50) return 'webp';
  if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return 'gif';
  if (u8[0] === 0x42 && u8[1] === 0x4D) return 'bmp';
  if (u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) {
    const brand = String.fromCharCode(u8[8], u8[9], u8[10], u8[11]);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1', 'heif'].includes(brand)) return 'heic';
  }
  return { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', webp: 'webp', heic: 'heic', heif: 'heic', avif: 'avif', gif: 'gif', bmp: 'bmp' }[ext] || null;
}

// ヘッダーだけ読んで縦横を知る（予想時間用）
export function imageSize(u8, kind) {
  try {
    const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (kind === 'png') return { width: v.getUint32(16), height: v.getUint32(20) };
    if (kind === 'gif') return { width: v.getUint16(6, true), height: v.getUint16(8, true) };
    if (kind === 'bmp') return { width: Math.abs(v.getInt32(18, true)), height: Math.abs(v.getInt32(22, true)) };
    if (kind === 'webp') {
      const chunk = String.fromCharCode(u8[12], u8[13], u8[14], u8[15]);
      if (chunk === 'VP8X') return { width: 1 + (u8[24] | u8[25] << 8 | u8[26] << 16), height: 1 + (u8[27] | u8[28] << 8 | u8[29] << 16) };
      if (chunk === 'VP8 ') return { width: v.getUint16(26, true) & 0x3FFF, height: v.getUint16(28, true) & 0x3FFF };
      if (chunk === 'VP8L') { const b = v.getUint32(21, true); return { width: (b & 0x3FFF) + 1, height: ((b >> 14) & 0x3FFF) + 1 }; }
    }
    if (kind === 'jpeg') {
      let pos = 2, orientation = 1, size = null;
      while (pos + 9 < u8.length) {
        if (u8[pos] !== 0xFF) break;
        const marker = u8[pos + 1];
        const len = v.getUint16(pos + 2);
        if (marker === 0xE1 && u8[pos + 4] === 0x45 && u8[pos + 5] === 0x78) {
          const tiff = pos + 10;
          const le = v.getUint16(tiff) === 0x4949;
          const ifd = tiff + v.getUint32(tiff + 4, le);
          const count = v.getUint16(ifd, le);
          for (let i = 0; i < count; i++) {
            const e = ifd + 2 + i * 12;
            if (v.getUint16(e, le) === 0x0112) orientation = v.getUint16(e + 8, le);
          }
        }
        if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
          size = { height: v.getUint16(pos + 5), width: v.getUint16(pos + 7) };
          break;
        }
        pos += 2 + len;
      }
      if (size && orientation >= 5) return { width: size.height, height: size.width };
      return size;
    }
  } catch { /* わからなくてもOK */ }
  return null;
}

let webpNative;
function canNativeWebp() {
  if (webpNative === undefined) {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    webpNative = c.toDataURL('image/webp').startsWith('data:image/webp');
  }
  return webpNative;
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: false });
  if (!ctx) throw new Error('キャンバスが作れん（メモリ不足かも）');
  return { canvas: c, ctx };
}
export function releaseCanvas(c) {
  if (c && c.width !== undefined) { c.width = 0; c.height = 0; }
}

// ---------- 読み込み ----------
async function openSource(file, kind) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    return { bitmap, width: bitmap.width, height: bitmap.height };
  } catch { /* ブラウザが読めない形式（AndroidのHEICなど）→ 自前で読む */ }
  const raw = await wasmDecode(file, kind);
  return { raw, width: raw.width, height: raw.height };
}

async function wasmDecode(file, kind) {
  const buffer = await file.arrayBuffer();
  const r = await imageWorker.call('decode', { kind, buffer }, [buffer]);
  return { data: r.data, width: r.width, height: r.height };
}

async function rawResize(raw, w, h) {
  if (raw.width === w && raw.height === h) return raw;
  const data = raw.data;
  const r = await imageWorker.call('resize', { data: data.buffer, width: raw.width, height: raw.height, toWidth: w, toHeight: h }, [data.buffer]);
  return { data: r.data, width: w, height: h };
}

// 指定サイズの絵を作る。キャンバスで間に合えば canvas、無理なら生の画素（raw）を返す
async function render(src, file, kind, w, h, { highQuality, whiteBg }) {
  if (w * h <= CANVAS_LIMIT) {
    let source, sw, sh, temp = null;
    if (src.bitmap) { source = src.bitmap; sw = src.width; sh = src.height; }
    else {
      let raw = src.raw;
      if (raw.width * raw.height > CANVAS_LIMIT) raw = await rawResize({ ...raw, data: raw.data.slice() }, w, h);
      const t = makeCanvas(raw.width, raw.height);
      t.ctx.putImageData(new ImageData(new Uint8ClampedArray(raw.data.buffer, raw.data.byteOffset, raw.width * raw.height * 4), raw.width, raw.height), 0, 0);
      source = t.canvas; sw = raw.width; sh = raw.height; temp = t.canvas;
    }
    // きれいモードは半分ずつ縮めてギザギザを防ぐ
    let cur = source, cw = sw, ch = sh;
    const temps = temp ? [temp] : [];
    if (highQuality) {
      while (cw / 2 >= w && ch / 2 >= h && cw > 2 && ch > 2) {
        const nw = Math.max(w, Math.floor(cw / 2)), nh = Math.max(h, Math.floor(ch / 2));
        const t = makeCanvas(nw, nh);
        t.ctx.imageSmoothingEnabled = true;
        t.ctx.imageSmoothingQuality = 'high';
        t.ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
        cur = t.canvas; cw = nw; ch = nh;
        temps.push(t.canvas);
      }
    }
    const out = makeCanvas(w, h);
    if (whiteBg) { out.ctx.fillStyle = '#fff'; out.ctx.fillRect(0, 0, w, h); }
    out.ctx.imageSmoothingEnabled = true;
    out.ctx.imageSmoothingQuality = highQuality ? 'high' : 'medium';
    out.ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, w, h);
    temps.forEach(releaseCanvas);
    return { canvas: out.canvas, width: w, height: h };
  }
  // 巨大画像：キャンバスを使わず画素のまま処理
  let raw = src.raw ? { ...src.raw, data: src.raw.data.slice() } : await wasmDecode(file, kind);
  raw = await rawResize(raw, w, h);
  return { raw, width: w, height: h };
}

function canvasToBlob(canvas, mime, q) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('画像の書き出しに失敗（メモリ不足かも）'))), mime, q);
  });
}

// 絵 → ファイル。fast はブラウザ内蔵、quality は高圧縮エンジン（mozjpeg / libwebp / oxipng）
// GIF（256色）とBMP（24bit）は画面側で書く
let gifenc = null;
function pixelsOf(r) {
  if (r.canvas) return r.canvas.getContext('2d').getImageData(0, 0, r.width, r.height).data;
  return r.raw.data;
}
async function encodeGif(r) {
  if (!gifenc) gifenc = await import(new URL('../../vendor/gifenc/gifenc.esm.js', import.meta.url).href);
  const { GIFEncoder, quantize, applyPalette } = gifenc;
  const data = pixelsOf(r);
  const palette = quantize(data, 256, { format: 'rgba4444', oneBitAlpha: true });
  const index = applyPalette(data, palette, 'rgba4444');
  const ti = palette.findIndex(c => c.length > 3 && c[3] === 0);
  const g = GIFEncoder();
  g.writeFrame(index, r.width, r.height, { palette, transparent: ti >= 0, transparentIndex: Math.max(0, ti) });
  g.finish();
  return new Blob([g.bytes()], { type: 'image/gif' });
}
function encodeBmp(r) {
  const data = pixelsOf(r);
  const w = r.width, h = r.height;
  const rowSize = Math.ceil(w * 3 / 4) * 4;
  const size = 54 + rowSize * h;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  const u8 = new Uint8Array(buf);
  u8[0] = 0x42; u8[1] = 0x4D;
  v.setUint32(2, size, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true);
  v.setInt32(18, w, true); v.setInt32(22, h, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true);
  v.setUint32(34, rowSize * h, true); v.setInt32(38, 2835, true); v.setInt32(42, 2835, true);
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4;
    let dst = 54 + y * rowSize;
    for (let x = 0; x < w; x++) {
      const i = src + x * 4;
      const a = data[i + 3] / 255; // 透明な部分は白にする
      u8[dst++] = Math.round(data[i + 2] * a + 255 * (1 - a));
      u8[dst++] = Math.round(data[i + 1] * a + 255 * (1 - a));
      u8[dst++] = Math.round(data[i] * a + 255 * (1 - a));
    }
  }
  return new Blob([buf], { type: 'image/bmp' });
}

export async function encodeRendered(r, format, quality, speed) {
  const effort = speed === 'quality' ? 'quality' : 'fast';
  if (format === 'gif') return encodeGif(r);
  if (format === 'bmp') return encodeBmp(r);
  if (r.canvas && effort === 'fast' && format !== 'avif' && (format !== 'webp' || canNativeWebp())) {
    return canvasToBlob(r.canvas, MIME[format], format === 'png' ? undefined : quality / 100);
  }
  let data;
  if (r.canvas) {
    const ctx = r.canvas.getContext('2d');
    data = ctx.getImageData(0, 0, r.width, r.height).data;
  } else {
    data = r.raw.data.slice();
  }
  const buf = await imageWorker.call('encode', { format, data: data.buffer, width: r.width, height: r.height, quality, effort }, [data.buffer]);
  return new Blob([buf], { type: MIME[format] });
}

function releaseRendered(r) {
  if (r && r.canvas) releaseCanvas(r.canvas);
}

export function targetSize(srcW, srcH, opts) {
  let w = srcW, h = srcH;
  if (opts.sizeMode === 'pct') {
    const p = Math.min(100, Math.max(1, Number(opts.pct) || 100));
    w = Math.max(1, Math.round(srcW * p / 100));
    h = Math.max(1, Math.round(srcH * p / 100));
  } else if (opts.sizeMode === 'width') {
    const want = Math.max(1, Math.round(Number(opts.width) || srcW));
    if (want < srcW) { w = want; h = Math.max(1, Math.round(srcH * want / srcW)); }
  }
  return { width: w, height: h };
}

/**
 * 画像を1枚変換する
 * opts: { target:'png'|'jpeg'|'webp', quality:1-100, sizeMode:'keep'|'pct'|'width'|'giga', pct, width, gigaBytes, speed }
 */
export async function convertImage(file, kind, opts, { signal, onProgress } = {}) {
  const notes = [];
  const src = await openSource(file, kind);
  checkCancel(signal);
  const highQuality = opts.speed === 'quality';
  const whiteBg = opts.target === 'jpeg' || opts.target === 'bmp';
  let { width: w, height: h } = targetSize(src.width, src.height, opts);
  if (opts.sizeMode === 'width' && Number(opts.width) > src.width) notes.push(`元が横${src.width}pxやから、大きくはせずそのままにしたで`);

  try {
    if (opts.sizeMode !== 'giga') {
      onProgress && onProgress(0.3);
      const r = await render(src, file, kind, w, h, { highQuality, whiteBg });
      checkCancel(signal);
      onProgress && onProgress(0.6);
      const blob = await encodeRendered(r, opts.target, opts.quality, opts.speed);
      releaseRendered(r);
      return { blob, width: w, height: h, notes };
    }

    // ---- ギガ節約：目標サイズに収まるまで画質→大きさの順に下げる ----
    const T = Math.max(1024, Number(opts.gigaBytes) || 1024 * 1024);
    const lossy = LOSSY.has(opts.target);
    const steps = highQuality ? 7 : 5;
    let best = null, bestQ = null;
    for (let round = 0; round < 8 && !best; round++) {
      checkCancel(signal);
      const r = await render(src, file, kind, w, h, { highQuality, whiteBg });
      onProgress && onProgress(Math.min(0.95, 0.1 + round * 0.12));
      if (!lossy) {
        const b = await encodeRendered(r, opts.target, 100, opts.speed);
        releaseRendered(r);
        if (b.size <= T) { best = b; break; }
        const f = Math.max(0.3, Math.sqrt(T / b.size) * 0.95);
        w = Math.max(1, Math.floor(w * f)); h = Math.max(1, Math.floor(h * f));
        continue;
      }
      const hiQ = 92;
      const hi = await encodeRendered(r, opts.target, hiQ, opts.speed);
      if (hi.size <= T) { best = hi; bestQ = hiQ; releaseRendered(r); break; }
      const loQ = 35;
      const lo = await encodeRendered(r, opts.target, loQ, opts.speed);
      if (lo.size > T) {
        releaseRendered(r);
        const f = Math.max(0.3, Math.sqrt(T / lo.size) * 0.9);
        w = Math.max(1, Math.floor(w * f)); h = Math.max(1, Math.floor(h * f));
        continue;
      }
      let a = loQ, bq = hiQ, okBlob = lo, okQ = loQ;
      for (let i = 0; i < steps && bq - a > 1; i++) {
        checkCancel(signal);
        const mid = Math.round((a + bq) / 2);
        const b = await encodeRendered(r, opts.target, mid, opts.speed);
        if (b.size <= T) { a = mid; okBlob = b; okQ = mid; } else bq = mid;
        onProgress && onProgress(Math.min(0.95, 0.3 + i * 0.09));
      }
      releaseRendered(r);
      best = okBlob; bestQ = okQ;
    }
    if (!best) throw new Error('目標サイズが小さすぎて収まらんかった');
    const shrunk = w !== src.width || h !== src.height;
    notes.push(`ギガ節約：${lossy ? `画質${bestQ}` : '画質はそのまま'}${shrunk ? `、${w}×${h}px` : ''}で収めたで`);
    return { blob: best, width: w, height: h, notes };
  } finally {
    if (src.bitmap) src.bitmap.close();
  }
}

// 画像 → PDF。items: [{ file, kind, opts }]。1枚＝1ページ（ページの大きさは画像に合わせる）
export async function imagesToPdf(items, { signal, onProgress } = {}) {
  await loadScript(new URL('../../vendor/jspdf/jspdf.umd.min.js', import.meta.url).href);
  const { jsPDF } = window.jspdf;
  let pdf = null;
  for (const [i, it] of items.entries()) {
    checkCancel(signal);
    const src = await openSource(it.file, it.kind);
    try {
      const { width: w, height: h } = targetSize(src.width, src.height, it.opts);
      const r = await render(src, it.file, it.kind, w, h, { highQuality: it.opts.speed === 'quality', whiteBg: true });
      const blob = await encodeRendered(r, 'jpeg', it.opts.quality || 85, it.opts.speed);
      releaseRendered(r);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const wPt = w * 0.75, hPt = h * 0.75;
      const orientation = wPt > hPt ? 'l' : 'p';
      if (!pdf) pdf = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation, compress: true });
      else pdf.addPage([wPt, hPt], orientation);
      pdf.addImage(bytes, 'JPEG', 0, 0, wPt, hPt, undefined, 'FAST');
    } finally {
      if (src.bitmap) src.bitmap.close();
    }
    onProgress && onProgress((i + 1) / items.length);
  }
  return pdf.output('blob');
}
