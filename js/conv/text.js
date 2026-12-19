// dopamine.text：CSV・TXT・JSON の相互変換
import { W } from '../words.js';

// ---- CSV/TSV の読み取り（引用符・改行入りセル対応） ----
export function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let i = 0;
  let inQuotes = false;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell === '') { inQuotes = true; i++; continue; }
    if (ch === delim) { row.push(cell); cell = ''; i++; continue; }
    if (ch === '\r' || ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
      if (ch === '\r' && text[i + 1] === '\n') i++;
      i++; continue;
    }
    cell += ch; i++;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  // 末尾の完全な空行は落とす
  while (rows.length && rows[rows.length - 1].every(c => c === '')) rows.pop();
  return rows;
}

export function detectDelimiter(text) {
  const sample = text.slice(0, 20000).split(/\r?\n/).filter(l => l.trim()).slice(0, 30);
  let best = ',', bestScore = -1;
  for (const d of [',', '\t', ';']) {
    const counts = sample.map(l => l.split(d).length - 1);
    if (!counts.length) continue;
    const nonzero = counts.filter(c => c > 0).length;
    const score = nonzero / counts.length * 10 + (counts.length ? Math.min(...counts) : 0);
    if (nonzero && score > bestScore) { best = d; bestScore = score; }
  }
  return best;
}

// TXT が表っぽいかどうか（タブかカンマで、列数がそろっている）
export function looksTabular(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 1) return null;
  for (const d of ['\t', ',']) {
    const rows = parseDelimited(text, d).filter(r => r.some(c => c.trim()));
    if (!rows.length) continue;
    const cols = rows.map(r => r.length);
    const multi = cols.filter(c => c >= 2).length;
    const first = cols[0];
    const same = cols.filter(c => c === first).length;
    if (first >= 2 && multi / rows.length >= 0.8 && same / rows.length >= 0.8) return { delim: d, rows };
  }
  return null;
}

// ---- 書き出し ----
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCSV(rows, bom) {
  const body = rows.map(r => r.map(csvCell).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
  return (bom ? '\uFEFF' : '') + body;
}
function tsvCell(v) {
  return (v == null ? '' : String(v)).replace(/\t/g, ' ').replace(/\r?\n/g, ' ');
}
export function toTSV(rows) {
  return rows.map(r => r.map(tsvCell).join('\t')).join('\n') + (rows.length ? '\n' : '');
}

function uniqueHeaders(header) {
  const seen = new Map();
  return header.map((h, i) => {
    let k = String(h ?? '').trim() || `列${i + 1}`;
    if (seen.has(k)) {
      const n = seen.get(k) + 1;
      seen.set(k, n);
      k = `${k}_${n}`;
    } else seen.set(k, 1);
    return k;
  });
}

function inferValue(s) {
  if (s === '') return '';
  if (/^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s)) return Number(s);
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s;
}

export function tableToObjects(rows) {
  if (!rows.length) return [];
  const header = uniqueHeaders(rows[0]);
  return rows.slice(1).map(r => {
    const o = {};
    header.forEach((h, i) => { o[h] = inferValue(r[i] ?? ''); });
    return o;
  });
}

// ---- JSON → 表 ----
function flattenInto(value, prefix, out, flags) {
  if (value === null || typeof value !== 'object') { out[prefix || 'value'] = value; return; }
  const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
  if (!entries.length) { out[prefix || 'value'] = Array.isArray(value) ? '[]' : '{}'; return; }
  for (const [k, v] of entries) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object') { flags.nested = true; flattenInto(v, key, out, flags); }
    else out[key] = v;
  }
}

export function jsonToTable(data) {
  const flags = { nested: false };
  let records;
  if (Array.isArray(data)) {
    records = data.map(item => {
      const o = {};
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) flattenInto(item, '', o, flags);
      else if (Array.isArray(item)) { flags.nested = true; flattenInto(item, '', o, flags); }
      else o.value = item;
      return o;
    });
  } else if (data !== null && typeof data === 'object') {
    const o = {};
    flattenInto(data, '', o, flags);
    records = [o];
  } else {
    records = [{ value: data }];
  }
  const header = [];
  const seen = new Set();
  for (const r of records) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); header.push(k); }
  const rows = [header, ...records.map(r => header.map(h => {
    const v = r[h];
    return v === undefined || v === null ? '' : typeof v === 'boolean' ? String(v) : v;
  }))];
  return { rows, nested: flags.nested };
}

// ---- 入口 ----
export function textKind(ext) {
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv') return 'tsv';
  if (ext === 'json') return 'json';
  return 'txt';
}

/**
 * @returns {{content:string, warnings:string[]}}
 */
export function convertText(text, srcKind, target, { bom = true } = {}) {
  const warnings = [];
  let table = null, lines = null, json;
  let hasJson = false;

  if (srcKind === 'csv' || srcKind === 'tsv') {
    table = parseDelimited(text, srcKind === 'tsv' ? '\t' : detectDelimiter(text));
  } else if (srcKind === 'txt') {
    const tab = looksTabular(text);
    if (tab) table = tab.rows;
    else {
      lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
      if (target !== 'txt') warnings.push(W.txtWarn);
    }
  } else if (srcKind === 'json') {
    try {
      json = JSON.parse(text.replace(/^\uFEFF/, ''));
      hasJson = true;
    } catch (e) {
      throw new Error('JSONが壊れてるっぽい（' + (e.message || '').slice(0, 60) + '）');
    }
  }

  if (target === 'csv') {
    if (table) return { content: toCSV(table, bom), warnings };
    if (lines) return { content: toCSV(lines.map(l => [l]), bom), warnings };
    const t = jsonToTable(json);
    if (t.nested) warnings.push(W.jsonWarn);
    return { content: toCSV(t.rows, bom), warnings };
  }
  if (target === 'txt') {
    if (table) return { content: toTSV(table), warnings };
    if (lines) return { content: lines.join('\n') + '\n', warnings };
    const t = jsonToTable(json);
    if (t.nested) warnings.push(W.jsonWarn);
    return { content: toTSV(t.rows), warnings };
  }
  if (target === 'json') {
    if (table) return { content: JSON.stringify(tableToObjects(table), null, 2) + '\n', warnings };
    if (lines) return { content: JSON.stringify(lines, null, 2) + '\n', warnings };
    if (hasJson) return { content: JSON.stringify(json, null, 2) + '\n', warnings };
  }
  throw new Error('この組み合わせは変換できん');
}

// 表として取り出す（Excelに書き出す用）
export function textToRows(text, srcKind) {
  const warnings = [];
  if (srcKind === 'csv' || srcKind === 'tsv') return { rows: parseDelimited(text, srcKind === 'tsv' ? '\t' : detectDelimiter(text)), warnings };
  if (srcKind === 'txt') {
    const tab = looksTabular(text);
    if (tab) return { rows: tab.rows, warnings };
    warnings.push(W.txtWarn);
    return { rows: text.split(/\r?\n/).filter(l => l.trim() !== '').map(l => [l]), warnings };
  }
  let json;
  try { json = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) { throw new Error('JSONが壊れてるっぽい（' + (e.message || '').slice(0, 60) + '）'); }
  const t = jsonToTable(json);
  if (t.nested) warnings.push(W.jsonWarn);
  return { rows: t.rows, warnings };
}
