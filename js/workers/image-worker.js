// 画像の重い処理（HEIC読み込み・高品質圧縮・巨大画像のリサイズ）を裏で動かすWorker
const V = new URL('../../vendor/', import.meta.url).href;

let heifLib = null;
let mozEnc = null, mozDec = null, webpEnc = null, webpDec = null, oxipng = null, pngCodec = null, avifEnc = null, avifDec = null;

async function hasSimd() {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch { return false; }
}

async function getHeif() {
  if (!heifLib) {
    const mod = await import(V + 'libheif/libheif-bundle.js');
    heifLib = mod.default();
  }
  return heifLib;
}
async function getMozEnc() {
  if (!mozEnc) mozEnc = (await import(V + 'jsquash/mozjpeg_enc.js')).default({ noInitialRun: true });
  return mozEnc;
}
async function getMozDec() {
  if (!mozDec) mozDec = (await import(V + 'jsquash/mozjpeg_dec.js')).default({ noInitialRun: true });
  return mozDec;
}
async function getWebpEnc() {
  if (!webpEnc) {
    const simd = await hasSimd();
    const mod = await import(V + (simd ? 'jsquash/webp_enc_simd.js' : 'jsquash/webp_enc.js'));
    webpEnc = mod.default({ noInitialRun: true });
  }
  return webpEnc;
}
async function getWebpDec() {
  if (!webpDec) webpDec = (await import(V + 'jsquash/webp_dec.js')).default({ noInitialRun: true });
  return webpDec;
}
async function getAvifEnc() {
  if (!avifEnc) avifEnc = (await import(V + 'jsquash/avif_enc.js')).default({ noInitialRun: true });
  return avifEnc;
}
async function getAvifDec() {
  if (!avifDec) avifDec = (await import(V + 'jsquash/avif_dec.js')).default({ noInitialRun: true });
  return avifDec;
}
async function getOxipng() {
  if (!oxipng) {
    oxipng = (async () => {
      const mod = await import(V + 'jsquash/squoosh_oxipng.js');
      await mod.default();
      return mod;
    })();
  }
  return oxipng;
}
async function getPng() {
  if (!pngCodec) {
    pngCodec = (async () => {
      const mod = await import(V + 'jsquash/squoosh_png.js');
      await mod.default();
      return mod;
    })();
  }
  return pngCodec;
}

// ---------- 読み込み ----------
async function decode(kind, buffer) {
  const u8 = new Uint8Array(buffer);
  if (kind === 'heic') {
    const lib = await getHeif();
    const decoder = new lib.HeifDecoder();
    const images = decoder.decode(u8);
    if (!images || !images.length) throw new Error('HEICが読めんかった');
    const img = images.find(i => i.is_primary && i.is_primary()) || images[0];
    const w = img.get_width(), h = img.get_height();
    const data = new Uint8ClampedArray(w * h * 4);
    await new Promise((resolve, reject) => {
      img.display({ data, width: w, height: h }, d => (d ? resolve() : reject(new Error('HEICの展開に失敗'))));
    });
    for (const i of images) { try { i.free(); } catch { /* */ } }
    return { data, width: w, height: h };
  }
  if (kind === 'avif') {
    const m = await getAvifDec();
    const img = m.decode(u8, 8);
    if (!img) throw new Error('AVIFが読めんかった');
    return { data: img.data, width: img.width, height: img.height };
  }
  if (kind === 'jpeg') {
    const m = await getMozDec();
    const img = m.decode(u8, true); // true = EXIFの向きどおりに回転して読む
    if (!img) throw new Error('JPEGが読めんかった');
    return { data: img.data, width: img.width, height: img.height };
  }
  if (kind === 'webp') {
    const m = await getWebpDec();
    const img = m.decode(u8);
    if (!img) throw new Error('WebPが読めんかった');
    return { data: img.data, width: img.width, height: img.height };
  }
  if (kind === 'png') {
    const m = await getPng();
    const img = m.decode(u8);
    if (!img) throw new Error('PNGが読めんかった');
    return { data: img.data, width: img.width, height: img.height };
  }
  throw new Error('知らない画像形式');
}

// ---------- 縮小（メモリを食わない流し込み方式・アルファ考慮） ----------
function weights(srcSize, dstSize) {
  const scale = srcSize / dstSize;
  const support = Math.max(1, scale);
  const list = new Array(dstSize);
  for (let d = 0; d < dstSize; d++) {
    const center = (d + 0.5) * scale - 0.5;
    const left = Math.max(0, Math.ceil(center - support));
    const right = Math.min(srcSize - 1, Math.floor(center + support));
    const ws = [];
    let sum = 0;
    for (let i = left; i <= right; i++) {
      const wgt = Math.max(0, 1 - Math.abs(i - center) / support);
      ws.push(wgt);
      sum += wgt;
    }
    if (sum <= 0) { list[d] = { left: Math.min(srcSize - 1, Math.max(0, Math.round(center))), w: new Float32Array([1]) }; continue; }
    list[d] = { left, w: new Float32Array(ws.map(x => x / sum)) };
  }
  return list;
}

function resample(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src;
  const hw = weights(sw, dw);
  const vw = weights(sh, dh);
  const cache = new Map();
  const hrow = y => {
    let row = cache.get(y);
    if (row) return row;
    row = new Float32Array(dw * 4);
    const base = y * sw * 4;
    for (let x = 0; x < dw; x++) {
      const { left, w } = hw[x];
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < w.length; k++) {
        const p = base + (left + k) * 4;
        const al = src[p + 3] * w[k];
        r += src[p] * al; g += src[p + 1] * al; b += src[p + 2] * al; a += al;
      }
      const o = x * 4;
      row[o] = r; row[o + 1] = g; row[o + 2] = b; row[o + 3] = a;
    }
    cache.set(y, row);
    return row;
  };
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const { left, w } = vw[y];
    for (const key of cache.keys()) if (key < left) cache.delete(key);
    const acc = new Float32Array(dw * 4);
    for (let k = 0; k < w.length; k++) {
      const row = hrow(left + k);
      const wk = w[k];
      for (let i = 0; i < acc.length; i++) acc[i] += row[i] * wk;
    }
    const o = y * dw * 4;
    for (let x = 0; x < dw; x++) {
      const i = x * 4;
      const a = acc[i + 3];
      if (a > 0) {
        out[o + i] = acc[i] / a; out[o + i + 1] = acc[i + 1] / a; out[o + i + 2] = acc[i + 2] / a; out[o + i + 3] = a;
      }
    }
  }
  return out;
}

function flattenOnWhite(data) {
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    out[i] = data[i] * a + 255 * (1 - a);
    out[i + 1] = data[i + 1] * a + 255 * (1 - a);
    out[i + 2] = data[i + 2] * a + 255 * (1 - a);
    out[i + 3] = 255;
  }
  return out;
}

// ---------- 書き出し ----------
async function encode(format, data, width, height, quality, effort) {
  if (format === 'jpeg') {
    const m = await getMozEnc();
    const rgba = flattenOnWhite(data);
    const res = m.encode(rgba, width, height, {
      quality, baseline: false, arithmetic: false, progressive: effort !== 'fast', optimize_coding: true, smoothing: 0,
      color_space: 3, quant_table: 3, trellis_multipass: false, trellis_opt_zero: false, trellis_opt_table: false,
      trellis_loops: 1, auto_subsample: true, chroma_subsample: 2, separate_chroma_quality: false, chroma_quality: quality,
    });
    return res.buffer.slice(res.byteOffset, res.byteOffset + res.byteLength);
  }
  if (format === 'webp') {
    const m = await getWebpEnc();
    const res = m.encode(data, width, height, {
      quality, target_size: 0, target_PSNR: 0, method: effort === 'fast' ? 2 : 6, sns_strength: 50, filter_strength: 60,
      filter_sharpness: 0, filter_type: 1, partitions: 0, segments: 4, pass: 1, show_compressed: 0, preprocessing: 0,
      autofilter: 0, partition_limit: 0, alpha_compression: 1, alpha_filtering: 1, alpha_quality: 100, lossless: 0,
      exact: 0, image_hint: 0, emulate_jpeg_size: 0, thread_level: 0, low_memory: 0, near_lossless: 100,
      use_delta_palette: 0, use_sharp_yuv: effort === 'fast' ? 0 : 1,
    });
    if (!res) throw new Error('WebPの書き出しに失敗');
    return res.buffer.slice(res.byteOffset, res.byteOffset + res.byteLength);
  }
  if (format === 'avif') {
    const m = await getAvifEnc();
    const res = m.encode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height, {
      quality, qualityAlpha: -1, denoiseLevel: 0, tileColsLog2: 0, tileRowsLog2: 0, speed: effort === 'fast' ? 8 : 5,
      subsample: 1, chromaDeltaQ: false, sharpness: 0, tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false,
    });
    if (!res) throw new Error('AVIFの書き出しに失敗');
    return res.buffer.slice(res.byteOffset, res.byteOffset + res.byteLength);
  }
  if (format === 'png') {
    if (effort === 'fast') {
      const m = await getPng();
      const res = m.encode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height, 8);
      return res.buffer.slice(res.byteOffset, res.byteOffset + res.byteLength);
    }
    const m = await getOxipng();
    const res = m.optimise_raw(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width, height, 2, false, false);
    return res.buffer.slice(res.byteOffset, res.byteOffset + res.byteLength);
  }
  throw new Error('知らない書き出し形式');
}

self.onmessage = async e => {
  const msg = e.data;
  const { id, type } = msg;
  try {
    if (type === 'decode') {
      const r = await decode(msg.kind, msg.buffer);
      const data = r.data instanceof Uint8ClampedArray ? r.data : new Uint8ClampedArray(r.data);
      const copy = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength ? data : data.slice();
      self.postMessage({ id, ok: true, result: { width: r.width, height: r.height, data: copy } }, [copy.buffer]);
    } else if (type === 'resize') {
      const src = new Uint8ClampedArray(msg.data);
      const out = resample(src, msg.width, msg.height, msg.toWidth, msg.toHeight);
      const copy = out === src ? out.slice() : out;
      self.postMessage({ id, ok: true, result: { width: msg.toWidth, height: msg.toHeight, data: copy } }, [copy.buffer]);
    } else if (type === 'encode') {
      const data = new Uint8ClampedArray(msg.data);
      const buf = await encode(msg.format, data, msg.width, msg.height, msg.quality, msg.effort);
      self.postMessage({ id, ok: true, result: buf }, [buf]);
    } else {
      throw new Error('知らない命令');
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err && err.message) || String(err) });
  }
};
