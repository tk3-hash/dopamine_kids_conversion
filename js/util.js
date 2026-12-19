// こまごました道具

export const ua = navigator.userAgent || '';
export const isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
export const isAndroid = /Android/i.test(ua);
export const isMobile = isIOS || isAndroid;
// 1枚のキャンバスに置ける画素数の上限（iPhoneは約1677万画素で頭打ち）
export const CANVAS_LIMIT = isIOS ? 16_777_216 : isAndroid ? 33_000_000 : 50_000_000;

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
}

export function fmtDuration(sec) {
  if (!Number.isFinite(sec)) return '';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return `${h}時間${m}分`;
  if (m) return `${m}分${s}秒`;
  return `${s}秒`;
}

export function fmtClock(sec) {
  if (!Number.isFinite(sec)) return '';
  sec = Math.round(sec);
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function extOf(name) {
  const m = /\.([^.\/\\]+)$/.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

export function baseName(name) {
  const n = (name || 'file').replace(/\.[^.\/\\]+$/, '');
  return n || 'file';
}

// ファイル名に使えない文字を置き換える
export function safeName(name) {
  return String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';
}

// 同じ名前が重ならないようにする
export function uniqueNamer() {
  const used = new Set();
  return name => {
    let n = name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let i = 2;
    while (used.has(n.toLowerCase())) n = `${stem}_${i++}${ext}`;
    used.add(n.toLowerCase());
    return n;
  };
}

export function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function canShareFiles(files) {
  try {
    return !!(navigator.canShare && navigator.share && navigator.canShare({ files }));
  } catch {
    return false;
  }
}

export async function shareFiles(files) {
  await navigator.share({ files, title: 'ドパ変' });
}

// 画面を消さないようにする（対応している端末だけ）
let wakeLock = null;
export async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* 対応してなくてもOK */ }
}

const scriptCache = new Map();
export function loadScript(src) {
  if (!scriptCache.has(src)) {
    scriptCache.set(src, new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => { scriptCache.delete(src); reject(new Error(`部品の読み込みに失敗：${src}`)); };
      document.head.appendChild(s);
    }));
  }
  return scriptCache.get(src);
}

export class Cancelled extends Error {
  constructor() { super('キャンセルした'); this.name = 'Cancelled'; }
}
export function checkCancel(signal) {
  if (signal && signal.aborted) throw new Cancelled();
}

// 小さめのWorkerラッパー（id付きのリクエスト/レスポンス）
export class WorkerClient {
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.worker = null;
    this.seq = 0;
    this.pending = new Map();
  }
  ensure() {
    if (this.worker) return this.worker;
    this.worker = new Worker(this.url, this.options);
    this.worker.onmessage = e => {
      const { id, ok, result, error } = e.data || {};
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      ok ? p.resolve(result) : p.reject(new Error(error || '変換エンジンでエラー'));
    };
    this.worker.onerror = e => {
      const err = new Error(e.message || '変換エンジンが落ちた（メモリ不足かも）');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.terminate();
    };
    return this.worker;
  }
  call(type, payload = {}, transfer = []) {
    const w = this.ensure();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ id, type, ...payload }, transfer);
    });
  }
  terminate() {
    if (this.worker) this.worker.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new Error('止めた'));
    this.pending.clear();
  }
}

// 文字コードを推測してテキストにする（UTF-8 → Shift_JIS → EUC-JP の順に試す）
export function decodeText(buffer) {
  const u8 = new Uint8Array(buffer);
  if (u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'UTF-8' };
  if (u8[0] === 0xFF && u8[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'UTF-16' };
  if (u8[0] === 0xFE && u8[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'UTF-16' };
  for (const [enc, label] of [['utf-8', 'UTF-8'], ['shift_jis', 'Shift_JIS'], ['euc-jp', 'EUC-JP']]) {
    try {
      return { text: new TextDecoder(enc, { fatal: true }).decode(u8), encoding: label };
    } catch { /* 次を試す */ }
  }
  return { text: new TextDecoder('utf-8').decode(u8), encoding: 'UTF-8' };
}
