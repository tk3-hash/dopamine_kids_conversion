// オフライン対応：service worker の登録と、ドパガキ用の重い部品（約32MB）の保存
import { VERSION, HEAVY } from './build-info.js';

export const HEAVY_CACHE = 'dopahen-heavy-v1';
const listeners = new Set();
export const offlineState = { heavyReady: false, heavyProgress: 0, downloading: false, updateWaiting: null, swActive: false };

export function onOfflineChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(offlineState); }

const abs = p => new URL(p, document.baseURI).href;

export async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  if (!(location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    const watch = sw => {
      if (!sw) return;
      sw.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          offlineState.updateWaiting = sw;
          emit();
        }
      });
    };
    if (reg.waiting && navigator.serviceWorker.controller) { offlineState.updateWaiting = reg.waiting; emit(); }
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading || !offlineState.updateWaiting) return;
      reloading = true;
      location.reload();
    });
    await navigator.serviceWorker.ready;
    offlineState.swActive = true;
    emit();
    // 定期的にアプデ確認
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  } catch { /* SWが使えなくてもアプリは動く */ }
}

export function applyUpdate() {
  const sw = offlineState.updateWaiting;
  if (sw) sw.postMessage({ type: 'SKIP_WAITING' });
}

export async function checkHeavy() {
  if (!('caches' in window)) return false;
  try {
    const c = await caches.open(HEAVY_CACHE);
    const all = await Promise.all(HEAVY.map(h => c.match(abs(h.path))));
    offlineState.heavyReady = all.every(Boolean);
  } catch {
    offlineState.heavyReady = false;
  }
  emit();
  return offlineState.heavyReady;
}

async function fetchWithProgress(url, expected, onProgress) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`ダウンロード失敗（${res.status}）`);
  const total = Number(res.headers.get('Content-Length')) || expected || 0;
  if (!res.body || !res.body.getReader) {
    const b = await res.blob();
    onProgress && onProgress(1);
    return b;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total && onProgress) onProgress(Math.min(1, got / total));
  }
  onProgress && onProgress(1);
  return new Blob(chunks);
}

// 重い部品を1つ取り出す（保存済みならそこから、なければダウンロードして保存）
export async function getHeavyBlob(path, onProgress) {
  const url = abs(path);
  const item = HEAVY.find(h => h.path === path);
  if ('caches' in window) {
    try {
      const c = await caches.open(HEAVY_CACHE);
      const hit = await c.match(url);
      if (hit) { onProgress && onProgress(1); return await hit.blob(); }
      const blob = await fetchWithProgress(url, item && item.size, onProgress);
      try { await c.put(url, new Response(blob, { headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(blob.size) } })); } catch { /* 容量不足でも続行 */ }
      return blob;
    } catch (e) {
      if (!navigator.onLine) throw new Error('ドパガキ用の部品がまだ保存されてない。ネットにつないで一度開いてな');
      throw e;
    }
  }
  return fetchWithProgress(url, item && item.size, onProgress);
}

// 全部まとめて保存（初回に自動で実行）
export async function downloadHeavy() {
  if (offlineState.downloading || offlineState.heavyReady) return;
  if (!navigator.onLine) return;
  offlineState.downloading = true;
  offlineState.heavyProgress = 0;
  emit();
  const total = HEAVY.reduce((s, h) => s + h.size, 0);
  let doneBytes = 0;
  try {
    for (const h of HEAVY) {
      await getHeavyBlob(h.path, p => {
        offlineState.heavyProgress = Math.min(1, (doneBytes + p * h.size) / total);
        emit();
      });
      doneBytes += h.size;
    }
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* */ }
    offlineState.heavyReady = true;
  } catch {
    offlineState.heavyReady = false;
  } finally {
    offlineState.downloading = false;
    emit();
  }
}

export async function clearAllCaches() {
  if ('caches' in window) {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('dopahen-')).map(k => caches.delete(k)));
  }
  if ('serviceWorker' in navigator) {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
  }
}

export { VERSION };
