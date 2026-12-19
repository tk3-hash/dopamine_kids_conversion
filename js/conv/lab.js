// ラボドパ：実験装置のファイルを、装置ソフトで出力したのと同じCSVにする
//  - XPS（SpecSurf 1.92 の .ssf）→ 全部入りCSV ＋ 領域ごとのCSV ＋ グラフ付きExcel
//  - FT-IR（Thermo OMNIC の .SPA）→ CSV
import { loadScript } from '../util.js';

// ───────── 数字の書き方（Windowsの装置ソフトと同じ） ─────────
const exp3 = x => (x < 0 ? '-' : '+') + String(Math.abs(x)).padStart(3, '0');
const stripZeros = s => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

// C言語の %g（有効数字6桁、指数は3桁）
export function fmtG(v) {
  if (v === 0) return Object.is(v, -0) ? '-0' : '0';
  if (!Number.isFinite(v)) return Number.isNaN(v) ? '-1.#IND' : (v > 0 ? '1.#INF' : '-1.#INF');
  const ex = v.toExponential(5);
  const X = parseInt(ex.slice(ex.indexOf('e') + 1), 10);
  if (X < -4 || X >= 6) return stripZeros(ex.slice(0, ex.indexOf('e'))) + 'e' + exp3(X);
  return stripZeros(v.toFixed(5 - X));
}
// C言語の %.6e（指数は3桁）
export function fmtE6(v) {
  const ex = v.toExponential(6);
  const i = ex.indexOf('e');
  return ex.slice(0, i) + 'e' + exp3(parseInt(ex.slice(i + 1), 10));
}

// ───────── Shift_JIS（cp932）で書き出す ─────────
let sjisMap = null;
function buildSjisMap() {
  const dec = new TextDecoder('shift_jis');
  const map = new Map();
  const later = [];
  const buf = new Uint8Array(2);
  for (let lead = 0x81; lead <= 0xFC; lead++) {
    if (lead > 0x9F && lead < 0xE0) continue;
    for (let trail = 0x40; trail <= 0xFC; trail++) {
      if (trail === 0x7F) continue;
      buf[0] = lead; buf[1] = trail;
      const s = dec.decode(buf);
      if (s.length !== 1 || s === '\uFFFD') continue;
      const p = (lead - (lead < 0xA0 ? 0x81 : 0xC1)) * 188 + trail - (trail < 0x7F ? 0x40 : 0x41);
      const code = (lead << 8) | trail;
      // NEC選定IBM拡張（ポインタ8272〜8835）は重複なので後回し（Windowsと同じ選び方）
      if (p >= 8272 && p <= 8835) later.push([s, code]);
      else if (!map.has(s)) map.set(s, code);
    }
  }
  for (const [s, code] of later) if (!map.has(s)) map.set(s, code);
  // Windowsで打つと出てくる似た文字（〜 ¢ £ ¬ ‖ —）も、Windowsと同じ字に寄せる
  const fit = { 0x301C: 0x8160, 0x00A2: 0x8191, 0x00A3: 0x8192, 0x00AC: 0x81CA, 0x2016: 0x8161, 0x2014: 0x815C, 0x00A6: 0xFA55 };
  for (const [u, code] of Object.entries(fit)) { const s = String.fromCodePoint(Number(u)); if (!map.has(s)) map.set(s, code); }
  return map;
}
export function encodeSJIS(str) {
  // ほぼASCIIなので、ASCIIだけならそのまま
  if (/^[\x00-\x7F]*$/.test(str)) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
    return out;
  }
  if (!sjisMap) sjisMap = buildSjisMap();
  const out = [];
  for (const ch of str) {
    let c = ch.codePointAt(0);
    if (c < 0x80) { out.push(c); continue; }
    if (c === 0xA5) { out.push(0x5C); continue; }
    if (c === 0x203E) { out.push(0x7E); continue; }
    if (c >= 0xFF61 && c <= 0xFF9F) { out.push(c - 0xFF61 + 0xA1); continue; }
    if (c === 0x2212) c = 0xFF0D;
    const code = sjisMap.get(String.fromCodePoint(c));
    if (code == null) out.push(0x3F); // 変換できない文字は ?
    else out.push(code >> 8, code & 0xFF);
  }
  return new Uint8Array(out);
}

// ───────── 読み取りの道具 ─────────
class Reader {
  constructor(buf) { this.u8 = new Uint8Array(buf); this.dv = new DataView(this.u8.buffer, this.u8.byteOffset, this.u8.byteLength); }
  get length() { return this.u8.length; }
  need(p, n) { if (p < 0 || p + n > this.u8.length) throw new RangeError('eof'); }
  u8at(p) { this.need(p, 1); return this.u8[p]; }
  u16(p) { this.need(p, 2); return this.dv.getUint16(p, true); }
  u32(p) { this.need(p, 4); return this.dv.getUint32(p, true); }
  f32(p) { this.need(p, 4); return this.dv.getFloat32(p, true); }
  f64(p) { this.need(p, 8); return this.dv.getFloat64(p, true); }
  ascii(p, n) { this.need(p, n); let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(this.u8[p + i]); return s; }
  sjis(p, n) { this.need(p, n); return new TextDecoder('shift_jis').decode(this.u8.subarray(p, p + n)); }
}

export function sniffLab(head) {
  const r = new Reader(head);
  if (r.length >= 8 && r.ascii(0, 8) === 'SpecSurf') return 'ssf';
  if (r.length >= 18 && r.ascii(0, 18) === 'Spectral Data File') return 'spa';
  return null;
}

// ───────── XPS（SpecSurf .ssf） ─────────
const WEEK = '日月火水木金土';

function parseRegion(r, p) {
  const ver = r.u16(p); p += 6;
  if (ver !== 5) throw new Error('ver');
  const elemLen = r.u8at(p); const elem = r.sjis(p + 1, elemLen); p += 1 + elemLen;
  const orbLen = r.u8at(p); const orb = r.sjis(p + 1, orbLen); p += 1 + orbLen;
  const startKE = r.f64(p), endKE = r.f64(p + 8), step = r.f64(p + 16), dwell = r.f64(p + 48);
  p += 64 + 1;
  const scans = r.u32(p), repeat = r.u32(p + 4), size = r.u32(p + 12);
  p += 24 + 16;
  const slen = r.u32(p + 4); p += 8;
  if (slen > 256) throw new Error('slen');
  p += slen;
  const shift = r.f64(p + 8); p += 16 + 4 + 16;
  const n = r.u32(p); p += 4;
  if (n !== size || n > 1000000 || n < 1) throw new Error('n');
  r.need(p, 8 * n);
  const data = new Float64Array(n);
  for (let k = 0; k < n; k++) data[k] = r.dv.getFloat64(p + 8 * k, true);
  p += 8 * n;
  return [{ elem, orb, startKE, endKE, step, dwell, scans, repeat, size, shift, data }, p];
}

export function parseSSF(buf) {
  const r = new Reader(buf);
  if (r.length < 0x200 || r.ascii(0, 8) !== 'SpecSurf') throw new Error('SpecSurfのファイルじゃないっぽい');
  // 領域の表はファイルによって位置がずれるので、全部きれいに読める場所を探す
  let regions = null;
  const max = Math.min(r.length - 4, 0x4000);
  for (let p = 0x40; p < max && !regions; p++) {
    const cnt = r.u32(p);
    if (cnt < 1 || cnt > 200) continue;
    try {
      let q = p + 4;
      const list = [];
      for (let i = 0; i < cnt; i++) { const [reg, nq] = parseRegion(r, q); list.push(reg); q = nq; }
      const tail = r.length - q;
      if (tail === 12 || (tail >= 0 && tail < 64)) regions = list;
    } catch { /* ここじゃない */ }
  }
  if (!regions) throw new Error('測定データの場所が見つからんかった');
  const hv = r.f64(0xa7);
  const opLen = r.u8at(0x26);
  const operator = r.sjis(0x27, opLen);
  // 測定日時（OLEの日付＝1899/12/30からの日数）
  const ms = Math.round(((r.f64(0x39) - 25569) * 86400000) / 1000) * 1000;
  const d = new Date(ms);
  const two = n => String(n).padStart(2, '0');
  const date = `${WEEK[d.getUTCDay()]} ${d.getUTCMonth() + 1} ${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} ${d.getUTCFullYear()}`;
  for (const reg of regions) {
    reg.be = new Float64Array(reg.size);
    for (let k = 0; k < reg.size; k++) reg.be[k] = hv - (reg.startKE + k * reg.step) - reg.shift;
    reg.title = [reg.elem, reg.orb].filter(Boolean).join(' ') || '';
  }
  // ファイル名につける元素名（Si 2p3/2 → Si2p、Wide → Wide）
  const used = new Map();
  regions.forEach((reg, i) => {
    let tag = (reg.elem + reg.orb).replace(/\s+/g, '').replace(/\d\/\d$/, '').replace(/[\\/:*?"<>|]/g, '');
    if (!tag) tag = String(i + 1);
    const seen = used.get(tag.toLowerCase()) || 0;
    used.set(tag.toLowerCase(), seen + 1);
    reg.tag = seen ? `${tag}_${seen + 1}` : tag;
    if (!reg.title) reg.title = reg.tag;
  });
  return { hv, operator, date, regions };
}

// CSVの行を作る（どの行が各領域のデータかも返す）
function xpsLines(x, fileName, pick) {
  const lines = [
    `Filename:       ${fileName}`,
    'Program:        SpecSurf 1.92',
    'Comment:        ',
    `Operator:       ${x.operator}`,
    `Date:           ${x.date}`,
    '',
    'Sample:         1/1',
  ];
  const ranges = [];
  const N = x.regions.length;
  for (const i of pick) {
    const r = x.regions[i];
    const n = r.size;
    lines.push('Point:          1/1', `Region:         ${i + 1}/${N}`, 'Level:          1/1',
      `Start:          ${fmtG(r.be[0])}`, `Finish:         ${fmtG(r.be[n - 1])}`, `Step:           ${fmtG(r.step)}`,
      `Dwell:          ${fmtG(r.dwell)}`, `Scans:          ${r.scans}`, `Repeat          ${r.repeat}`, `Size:           ${n}`, 'BE,Intensity');
    const first = lines.length;
    for (let k = 0; k < n; k++) lines.push(`${fmtG(r.be[k])},${fmtG(r.data[k])}`);
    ranges.push({ region: i, first, last: lines.length - 1 });
    lines.push('');
  }
  return { lines, ranges };
}

export function xpsCSV(x, fileName, pick = x.regions.map((_, i) => i)) {
  const { lines } = xpsLines(x, fileName, pick);
  return encodeSJIS(lines.join('\n') + '\n');
}

// ───────── グラフ付きExcel（.xlsx）を自前で組み立てる ─────────
const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const NUM_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_XDR = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing';

export function sheetNameOf(base) {
  let s = String(base).replace(/[\\/?*[\]:]/g, '_').replace(/^'+|'+$/g, m => '_'.repeat(m.length));
  if (s.length > 31) {
    s = s.slice(0, 31);
    if (/[\uD800-\uDBFF]$/.test(s)) s = s.slice(0, 30);
  }
  if (!s.trim()) s = 'Sheet';
  if (s.toLowerCase() === 'history') s = 'History_';
  return s;
}

function colName(i) { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }

const isNum = (v, strict) => {
  if (!NUM_RE.test(v)) return false;
  if (!strict) return true;
  // 表から作るときは「007」や長い番号を数字にしない（Excelで0が消えたり桁が丸まったりしないように）
  const digits = v.replace(/^[-+]/, '').replace(/[eE].*$/, '');
  if (/^0\d/.test(digits)) return false;
  return digits.replace('.', '').replace(/^0+/, '').length <= 15;
};

function sheetXML(rows, strIndex, { selected, drawing = true, strict = false }) {
  // rows: [{ r: 行番号(1始まり), cells: [文字列] }]
  const body = [];
  for (const { r, cells } of rows) {
    const cs = cells.map((v, ci) => {
      const ref = colName(ci) + r;
      if (v === '') return '';
      if (isNum(v, strict)) return `<c r="${ref}"><v>${Number(v)}</v></c>`;
      return `<c r="${ref}" t="s"><v>${strIndex(v)}</v></c>`;
    }).join('');
    if (cs) body.push(`<row r="${r}">${cs}</row>`);
  }
  return `${XML_HEAD}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ''}/></sheetViews><sheetFormatPr defaultRowHeight="18"/><sheetData>${body.join('')}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>${drawing ? '<drawing r:id="rId1"/>' : ''}</worksheet>`;
}

const GRID = '<c:majorGridlines><c:spPr><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill><a:round/></a:ln></c:spPr></c:majorGridlines>';
const AXLINE = '<c:spPr><a:noFill/><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill><a:round/></a:ln></c:spPr>';
const AXTXT = '<c:txPr><a:bodyPr rot="-60000000" vert="horz"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900"><a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="ja-JP"/></a:p></c:txPr>';

function numCache(vals) {
  let s = `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${vals.length}"/>`;
  for (let i = 0; i < vals.length; i++) s += `<c:pt idx="${i}"><c:v>${vals[i]}</c:v></c:pt>`;
  return s + '</c:numCache>';
}

function chartXML({ title, ref, first, last, xs, ys, reverseX = true }) {
  // 横軸（結合エネルギー・波数）は左が大きい値になるように反転。縦軸は左端（＝最大値の位置）に置く
  return `${XML_HEAD}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:lang val="ja-JP"/><c:roundedCorners val="0"/><c:chart>`
    + '<c:title><c:overlay val="0"/><c:txPr><a:bodyPr rot="0" vert="horz"/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400" b="0"><a:solidFill><a:srgbClr val="595959"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="ja-JP"/></a:p></c:txPr></c:title><c:autoTitleDeleted val="0"/>'
    + '<c:plotArea><c:layout/><c:scatterChart><c:scatterStyle val="smoothMarker"/><c:varyColors val="0"/>'
    + `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>${xmlEsc(title)}</c:v></c:tx>`
    + '<c:spPr><a:ln w="19050" cap="rnd"><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>'
    + `<c:xVal><c:numRef><c:f>${xmlEsc(`${ref}!$A$${first}:$A$${last}`)}</c:f>${numCache(xs)}</c:numRef></c:xVal>`
    + `<c:yVal><c:numRef><c:f>${xmlEsc(`${ref}!$B$${first}:$B$${last}`)}</c:f>${numCache(ys)}</c:numRef></c:yVal>`
    + '<c:smooth val="1"/></c:ser><c:axId val="50010001"/><c:axId val="50010002"/></c:scatterChart>'
    + `<c:valAx><c:axId val="50010001"/><c:scaling><c:orientation val="${reverseX ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${GRID}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/>${AXLINE}${AXTXT}<c:crossAx val="50010002"/><c:crosses val="autoZero"/><c:crossBetween val="midCat"/></c:valAx>`
    + `<c:valAx><c:axId val="50010002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${GRID}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${AXLINE}${AXTXT}<c:crossAx val="50010001"/><c:crosses val="${reverseX ? 'max' : 'autoZero'}"/><c:crossBetween val="midCat"/></c:valAx>`
    + '</c:plotArea><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>'
    + '<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill><a:round/></a:ln></c:spPr>'
    + '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="ja-JP"/></a:p></c:txPr></c:chartSpace>';
}

function anchorXML(id, rid, name, c0, r0, c1, r1) {
  return `<xdr:twoCellAnchor><xdr:from><xdr:col>${c0}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r0}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>`
    + `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${xmlEsc(name)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>`
    + `<a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" xmlns:r="${NS_R}" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
}

const rels = list => `${XML_HEAD}<Relationships xmlns="${NS_PKG}">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${NS_R}/${type}" Target="${xmlEsc(target)}"/>`).join('')}</Relationships>`;

// 汎用の .xlsx 書き出し。rows はセル（文字列）の配列の配列。charts はデータの横と（gallery なら）2枚目に置くグラフ
export async function buildXlsx({ sheetBase, rows, charts = [], gallery = false, strict = false }) {
  const strings = [];
  const strMap = new Map();
  const strIndex = v => { let i = strMap.get(v); if (i == null) { i = strings.length; strings.push(v); strMap.set(v, i); } return i; };
  const dataName = sheetNameOf(sheetBase);
  const galleryName = dataName.toLowerCase() === 'sheet1' ? 'Sheet2' : 'Sheet1';
  const ref = `'${dataName.replace(/'/g, "''")}'`;
  const nC = charts.length;
  const withGallery = gallery && nC > 0;
  const sheets = withGallery ? 2 : 1;

  let nextFree = 0;
  const side = charts.map((c, i) => {
    const r0 = Math.max(c.anchorRow || 0, nextFree);
    nextFree = r0 + 16;
    return anchorXML(i + 2, `rId${i + 1}`, `グラフ ${i + 1}`, 2, r0, 10, r0 + 15);
  });
  const grid = charts.map((c, i) => {
    const col = i % 3, row = Math.floor(i / 3);
    return anchorXML(i + 2, `rId${i + 1}`, `グラフ ${i + 1}`, col * 8, row * 15, col * 8 + 8, row * 15 + 14);
  });

  const files = {};
  const ov = (part, type) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`;
  let types = ov('/xl/workbook.xml', 'spreadsheetml.sheet.main+xml') + ov('/xl/styles.xml', 'spreadsheetml.styles+xml') + ov('/xl/sharedStrings.xml', 'spreadsheetml.sharedStrings+xml');
  for (let i = 1; i <= sheets; i++) types += ov(`/xl/worksheets/sheet${i}.xml`, 'spreadsheetml.worksheet+xml');
  if (nC) {
    for (let i = 1; i <= sheets; i++) types += ov(`/xl/drawings/drawing${i}.xml`, 'drawing+xml');
    for (let i = 1; i <= nC * sheets; i++) types += ov(`/xl/charts/chart${i}.xml`, 'drawingml.chart+xml');
  }
  files['[Content_Types].xml'] = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types}</Types>`;
  files['_rels/.rels'] = rels([['rId1', 'officeDocument', 'xl/workbook.xml']]);
  files['xl/workbook.xml'] = `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="${xmlEsc(dataName)}" sheetId="1" r:id="rId1"/>${withGallery ? `<sheet name="${galleryName}" sheetId="2" r:id="rId2"/>` : ''}</sheets></workbook>`;
  const wbRels = [['rId1', 'worksheet', 'worksheets/sheet1.xml']];
  if (withGallery) wbRels.push(['rId2', 'worksheet', 'worksheets/sheet2.xml']);
  wbRels.push(['rId3', 'styles', 'styles.xml'], ['rId4', 'sharedStrings', 'sharedStrings.xml']);
  files['xl/_rels/workbook.xml.rels'] = rels(wbRels);
  files['xl/styles.xml'] = `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}"><fonts count="1"><font><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  files['xl/worksheets/sheet1.xml'] = sheetXML(rows.map((cells, i) => ({ r: i + 1, cells })), strIndex, { selected: true, drawing: nC > 0, strict });
  if (withGallery) files['xl/worksheets/sheet2.xml'] = sheetXML([], strIndex, { selected: false, drawing: true });
  files['xl/sharedStrings.xml'] = `${XML_HEAD}<sst xmlns="${NS_MAIN}" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(v => `<si><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xmlEsc(v)}</t></si>`).join('')}</sst>`;
  if (nC) {
    files['xl/worksheets/_rels/sheet1.xml.rels'] = rels([['rId1', 'drawing', '../drawings/drawing1.xml']]);
    files['xl/drawings/drawing1.xml'] = `${XML_HEAD}<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}">${side.join('')}</xdr:wsDr>`;
    files['xl/drawings/_rels/drawing1.xml.rels'] = rels(charts.map((_, i) => [`rId${i + 1}`, 'chart', `../charts/chart${i + 1}.xml`]));
    if (withGallery) {
      files['xl/worksheets/_rels/sheet2.xml.rels'] = rels([['rId1', 'drawing', '../drawings/drawing2.xml']]);
      files['xl/drawings/drawing2.xml'] = `${XML_HEAD}<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}">${grid.join('')}</xdr:wsDr>`;
      files['xl/drawings/_rels/drawing2.xml.rels'] = rels(charts.map((_, i) => [`rId${i + 1}`, 'chart', `../charts/chart${nC + i + 1}.xml`]));
    }
    charts.forEach((c, i) => {
      const xml = chartXML({ ...c, ref });
      files[`xl/charts/chart${i + 1}.xml`] = xml;
      if (withGallery) files[`xl/charts/chart${nC + i + 1}.xml`] = xml;
    });
  }
  if (!window.JSZip) await loadScript(new URL('../../vendor/jszip/jszip.min.js', import.meta.url).href);
  const zip = new window.JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 }, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// XPS：選んだ元素だけのExcel（CSVの中身＋元素ごとのグラフ、2枚目にグラフ一覧）
export async function xpsXlsx(x, csvFileName, sheetBase, pick = x.regions.map((_, i) => i)) {
  const { lines, ranges } = xpsLines(x, csvFileName, pick);
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  const rows = lines.map(l => (l === '' ? [] : l.split(',')));
  const charts = ranges.map(rg => {
    const xs = [], ys = [];
    for (let k = rg.first; k <= rg.last; k++) { const [a, b] = lines[k].split(','); xs.push(Number(a)); ys.push(Number(b)); }
    return { title: x.regions[rg.region].title, first: rg.first + 1, last: rg.last + 1, xs, ys, anchorRow: rg.first - 11, reverseX: true };
  });
  return buildXlsx({ sheetBase, rows, charts, gallery: true });
}

// ───────── FT-IR（OMNIC .SPA） ─────────
export function parseSPA(buf) {
  const r = new Reader(buf);
  if (r.length < 320 || r.ascii(0, 18) !== 'Spectral Data File') throw new Error('OMNICのSPAファイルじゃないっぽい');
  let hdr = -1, dat = -1;
  for (let pos = 304; pos + 16 <= r.length; pos += 16) {
    const key = r.u8at(pos);
    const off = r.u32(pos + 2);
    if (key === 2) hdr = off;
    if (key === 3) dat = off;
    if (key === 0 || key === 1) break;
  }
  if (hdr < 0 || dat < 0) throw new Error('スペクトルのデータが見つからんかった');
  const n = r.u32(hdr + 4);
  const x0 = r.f32(hdr + 16), x1 = r.f32(hdr + 20);
  if (n < 2 || n > 10000000 || !(x0 > x1)) throw new Error('スペクトルの形が読めんかった');
  r.need(dat, n * 4);
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = r.dv.getFloat32(dat + 4 * i, true);
  return { n, x0, x1, y };
}

// OMNICの「CSVで保存」と同じ：400〜4000 cm-1 を覆うように0で埋めて、波数の小さい順に並べる
export function spaCSV(s, lowLimit = 400, highLimit = 4000) {
  const f32 = Math.fround;
  const { n, x0, x1, y } = s;
  const dx = (x0 - x1) / (n - 1);
  const iLow = Math.min(0, Math.floor((x0 - highLimit) / dx));
  const iHigh = Math.max(n - 1, Math.ceil((x0 - lowLimit) / dx));
  const N = iHigh - iLow + 1;
  const d0 = f32(dx);
  const lo = f32(x1 - (iHigh - (n - 1)) * d0);
  const hi = f32(x0 + (-iLow) * d0);
  const step = f32(f32(hi - lo) / (N - 1));
  const out = new Array(N);
  for (let k = 0; k < N; k++) {
    const i = iHigh - k;
    const v = 0 <= i && i < n ? y[i] : 0;
    out[k] = `${fmtE6(f32(lo + k * step))},${fmtE6(v)}\r\n`;
  }
  return { text: out.join(''), points: N, padLow: iHigh - (n - 1), padHigh: -iLow };
}

// FT-IR：CSVの中身（波数・強度）＋グラフ1つ（横軸は左が4000側）
export async function spaXlsx(s, title, sheetBase) {
  const { text, padLow, padHigh } = spaCSV(s);
  const lines = text.split('\r\n').filter(Boolean);
  const rows = lines.map(l => l.split(','));
  // グラフは測った範囲だけ（CSVの0埋め部分は入れない）
  const first = padLow + 1, last = rows.length - padHigh;
  const part = rows.slice(first - 1, last);
  const xs = part.map(r => Number(r[0])), ys = part.map(r => Number(r[1]));
  return buildXlsx({ sheetBase, rows, charts: [{ title, first, last, xs, ys, anchorRow: 0, reverseX: true }] });
}
