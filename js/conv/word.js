// レポドパ：Word（.docx）→ PDF
// docx-preview でページを組み立て、html2canvas で1ページずつ写し取って PDF に貼る方式。
import { loadScript, checkCancel } from '../util.js';

const V = new URL('../../vendor/', import.meta.url).href;
const PT_PER_PX = 0.75;

export async function libs() {
  await loadScript(V + 'jszip/jszip.min.js');
  await loadScript(V + 'docx-preview/docx-preview.min.js');
  await loadScript(V + 'html2canvas/html2canvas.min.js');
  await loadScript(V + 'jspdf/jspdf.umd.min.js');
  return { docx: window.docx, html2canvas: window.html2canvas, jsPDF: window.jspdf.jsPDF };
}

async function waitImages(root) {
  const imgs = [...root.querySelectorAll('img')];
  await Promise.all(imgs.map(img => (img.complete ? null : new Promise(r => { img.onload = img.onerror = r; }))));
}

// 空白の行（ほぼ白い行）を下から探して、文字の途中で切らないようにする
export function findCut(canvas, minRow) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const start = Math.max(0, Math.floor(minRow));
  if (h - start < 2) return h;
  const data = ctx.getImageData(0, start, w, h - start).data;
  for (let y = h - start - 1; y >= 0; y--) {
    let blank = true;
    const row = y * w * 4;
    for (let x = 0; x < w; x += 2) {
      const i = row + x * 4;
      if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) { blank = false; break; }
    }
    if (blank) return start + y + 1;
  }
  return h;
}

export function cropCanvas(canvas, height) {
  if (height >= canvas.height) return canvas;
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = Math.max(1, Math.floor(height));
  c.getContext('2d').drawImage(canvas, 0, 0);
  return c;
}

export async function canvasJpegBytes(canvas, q) {
  const blob = await new Promise(r => canvas.toBlob(r, 'image/jpeg', q));
  if (!blob) throw new Error('ページの書き出しに失敗（メモリ不足かも）');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function docxToPdf(file, { speed, signal, onProgress } = {}) {
  const { docx, html2canvas, jsPDF } = await libs();
  checkCancel(signal);
  const host = document.createElement('div');
  host.className = 'docx-host';
  host.lang = 'ja';
  document.body.appendChild(host);
  const prevScroll = window.scrollY;
  // html2canvas は body の行間で文字の高さを測るので、測り間違えないよう一時的に標準へ
  const prevLineHeight = document.body.style.lineHeight;
  document.body.style.lineHeight = 'normal';
  try {
    const buf = await file.arrayBuffer();
    try {
      await docx.renderAsync(buf, host, host, {
        className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
        breakPages: true, ignoreLastRenderedPageBreak: false, experimental: true, trimXmlDeclaration: true,
        useBase64URL: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true,
        renderComments: false, debug: false,
      });
    } catch (e) {
      throw new Error('Wordファイルが読めんかった（.docxで保存されてるか確認してな）');
    }
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await waitImages(host);
    window.scrollTo(0, 0);
    const sections = [...host.querySelectorAll('section.docx')];
    if (!sections.length) throw new Error('Wordの中身が空っぽ');

    const scale = speed === 'quality' ? 3 : 1.6;
    const jpegQ = speed === 'quality' ? 0.92 : 0.8;
    const totalHeight = sections.reduce((s, sec) => s + sec.offsetHeight, 0) || 1;
    let doneHeight = 0;
    let pdf = null;
    let pages = 0;
    const docH = Math.max(document.documentElement.scrollHeight, host.scrollHeight + 100);
    const winW = Math.max(window.innerWidth, host.scrollWidth + 40);

    const addPage = async (canvas, pageWpx, pageHpx, offsetYpx, drawHpx) => {
      const wPt = pageWpx * PT_PER_PX, hPt = pageHpx * PT_PER_PX;
      const orientation = wPt > hPt ? 'l' : 'p';
      if (!pdf) pdf = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation, compress: true });
      else pdf.addPage([wPt, hPt], orientation);
      const bytes = await canvasJpegBytes(canvas, jpegQ);
      pdf.addImage(bytes, 'JPEG', 0, offsetYpx * PT_PER_PX, wPt, drawHpx * PT_PER_PX, undefined, 'FAST');
      pages++;
    };

    for (const sec of sections) {
      checkCancel(signal);
      const cs = getComputedStyle(sec);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      const rect = sec.getBoundingClientRect();
      const left = rect.left + window.scrollX;
      const top = rect.top + window.scrollY;
      const pageW = sec.offsetWidth;
      const pageH = parseFloat(cs.minHeight) || pageW * Math.SQRT2;
      const totalH = sec.offsetHeight;
      const shot = (y, h) => html2canvas(sec, {
        scale, backgroundColor: '#ffffff', logging: false, useCORS: true, imageTimeout: 15000,
        x: left, width: pageW, y: top + y, height: h, windowWidth: winW, windowHeight: docH,
      });

      if (totalH <= pageH + 2) {
        const c = await shot(0, totalH);
        await addPage(c, pageW, Math.max(pageH, totalH), 0, totalH);
        c.width = c.height = 0;
        doneHeight += totalH;
        onProgress && onProgress(Math.min(0.98, doneHeight / totalHeight));
        continue;
      }
      // 1つの区切りが長い → 余白を保ちながら複数ページに分ける
      let y = 0;
      let first = true;
      while (y < totalH - padBottom - 1) {
        checkCancel(signal);
        const avail = first ? pageH - padBottom : pageH - padTop - padBottom;
        const remaining = totalH - y;
        const isLast = remaining <= avail + padBottom;
        const h = isLast ? remaining : avail;
        const c = await shot(y, h);
        let cutPx = c.height;
        if (!isLast) cutPx = findCut(c, c.height * 0.72);
        const piece = cropCanvas(c, cutPx);
        const cutCss = cutPx / scale;
        await addPage(piece, pageW, pageH, first ? 0 : padTop, cutCss);
        if (piece !== c) piece.width = piece.height = 0;
        c.width = c.height = 0;
        y += Math.max(1, cutCss);
        first = false;
        onProgress && onProgress(Math.min(0.98, (doneHeight + y) / totalHeight));
        if (isLast) break;
      }
      doneHeight += totalH;
    }
    if (!pdf) throw new Error('ページが作れんかった');
    return { blob: pdf.output('blob'), pages };
  } finally {
    host.remove();
    document.body.style.lineHeight = prevLineHeight;
    window.scrollTo(0, prevScroll);
  }
}
