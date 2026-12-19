// ドパ変 service worker：一度開いたら圏外でも使えるようにする
const VERSION = '1.0.0-3ec697d';
const CORE = 'dopahen-core-' + VERSION;
const HEAVY = 'dopahen-heavy-v1';
const PRECACHE = [
  "./",
  "css/app.css",
  "icons/apple-touch-icon.png",
  "icons/favicon.svg",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "index.html",
  "js/app.js",
  "js/brain.js",
  "js/conv/excel.js",
  "js/conv/image.js",
  "js/conv/lab.js",
  "js/conv/media.js",
  "js/conv/more.js",
  "js/conv/mp4remux.js",
  "js/conv/pdf.js",
  "js/conv/text.js",
  "js/conv/word.js",
  "js/estimate.js",
  "js/offline.js",
  "js/theme-boot.js",
  "js/util.js",
  "js/words.js",
  "js/workers/image-worker.js",
  "js/workers/xlsx-worker.js",
  "manifest.webmanifest",
  "vendor/LICENSES.txt",
  "vendor/docx-preview/docx-preview.min.js",
  "vendor/ffmpeg/classes.js",
  "vendor/ffmpeg/const.js",
  "vendor/ffmpeg/core/ffmpeg-core.js",
  "vendor/ffmpeg/errors.js",
  "vendor/ffmpeg/index.js",
  "vendor/ffmpeg/types.js",
  "vendor/ffmpeg/utils.js",
  "vendor/ffmpeg/worker.js",
  "vendor/gifenc/LICENSE.md",
  "vendor/gifenc/gifenc.esm.js",
  "vendor/html2canvas/html2canvas.min.js",
  "vendor/jspdf/jspdf.umd.min.js",
  "vendor/jsquash/avif_dec.js",
  "vendor/jsquash/avif_dec.wasm",
  "vendor/jsquash/avif_enc.js",
  "vendor/jsquash/avif_enc.wasm",
  "vendor/jsquash/mozjpeg_dec.js",
  "vendor/jsquash/mozjpeg_dec.wasm",
  "vendor/jsquash/mozjpeg_enc.js",
  "vendor/jsquash/mozjpeg_enc.wasm",
  "vendor/jsquash/squoosh_oxipng.js",
  "vendor/jsquash/squoosh_oxipng_bg.wasm",
  "vendor/jsquash/squoosh_png.js",
  "vendor/jsquash/squoosh_png_bg.wasm",
  "vendor/jsquash/webp_dec.js",
  "vendor/jsquash/webp_dec.wasm",
  "vendor/jsquash/webp_enc.js",
  "vendor/jsquash/webp_enc.wasm",
  "vendor/jsquash/webp_enc_simd.js",
  "vendor/jsquash/webp_enc_simd.wasm",
  "vendor/jszip/jszip.min.js",
  "vendor/libheif/libheif-bundle.js",
  "vendor/pdfjs/cmaps.pack",
  "vendor/pdfjs/pdf.min.js",
  "vendor/pdfjs/pdf.worker.min.js",
  "vendor/pdfjs/standard_fonts.pack",
  "vendor/xlsx/xlsx.full.min.js",
  "js/build-info.js"
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CORE);
    await cache.addAll(PRECACHE.map(u => new Request(u, { cache: 'reload' })));
    // 初回だけはすぐ有効にする（アプデ時は画面の「タップで更新」を待つ）
    if (!self.registration.active) await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('dopahen-core-') && k !== CORE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('./index.html', { ignoreSearch: true }) || await caches.match('./', { ignoreSearch: true });
      if (cached) return cached;
      return fetch(req);
    })());
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    if (cached) return cached;
    return fetch(req);
  })());
});
