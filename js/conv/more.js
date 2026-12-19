// ドパガチャで足した変換：文字コード、Word→TXT、PDF→テキスト、Excel→PDF、表→Excel
import { checkCancel, loadScript } from '../util.js';
import { encodeSJIS, buildXlsx } from './lab.js';

// ───────── 文字コード ─────────
// enc: 'utf8bom'（Excelで文字化けしない）| 'utf8' | 'sjis'
export function encodeOut(str, enc) {
  const s = str.replace(/^\uFEFF/, '');
  if (enc === 'sjis') return encodeSJIS(s);
  const body = new TextEncoder().encode(s);
  if (enc !== 'utf8bom') return body;
  const out = new Uint8Array(body.length + 3);
  out.set([0xEF, 0xBB, 0xBF]);
  out.set(body, 3);
  return out;
}
export const ENC_LABEL = { utf8bom: 'UTF-8（BOM付き）', utf8: 'UTF-8', sjis: 'Shift_JIS' };

// ───────── Word → TXT ─────────
export async function docxToText(file) {
  if (!window.JSZip) await loadScript(new URL('../../vendor/jszip/jszip.min.js', import.meta.url).href);
  let zip;
  try { zip = await window.JSZip.loadAsync(await file.arrayBuffer()); } catch { throw new Error('Wordファイルが読めんかった（.docxで保存されてるか確認してな）'); }
  const part = zip.file('word/document.xml');
  if (!part) throw new Error('Wordの中身が見つからん');
  const doc = new DOMParser().parseFromString(await part.async('string'), 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('Wordの中身が空っぽ');
  const out = [];
  const para = p => {
    let t = '';
    const walk = n => {
      for (const c of n.childNodes) {
        if (c.nodeType !== 1) continue;
        if (c.namespaceURI === W) {
          if (c.localName === 't') { t += c.textContent; continue; }
          if (c.localName === 'tab') { t += '\t'; continue; }
          if (c.localName === 'br' || c.localName === 'cr') { t += '\n'; continue; }
          if (c.localName === 'p') { if (t) { out.push(t); t = ''; } para(c); continue; }
          if (c.localName === 'tbl') { if (t) { out.push(t); t = ''; } table(c); continue; }
          if (c.localName === 'delText' || c.localName === 'instrText') continue;
        }
        walk(c);
      }
    };
    walk(p);
    out.push(t);
  };
  // 表は1行をタブ区切りにする
  const table = tbl => {
    for (const tr of tbl.getElementsByTagNameNS(W, 'tr')) {
      if (tr.closest && tr.parentNode !== tbl) continue;
      const cells = [];
      for (const tc of tr.childNodes) {
        if (tc.nodeType !== 1 || tc.localName !== 'tc') continue;
        const tmp = [];
        for (const p of tc.getElementsByTagNameNS(W, 'p')) tmp.push([...p.getElementsByTagNameNS(W, 't')].map(n => n.textContent).join(''));
        cells.push(tmp.join(' '));
      }
      out.push(cells.join('\t'));
    }
  };
  for (const c of body.childNodes) {
    if (c.nodeType !== 1) continue;
    if (c.localName === 'p') para(c);
    else if (c.localName === 'tbl') table(c);
    else if (c.localName === 'sdt') para(c);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\r\n') + '\r\n';
}

// ───────── PDF → テキスト ─────────
export async function pdfToText(doc, pages, { signal, onProgress } = {}) {
  const out = [];
  let chars = 0;
  for (const [i, n] of pages.entries()) {
    checkCancel(signal);
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    let line = '';
    const lines = [];
    let lastY = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      const y = it.transform ? Math.round(it.transform[5]) : null;
      if (lastY != null && y != null && Math.abs(y - lastY) > 2 && line) { lines.push(line); line = ''; }
      line += it.str;
      if (it.hasEOL) { lines.push(line); line = ''; }
      lastY = y;
      chars += it.str.trim().length;
    }
    if (line) lines.push(line);
    if (pages.length > 1) out.push(`――― ${n}ページ ―――`);
    out.push(...lines.map(l => l.replace(/\s+$/, '')));
    out.push('');
    onProgress && onProgress((i + 1) / pages.length);
  }
  return { text: out.join('\r\n'), empty: chars === 0 };
}

// ───────── Excel → PDF（表を見た目どおりに写し取る） ─────────
export async function excelToPdf(sheetToHTML, key, names, { speed, signal, onProgress } = {}) {
  const word = await import('./word.js');
  const { html2canvas, jsPDF } = await word.libs();
  const host = document.createElement('div');
  host.className = 'sheet-host';
  host.lang = 'ja';
  document.body.appendChild(host);
  const prevLineHeight = document.body.style.lineHeight;
  document.body.style.lineHeight = 'normal';
  const prevScroll = window.scrollY;
  try {
    const scale = speed === 'quality' ? 2.5 : 1.5;
    const jpegQ = speed === 'quality' ? 0.92 : 0.82;
    // A4横（96dpi）。表が広ければページの幅を表に合わせる
    const A4W = 1123, A4H = 794, M = 36;
    let pdf = null, pages = 0;
    for (const [si, name] of names.entries()) {
      checkCancel(signal);
      host.innerHTML = `<div class="sheet-title"></div>${await sheetToHTML(key, name)}`;
      host.querySelector('.sheet-title').textContent = name;
      const table = host.querySelector('table');
      if (!table || !table.rows.length) continue;
      window.scrollTo(0, 0);
      const pageW = Math.max(A4W, host.scrollWidth + M * 2);
      const pageH = Math.round(pageW * A4H / A4W);
      host.style.width = `${pageW - M * 2}px`;
      const rect = host.getBoundingClientRect();
      const fullH = host.scrollHeight;
      const canvas = await html2canvas(host, {
        scale, backgroundColor: '#ffffff', logging: false, useCORS: true,
        x: rect.left + window.scrollX, y: rect.top + window.scrollY, width: pageW - M * 2, height: fullH,
        windowWidth: Math.max(window.innerWidth, pageW + 40), windowHeight: Math.max(window.innerHeight, fullH + 100),
      });
      const contentH = (pageH - M * 2) * scale;
      let y = 0;
      while (y < canvas.height - 1) {
        checkCancel(signal);
        let h = Math.min(contentH, canvas.height - y);
        const slice = document.createElement('canvas');
        slice.width = canvas.width;
        slice.height = Math.ceil(h);
        slice.getContext('2d').drawImage(canvas, 0, -y);
        // 行の途中で切らないよう、白い行（罫線のすき間）を探す
        if (y + h < canvas.height - 1) {
          const cut = word.findCut(slice, h * 0.6);
          if (cut > h * 0.6 && cut < h) h = cut;
        }
        const pieceC = word.cropCanvas(slice, h);
        const wPt = pageW * 0.75, hPt = pageH * 0.75;
        if (!pdf) pdf = new jsPDF({ unit: 'pt', format: [wPt, hPt], orientation: 'l', compress: true });
        else pdf.addPage([wPt, hPt], 'l');
        const bytes = await word.canvasJpegBytes(pieceC, jpegQ);
        pdf.addImage(bytes, 'JPEG', M * 0.75, M * 0.75, (pageW - M * 2) * 0.75, (h / scale) * 0.75, undefined, 'FAST');
        pages++;
        y += h;
        slice.width = slice.height = 0;
      }
      canvas.width = canvas.height = 0;
      onProgress && onProgress((si + 1) / names.length);
    }
    if (!pdf) throw new Error('シートが空っぽ');
    return { blob: pdf.output('blob'), pages };
  } finally {
    host.remove();
    document.body.style.lineHeight = prevLineHeight;
    window.scrollTo(0, prevScroll);
  }
}

// ───────── 表 → Excel ─────────
export async function rowsToXlsx(rows, sheetBase) {
  return buildXlsx({ sheetBase, rows: rows.map(r => r.map(v => (v == null ? '' : String(v)))), strict: true });
}
