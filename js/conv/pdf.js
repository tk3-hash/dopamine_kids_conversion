// レポドパ：PDF → 画像（pdf.js）
import { CANVAS_LIMIT, isIOS } from '../util.js';

const VENDOR = new URL('../../vendor/pdfjs/', import.meta.url).href;
let libPromise = null;

async function getLib() {
  if (!libPromise) {
    libPromise = import(VENDOR + 'pdf.min.js').then(lib => {
      lib.GlobalWorkerOptions.workerSrc = VENDOR + 'pdf.worker.min.js';
      return lib;
    }).catch(e => { libPromise = null; throw e; });
  }
  return libPromise;
}

// 日本語フォント用のCMapなどを1つのファイルにまとめた「パック」から読む
const packs = new Map();
function loadPack(name) {
  if (!packs.has(name)) {
    packs.set(name, fetch(VENDOR + name + '.pack').then(r => {
      if (!r.ok) throw new Error('PDF用の部品が読めん');
      return r.arrayBuffer();
    }).then(buf => {
      const v = new DataView(buf);
      const len = v.getUint32(4, true);
      const index = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, len)));
      const base = 8 + len;
      const map = new Map();
      for (const [k, [off, size]] of Object.entries(index)) map.set(k, new Uint8Array(buf, base + off, size));
      return map;
    }).catch(e => { packs.delete(name); throw e; }));
  }
  return packs.get(name);
}

class PackedCMapFactory {
  constructor() {}
  async fetch({ name }) {
    const pack = await loadPack('cmaps');
    const data = pack.get(name + '.bcmap');
    if (!data) throw new Error('CMapが見つからん: ' + name);
    return { cMapData: data.slice(), isCompressed: true };
  }
}
class PackedFontFactory {
  constructor() {}
  async fetch({ filename }) {
    const pack = await loadPack('standard_fonts');
    const data = pack.get(filename);
    if (!data) throw new Error('フォントが見つからん: ' + filename);
    return data.slice();
  }
}

export class PdfPasswordError extends Error {}

export async function openPdf(file) {
  const lib = await getLib();
  const data = new Uint8Array(await file.arrayBuffer());
  const task = lib.getDocument({
    data,
    CMapReaderFactory: PackedCMapFactory,
    StandardFontDataFactory: PackedFontFactory,
    isEvalSupported: false,
    useSystemFonts: true,
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (e) {
    if (e && (e.name === 'PasswordException' || /password/i.test(e.message || ''))) throw new PdfPasswordError('パスワード付きPDFは開けん…');
    throw new Error('PDFが開けんかった（壊れてるかも）');
  }
}

// 1ページを描く。scale は 72dpi 基準の倍率
export async function renderPdfPage(doc, pageNumber, scale, maxPixels) {
  const page = await doc.getPage(pageNumber);
  let viewport = page.getViewport({ scale });
  const limit = Math.min(maxPixels || CANVAS_LIMIT, isIOS ? 16_000_000 : CANVAS_LIMIT);
  const area = viewport.width * viewport.height;
  if (area > limit) viewport = page.getViewport({ scale: scale * Math.sqrt(limit / area) * 0.99 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
  return { canvas, width: canvas.width, height: canvas.height };
}

// 小さいプレビュー画像（推し選択用）
export async function pdfThumb(doc, pageNumber, width = 150) {
  const page = await doc.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const scale = (width * (window.devicePixelRatio > 1 ? 2 : 1)) / base.width;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.7));
  canvas.width = canvas.height = 0;
  return blob ? URL.createObjectURL(blob) : '';
}
