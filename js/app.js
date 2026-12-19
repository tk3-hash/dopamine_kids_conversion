// ドパ変 本体：ホームは「ドパガチャ（なんでも）」と「ラボドパ（実験装置）」の2つ
import { W, pun, real } from './words.js';
import {
  esc, fmtBytes, fmtDuration, extOf, baseName, safeName, uniqueNamer, stamp, downloadBlob,
  canShareFiles, shareFiles, keepAwake, isMobile, isIOS, isAndroid, Cancelled, decodeText, loadScript, sleep,
} from './util.js';
import { registerSW, offlineState, onOfflineChange, downloadHeavy, checkHeavy, applyUpdate, clearAllCaches, VERSION } from './offline.js';
import { estimateImage, estimateDoc, estimateMedia, estimateText } from './estimate.js';
import { BRAIN_SIL, BRAIN_FOLDS } from './brain.js';

// ───────── 定数 ─────────
const ROUTES = ['gacha', 'lab'];
const GROUPS = ['image', 'doc', 'video', 'audio', 'text'];
const KIND_BY_EXT = {
  png: 'png', jpg: 'jpeg', jpeg: 'jpeg', jfif: 'jpeg', webp: 'webp', heic: 'heic', heif: 'heic', avif: 'avif', gif: 'gif', bmp: 'bmp',
  docx: 'docx', doc: 'doc', xlsx: 'xlsx', xlsm: 'xlsx', xls: 'xls', pdf: 'pdf',
  mov: 'mov', qt: 'mov', mp4: 'mp4', m4v: 'mp4',
  mp3: 'mp3', m4a: 'm4a', aac: 'm4a', wav: 'wav',
  csv: 'csv', tsv: 'tsv', txt: 'txt', json: 'json',
  ssf: 'ssf', spa: 'spa',
};
const KIND_BY_MIME = {
  'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heic', 'image/avif': 'avif', 'image/gif': 'gif', 'image/bmp': 'bmp',
  'application/pdf': 'pdf', 'video/quicktime': 'mov', 'video/mp4': 'mp4',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'text/csv': 'csv', 'text/plain': 'txt', 'application/json': 'json',
};
const GROUP_OF = {
  png: 'image', jpeg: 'image', webp: 'image', heic: 'image', avif: 'image', gif: 'image', bmp: 'image',
  docx: 'doc', doc: 'doc', xlsx: 'doc', xls: 'doc', pdf: 'doc',
  mov: 'video', mp4: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio',
  csv: 'text', tsv: 'text', txt: 'text', json: 'text',
  ssf: 'lab', spa: 'lab',
};
const BADGE = { jpeg: 'jpg' };
const GDEF = {
  image: { quality: 85, sizeMode: 'keep', pct: 50, width: 1920, gigaValue: 1, gigaUnit: 'MB', speed: 'fast', pdfMode: 'one' },
  doc: { speed: 'fast', enc: 'utf8bom' },
  video: { mode: 'auto', speed: 'fast' },
  audio: { speed: 'fast' },
  text: { enc: 'utf8bom' },
};
const IMG_EXT = { png: 'png', jpeg: 'jpg', webp: 'webp', avif: 'avif', gif: 'gif', bmp: 'bmp' };
const LOSSY = new Set(['jpeg', 'webp', 'avif', 'pdf']);
const HEVC = new Set(['hvc1', 'hev1', 'dvh1', 'dvhe']);
const AAC_LIKE = new Set(['mp4a', 'ac-3', 'ec-3', 'alac', 'Opus', 'fLaC']);

// 変換先ボタンの名前（種類によって説明を変える）
function targetLabel(e, t) {
  const g = e.group;
  const map = {
    jpeg: ['JPG', '軽い'], png: ['PNG', g === 'doc' ? 'ページを画像に' : 'くっきり'], webp: ['WebP', 'もっと軽い'], avif: ['AVIF', '最軽量'],
    gif: g === 'video' ? ['GIF', '動く画像'] : ['GIF', '256色'], bmp: ['BMP', '無圧縮'],
    pdf: ['PDF', g === 'image' ? '印刷・共有向け' : '見た目そのまま'],
    txt: ['TXT', g === 'text' ? 'タブ区切り' : '文字だけ'], csv: ['CSV', 'Excel向け'], json: ['JSON', 'プログラム向け'], xlsx: ['Excel', '.xlsx'],
    mp4: ['MP4', '動画のまま'], mp3: ['MP3', '音声だけ'], m4a: ['M4A', '音声・高音質'], wav: ['WAV', '音声・無圧縮'],
  };
  if (g === 'doc' && t === 'jpeg') return ['JPG', 'ページを画像に'];
  return map[t] || [t.toUpperCase(), ''];
}

function targetsFor(e) {
  switch (e.group) {
    case 'image': return ['jpeg', 'png', 'webp', 'avif', 'gif', 'bmp', 'pdf'];
    case 'doc':
      if (e.kind === 'docx') return ['pdf', 'txt'];
      if (e.kind === 'xlsx' || e.kind === 'xls') return ['csv', 'pdf'];
      if (e.kind === 'pdf') return ['png', 'jpeg', 'txt'];
      return [];
    case 'video': return ['mp4', 'mp3', 'm4a', 'wav', 'gif'];
    case 'audio': return ['mp3', 'm4a', 'wav'].filter(t => t !== e.kind);
    case 'text': return ['csv', 'txt', 'json', 'xlsx'].filter(t => t !== e.kind);
    default: return [];
  }
}

const isHevc = e => !!(e.info && e.info.video && HEVC.has(e.info.video.codec));

// 入れた直後に選んでおく変換先
function recommend(e) {
  const k = e.kind;
  if (e.group === 'image') return { heic: 'jpeg', png: 'jpeg', jpeg: 'png', webp: 'jpeg', avif: 'jpeg', gif: 'png', bmp: 'png' }[k];
  if (e.group === 'doc') return { docx: 'pdf', xlsx: 'csv', xls: 'csv', pdf: 'png' }[k];
  if (e.group === 'video') {
    if (isHevc(e)) return 'mp4';
    return k === 'mov' ? 'mp4' : 'mp3';
  }
  if (e.group === 'audio') return k === 'mp3' ? 'm4a' : 'mp3';
  if (e.group === 'text') return { csv: 'xlsx', tsv: 'xlsx', txt: 'csv', json: 'csv' }[k];
  return null;
}

// 動画の「やり方」（おまかせなら中身の方式で決める）
function videoMode(e) {
  const m = optsOf(e).mode;
  if (m === 'kigae' || m === 'tensei') return m;
  return isHevc(e) ? 'tensei' : 'kigae';
}

const ICON = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  play: '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
};

function brainSVG({ cls = '', gradient = false, juice = false, id = 'b' } = {}) {
  const folds = BRAIN_FOLDS.map(d => `<path d="${d}"/>`).join('');
  if (gradient) {
    return `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="12" y1="12" x2="88" y2="88"><stop offset="0" stop-color="#FF2E88"/><stop offset=".55" stop-color="#B455FF"/><stop offset="1" stop-color="#00E0FF"/></linearGradient></defs>
      <path d="${BRAIN_SIL}" fill="none" stroke="url(#${id}g)" stroke-width="5" stroke-linejoin="round"/>
      <g fill="none" stroke="url(#${id}g)" stroke-width="4.2" stroke-linecap="round">${folds}</g></svg>`;
  }
  if (juice) {
    // 脳汁ゲージ：脳の形で切り抜いた中に液体がたまっていく
    const wave = 'M0 0 Q 6.25 -3 12.5 0 T 25 0 T 37.5 0 T 50 0 T 62.5 0 T 75 0 T 87.5 0 T 100 0 T 112.5 0 T 125 0 T 137.5 0 T 150 0 V 120 H 0 Z';
    return `<svg class="${cls}" viewBox="0 0 100 100" role="img" aria-label="${esc(pun(W.gauge))}">
      <defs><clipPath id="${id}c"><path d="${BRAIN_SIL}"/></clipPath></defs>
      <g clip-path="url(#${id}c)"><g class="juice" id="${id}-juice" style="transform: translateY(88px)"><path class="wave" d="${wave}"/></g></g>
      <path class="outline" d="${BRAIN_SIL}"/><g class="folds">${folds}</g></svg>`;
  }
  return '';
}

// ───────── 状態 ─────────
const store = {
  get(k, d) { try { const v = localStorage.getItem('dopahen.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('dopahen.' + k, JSON.stringify(v)); } catch { /* */ } },
};

const S = {
  route: 'home',
  theme: store.get('theme', 'dark'),
  showReal: store.get('showReal', true),
  files: { gacha: [], lab: [] },
  gopts: {},
  run: null,
  modal: null,
  toast: null,
  online: navigator.onLine,
  installEvt: null,
};
for (const g of GROUPS) S.gopts[g] = { ...GDEF[g], ...store.get('gopts.' + g, {}) };

const optsOf = e => e.own || S.gopts[e.group];

let idSeq = 0;
const $app = document.getElementById('app');
const $picker = document.getElementById('picker');

const L = pair => `<span class="lbl"><span class="p">${esc(pun(pair))}</span>${real(pair) ? `<span class="r">${esc(real(pair))}</span>` : ''}</span>`;

// ───────── 画面の描画 ─────────
function render() {
  document.documentElement.dataset.theme = S.theme;
  document.documentElement.classList.toggle('hide-real', !S.showReal);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = S.theme === 'light' ? '#ffffff' : '#000000';
  let html = '';
  if (S.route === 'home') html = homeHTML();
  else if (S.route === 'settings') html = settingsHTML();
  else html = screenHTML(S.route);
  html += overlayHTML() + modalHTML() + toastHTML();
  $app.innerHTML = html;
  afterRender();
}

function statusRowHTML() {
  const bits = [];
  if (!S.online) bits.push(`<span class="pill offline"><span class="dot"></span>${esc(W.offline)}</span>`);
  if (offlineState.downloading) bits.push(`<span class="pill"><span class="dot"></span>${esc(W.offlinePrep(Math.round(offlineState.heavyProgress * 100)))}</span>`);
  return `<div class="status-row" id="status-row">${bits.join('')}</div>`;
}

function homeHTML() {
  const tiles = ['gacha', 'lab'].map(c => {
    const k = W.cats[c];
    return `<button class="tile tile-${c} cat-${c}" data-action="go" data-to="${c}" aria-label="${esc(k.name)}（${esc(k.real)}）">
      <span class="tile-real">${esc(k.real)}</span>
      <span class="tile-ext" aria-hidden="true">.${esc(k.bigExt)}</span>
      <span class="tile-name">${esc(k.name)}</span>
      <span class="tile-formats">${esc(k.formats)}</span>
    </button>`;
  }).join('');
  return `<main class="screen home">
    <header class="topbar">
      <div class="brand">${brainSVG({ gradient: true, id: 'logo' })}<span class="wordmark">${esc(W.app)}</span></div>
      <button class="btn-ghost" data-action="go" data-to="settings">${L(W.settings)}</button>
    </header>
    ${statusRowHTML()}
    <p class="lede">ファイルの形式を変えるやつ。どっちでドパる？</p>
    <div class="feed">${tiles}</div>
    <p class="privacy">${ICON.lock}<span>${esc(W.privacy)}</span></p>
  </main>`;
}

const chipAttr = scope => (scope ? ` data-scope="${scope}"` : '');
function chip(key, val, current, labelHtml, { disabled = false, scope = '' } = {}) {
  return `<button class="chip" role="radio" aria-checked="${String(current === val)}" data-action="opt" data-key="${key}" data-val="${esc(val)}"${chipAttr(scope)} ${disabled ? 'disabled' : ''}>${labelHtml}</button>`;
}
function field(labelPair, inner, help = '') {
  return `<div class="field"><div class="field-label">${esc(pun(labelPair))}${real(labelPair) ? `<small>${esc(real(labelPair))}</small>` : ''}</div>${inner}${help ? `<p class="field-help">${help}</p>` : ''}</div>`;
}
function speedField(o, scope) {
  return field(W.speed, `<div class="seg wide" role="radiogroup">${chip('speed', 'fast', o.speed, L(W.fast), { scope })}${chip('speed', 'quality', o.speed, L(W.slow), { scope })}</div>`);
}
function encField(o, scope) {
  return field(W.enc, `<div class="seg wide" role="radiogroup">${chip('enc', 'utf8bom', o.enc, L(['UTF-8', 'BOM付き・Excel向け']), { scope })}${chip('enc', 'utf8', o.enc, L(['UTF-8', 'BOMなし']), { scope })}${chip('enc', 'sjis', o.enc, L(['Shift_JIS', '古いソフト向け']), { scope })}</div>`);
}

function fileMeta(e) {
  const bits = [fmtBytes(e.size)];
  const i = e.info || {};
  if (e.group === 'image' && i.width) bits.push(`${i.width}×${i.height}`);
  if ((e.group === 'video' || e.group === 'audio') && i.duration) bits.push(fmtDuration(i.duration));
  if (e.group === 'video' && i.video && i.video.width) bits.push(`${i.video.width}×${i.video.height}`);
  if (e.group === 'video' && i.video) bits.push(isHevc(e) ? 'HEVC' : (i.video.codec === 'avc1' || i.video.codec === 'avc3' ? 'H.264' : i.video.codec));
  if (e.group === 'video' && i.hdr) bits.push('HDR');
  if (e.kind === 'pdf' && i.pages) bits.push(`${i.pages}ページ`);
  if ((e.kind === 'xlsx' || e.kind === 'xls') && i.sheets) bits.push(`${i.sheets.length}シート`);
  if (e.group === 'lab' && i.kind === 'xps') bits.push(`XPS・${i.regions.length}領域`);
  if (e.group === 'lab' && i.kind === 'ftir') bits.push(`FT-IR・${i.n}点`);
  if (e.status === 'checking') bits.push('確認中…');
  return bits.join('　');
}

// ───────── 推し選択（シート・ページ） ─────────
function oshiHTML(e) {
  const i = e.info;
  if (e.status !== 'ready' || !i) return '';
  if ((e.kind === 'xlsx' || e.kind === 'xls') && i.sheets) {
    const chips = i.sheets.map(s => `<button class="sheet" aria-pressed="${i.selected.has(s.name)}" data-action="sheet" data-id="${e.id}" data-sheet="${esc(s.name)}">${esc(s.name)}<small>${s.rows}行${s.hidden ? '・非表示' : ''}</small></button>`).join('');
    return `<div class="oshi"><div class="oshi-head"><span class="oshi-title">${esc(pun(W.oshiSheet))}<small>${esc(real(W.oshiSheet))}（${i.selected.size}/${i.sheets.length}）</small></span>
      <span class="oshi-tools"><button class="mini" data-action="oshi-all" data-id="${e.id}">${esc(pun(W.oshiAll))}</button><button class="mini" data-action="oshi-none" data-id="${e.id}">${esc(pun(W.oshiNone))}</button></span></div>
      <div class="sheets">${chips}</div></div>`;
  }
  if (e.kind === 'pdf' && i.pages) {
    let pages = '';
    for (let n = 1; n <= i.pages; n++) {
      const url = i.thumbs.get(n) || '';
      pages += `<button class="pg" aria-pressed="${i.selected.has(n)}" aria-label="${n}ページ" data-action="page" data-id="${e.id}" data-page="${n}">${url ? `<img src="${url}" alt="">` : `<img data-thumb="${n}" data-id="${e.id}" alt="">`}<span>${n}</span></button>`;
    }
    return `<div class="oshi"><div class="oshi-head"><span class="oshi-title">${esc(pun(W.oshiPage))}<small>${esc(real(W.oshiPage))}（${i.selected.size}/${i.pages}）</small></span>
      <span class="oshi-tools"><button class="mini" data-action="oshi-all" data-id="${e.id}">${esc(pun(W.oshiAll))}</button><button class="mini" data-action="oshi-none" data-id="${e.id}">${esc(pun(W.oshiNone))}</button></span></div>
      <div class="pages">${pages}</div></div>`;
  }
  return '';
}

// ───────── 設定の欄（全体 scope="g:画像" ／ ファイルだけ scope="f:番号"） ─────────
function settingFields(g, o, scope, tgts, entries) {
  const parts = [];
  const has = t => tgts.has(t);
  if (g === 'image') {
    const lossy = [...tgts].some(t => LOSSY.has(t));
    if (lossy && o.sizeMode !== 'giga') {
      parts.push(field(W.quality, `<div class="range-row"><input type="range" min="1" max="100" step="1" value="${o.quality}" data-input="quality" data-scope="${scope}" aria-label="${esc(pun(W.quality))}"><output data-out="${scope}">${o.quality}</output></div>`));
    }
    let extra = '';
    if (o.sizeMode === 'pct') extra = `<div class="num-row"><input type="number" inputmode="numeric" min="1" max="100" value="${o.pct}" data-input="pct" data-scope="${scope}" aria-label="縮小率"><span class="unit">％</span></div>`;
    if (o.sizeMode === 'width') extra = `<div class="num-row"><input type="number" inputmode="numeric" min="1" max="20000" value="${o.width}" data-input="width" data-scope="${scope}" aria-label="横幅"><span class="unit">px（縦は自動）</span></div>`;
    if (o.sizeMode === 'giga') extra = `<div class="num-row"><input type="number" inputmode="decimal" min="0.01" step="0.1" value="${o.gigaValue}" data-input="gigaValue" data-scope="${scope}" aria-label="目標ファイルサイズ"><div class="seg" role="radiogroup">${chip('gigaUnit', 'KB', o.gigaUnit, 'KB', { scope })}${chip('gigaUnit', 'MB', o.gigaUnit, 'MB', { scope })}</div><span class="unit">以下</span></div>`;
    parts.push(field(W.size, `<div class="seg" role="radiogroup">${chip('sizeMode', 'keep', o.sizeMode, L([W.sizeKeep, '']), { scope })}${chip('sizeMode', 'pct', o.sizeMode, L([W.sizePct, '']), { scope })}${chip('sizeMode', 'width', o.sizeMode, L([W.sizeWidth, '']), { scope })}${chip('sizeMode', 'giga', o.sizeMode, L(W.giga), { scope })}</div>${extra}`,
      o.sizeMode === 'giga' ? '画質と大きさを自動で下げて、目標サイズに収めるで（PDFは対象外）' : ''));
    parts.push(speedField(o, scope));
    if (scope.startsWith('g:') && has('pdf')) {
      parts.push(field(W.pdfMode, `<div class="seg wide" role="radiogroup">${chip('pdfMode', 'one', o.pdfMode, L(W.pdfOne), { scope })}${chip('pdfMode', 'each', o.pdfMode, L(W.pdfEach), { scope })}</div>`));
    }
    if (entries.some(e => e.kind === 'heic')) parts.push(`<p class="field-help">${esc(W.heicNote)}</p>`);
  }
  if (g === 'doc') {
    if (has('pdf') || has('png') || has('jpeg')) parts.push(speedField(o, scope));
    if (has('csv') || has('txt')) parts.push(encField(o, scope));
  }
  if (g === 'video') {
    if (has('mp4')) {
      parts.push(field(W.mode, `<div class="seg wide" role="radiogroup">${chip('mode', 'auto', o.mode, L(W.auto), { scope })}${chip('mode', 'kigae', o.mode, L(W.kigae), { scope })}${chip('mode', 'tensei', o.mode, L(W.tensei), { scope })}</div>`,
        o.mode === 'kigae' ? '中身はそのまま、入れ物だけMP4に替える。一瞬で終わる。HEVCの動画はPCで再生できんことがある'
          : o.mode === 'tensei' ? 'H.264で作り直すから、古いAndroidやPCでも再生できる。そのぶん時間はかかる'
            : 'HEVC（iPhoneの高効率）の動画は転生でH.264に、それ以外は着せ替えで一瞬'));
    }
    parts.push(speedField(o, scope));
    if (isIOS && scope.startsWith('g:')) parts.push(`<p class="field-help">${esc(W.iosVideoTip)}</p>`);
  }
  if (g === 'audio') parts.push(speedField(o, scope));
  if (g === 'text') {
    if (has('csv') || has('txt')) parts.push(encField(o, scope));
  }
  return parts.join('');
}

// ファイル1個ぶんの警告（選んだ変換先しだい）
function entryWarnings(e) {
  const w = [];
  if (e.status !== 'ready') return w;
  const t = e.targets;
  if ((e.kind === 'xlsx' || e.kind === 'xls') && t.has('pdf')) w.push(W.looksOff);
  if (e.kind === 'docx' && t.has('txt')) w.push(W.looksOff);
  if (e.kind === 'docx' && t.has('pdf')) w.push(W.wordNote);
  if (e.group === 'video') {
    const i = e.info || {};
    if (i.hdr && ((t.has('mp4') && videoMode(e) === 'tensei') || t.has('gif'))) w.push(W.hdr);
    if ((t.has('mp3') || t.has('m4a') || t.has('wav')) && !i.audio) w.push(W.noAudio);
    if (t.has('gif') && i.duration > 30) w.push(W.gifLong);
    if (t.has('mp4') && e.kind === 'mp4' && videoMode(e) === 'kigae') w.push(W.mp4Already);
  }
  return w;
}

function entryHTML(e, route) {
  const tg = e.status === 'ready' && route === 'gacha' ? targetsFor(e) : [];
  const tgtChips = tg.length ? `<div class="tgts" role="group" aria-label="変換先">${tg.map(t => `<button class="chip tgt" role="checkbox" aria-checked="${e.targets.has(t)}" data-action="tgt" data-id="${e.id}" data-t="${t}">${L(targetLabel(e, t))}</button>`).join('')}</div>` : '';
  const showOshi = (e.kind === 'xlsx' || e.kind === 'xls') ? (e.targets.has('csv') || e.targets.has('pdf')) : e.kind === 'pdf' ? e.targets.size > 0 : false;
  let mine = '';
  if (route === 'gacha' && e.status === 'ready' && e.targets.size) {
    const body = e.own ? `<div class="mine-box"><div class="opts">${settingFields(e.group, e.own, `f:${e.id}`, e.targets, [e])}</div><button class="mini" data-action="mine" data-id="${e.id}">${esc(pun(W.mineOff))}</button></div>`
      : `<button class="mini mine-btn" data-action="mine" data-id="${e.id}">${esc(pun(W.mine))}</button>`;
    if (settingFields(e.group, optsOf(e), `f:${e.id}`, e.targets, [e])) mine = body;
  }
  const lab = route === 'lab' ? labControlsHTML(e) : '';
  return `<li class="file ${e.status}">
      <span class="badge">${esc(BADGE[e.kind] || e.ext || '?')}</span>
      <div class="file-main"><div class="file-name">${esc(e.name)}</div><div class="file-meta">${esc(fileMeta(e))}</div></div>
      <button class="icon-btn" data-action="remove" data-id="${e.id}" aria-label="${esc(e.name)}を外す">${ICON.x}</button>
      ${e.error ? `<div class="note err">${esc(e.error)}</div>` : ''}
      ${tgtChips}${lab}
      ${(e.warn || []).concat(entryWarnings(e)).map(w => `<div class="note warn">${esc(w)}</div>`).join('')}
      ${showOshi ? oshiHTML(e) : ''}
      ${mine}
    </li>`;
}

// ラボドパ：出すものと元素を選ぶ
function labControlsHTML(e) {
  if (e.status !== 'ready' || !e.info) return '';
  const i = e.info;
  const outs = i.kind === 'xps' ? [['all', ['全部入りCSV', '全領域']], ['elem', ['元素ごとのCSV', '選んだ元素']], ['xlsx', ['Excel', 'グラフ付き']]]
    : [['csv', ['CSV', '装置と同じ']], ['xlsx', ['Excel', 'グラフ付き']]];
  let html = `<div class="tgts" role="group" aria-label="出すもの">${outs.map(([k, lbl]) => `<button class="chip tgt" role="checkbox" aria-checked="${e.outs.has(k)}" data-action="lout" data-id="${e.id}" data-o="${k}">${L(lbl)}</button>`).join('')}</div>`;
  if (i.kind === 'xps' && (e.outs.has('elem') || e.outs.has('xlsx'))) {
    const chips = i.regions.map((r, n) => `<button class="sheet" aria-pressed="${e.elems.has(n)}" data-action="elem" data-id="${e.id}" data-n="${n}">${esc(r.tag)}<small>${esc(r.title)}</small></button>`).join('');
    html += `<div class="oshi"><div class="oshi-head"><span class="oshi-title">${esc(pun(W.oshiSheet))}<small>使う元素（${e.elems.size}/${i.regions.length}）</small></span>
      <span class="oshi-tools"><button class="mini" data-action="elem-all" data-id="${e.id}">${esc(pun(W.oshiAll))}</button><button class="mini" data-action="elem-none" data-id="${e.id}">${esc(pun(W.oshiNone))}</button></span></div>
      <div class="sheets">${chips}</div><p class="field-help">元素ごとのCSVとExcel（グラフ）は、選んだ元素だけになるで。全部入りCSVはいつも全領域</p></div>`;
  }
  return html;
}

function groupHTML(g, list) {
  const ready = list.filter(e => e.status === 'ready');
  // 全部同じにする：この種類で選べる変換先をまとめて付け外し
  let matome = '';
  if (ready.length > 1) {
    const all = [];
    for (const e of ready) for (const t of targetsFor(e)) if (!all.includes(t)) all.push(t);
    matome = `<div class="matome"><div class="field-label">${esc(pun(W.matome))}<small>${esc(real(W.matome))}</small></div><div class="tgts">${all.map(t => {
      const sup = ready.filter(e => targetsFor(e).includes(t));
      const on = sup.length && sup.every(e => e.targets.has(t));
      return `<button class="chip tgt" role="checkbox" aria-checked="${on}" data-action="matome" data-g="${g}" data-t="${t}">${L(targetLabel(sup[0], t))}</button>`;
    }).join('')}</div></div>`;
  }
  const tg = new Set();
  for (const e of ready) for (const t of e.targets) tg.add(t);
  const fields = tg.size ? settingFields(g, S.gopts[g], `g:${g}`, tg, ready) : '';
  return `<section class="grp grp-${g}">
    <div class="grp-head"><span class="grp-dot" aria-hidden="true"></span><h2>${esc(W.groups[g])}</h2><span class="grp-count">${list.length}個</span></div>
    ${matome}
    <ul class="files">${list.map(e => entryHTML(e, 'gacha')).join('')}</ul>
    ${fields ? `<details class="grp-opts" ${S.openOpts && S.openOpts[g] ? 'open' : ''} data-g="${g}"><summary>${esc(W.groupSet(W.groups[g]))}</summary><div class="opts">${fields}</div></details>` : ''}
  </section>`;
}

function screenHTML(route) {
  const k = W.cats[route];
  const files = S.files[route];
  const compact = files.length > 0;
  let body = '';
  if (route === 'gacha') {
    const other = files.filter(e => !GROUPS.includes(e.group));
    for (const g of GROUPS) {
      const list = files.filter(e => e.group === g);
      if (list.length) body += groupHTML(g, list);
    }
    if (other.length) body += `<section class="grp"><ul class="files">${other.map(e => entryHTML(e, route)).join('')}</ul></section>`;
  } else {
    body = files.length ? `<ul class="files">${files.map(e => entryHTML(e, route)).join('')}</ul>` : '';
    body += `<section class="opts">${field(W.labOut, `<ul class="lab-out"><li>${esc(W.labXps)}</li><li>${esc(W.labFtir)}</li></ul>`, esc(W.labNote))}</section>`;
  }
  return `<main class="screen cat cat-${route}">
    <header class="topbar">
      <button class="btn-back" data-action="go" data-to="home">${ICON.back}${L(W.back)}</button>
      ${statusRowHTML().replace('status-row"', 'status-row" style="margin:0"')}
    </header>
    <div class="cat-head"><h1 class="cat-title">${esc(k.name)}</h1><span class="cat-real">${esc(k.real)}（${esc(k.formats)}）</span></div>
    <button class="drop ${compact ? 'compact' : ''}" data-action="pick" id="drop">
      <span class="drop-plus">${ICON.plus}</span>
      <span class="drop-text"><span class="drop-title">${esc(pun(compact ? W.addMore : W.pick))}<small>${esc(real(compact ? W.addMore : W.pick))}</small></span>
      ${compact ? '' : `<span class="drop-hint">${esc(route === 'gacha' ? 'なんでも入れてな。変換できる形式がボタンで出るで' : W.pickHint)}</span>`}</span>
    </button>
    ${body}
    ${files.length ? `<div style="display:flex;justify-content:flex-end;margin-top:12px"><button class="mini" data-action="clear">${esc(pun(W.clearAll))}</button></div>` : ''}
    <footer class="cta-bar"><div class="cta-inner">
      <div class="estimate" id="estimate">${estimateHTML(route)}</div>
      <button class="cta" data-action="start" id="cta" ${buildJobs(route).some(j => j.run) ? '' : 'disabled'}>${L(W.start)}</button>
    </div></footer>
  </main>`;
}

function estimateHTML(route) {
  const jobs = buildJobs(route);
  const work = jobs.filter(j => j.run);
  if (!work.length) {
    const files = S.files[route];
    if (!files.length) return '';
    if (files.some(e => e.status === 'ready')) return `<small style="margin:0">${esc(W.noTarget)}</small>`;
    return '<small style="margin:0">変換できるネタがまだない</small>';
  }
  const sec = work.reduce((s, j) => s + j.estimate, 0);
  const n = `<small>${work.length}個の変換</small>`;
  if (sec < 3) return esc(W.estimateTiny) + n;
  return `${esc(W.estimate(Math.max(1, Math.ceil(sec / 30))))}<small>約${esc(fmtDuration(sec))}・${work.length}個の変換</small>`;
}

function settingsHTML() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const heavy = offlineState.heavyReady ? '保存済み' : offlineState.downloading ? `ダウンロード中 ${Math.round(offlineState.heavyProgress * 100)}%` : 'まだ';
  const installSteps = isIOS
    ? '<ol class="steps"><li>Safariでこのページを開く</li><li>下の共有ボタン（四角に上矢印）をタップ</li><li>「ホーム画面に追加」をタップ</li></ol>'
    : isAndroid
      ? '<ol class="steps"><li>Chromeでこのページを開く</li><li>右上の「︙」をタップ</li><li>「ホーム画面に追加」か「アプリをインストール」をタップ</li></ol>'
      : '<ol class="steps"><li>Chrome/Edgeならアドレスバー右のインストールボタンから入れられる</li></ol>';
  return `<main class="screen settings cat-gacha">
    <header class="topbar"><button class="btn-back" data-action="go" data-to="home">${ICON.back}${L(W.back)}</button></header>
    <h1 class="set-title">${esc(pun(W.settings))}</h1>
    <section class="set-group">
      <h2>見た目</h2>
      <div class="set-row"><div class="t">テーマ</div><div class="seg" role="radiogroup">${chip('theme', 'dark', S.theme, L(W.dark))}${chip('theme', 'light', S.theme, L(W.light))}</div></div>
      <label class="set-row"><div><div class="t">本来の意味を表示</div><div class="d">ボタンの下に小さく出る説明</div></div><span class="switch"><input type="checkbox" data-setting="showReal" ${S.showReal ? 'checked' : ''}><span></span></span></label>
    </section>
    <section class="set-group">
      <h2>オフライン（${esc(W.offline)}）</h2>
      <div class="set-row"><div><div class="t">基本セット</div><div class="d">画像・文書・テキスト・ラボ・動画の着せ替え・AVIF</div></div><div class="t">${offlineState.swActive ? 'OK' : '準備中'}</div></div>
      <div class="set-row"><div style="flex:1"><div class="t">動画・音声用の部品（約32MB）</div><div class="d">MP3・M4A・WAV・GIF・転生・一部の着せ替えに使う。${esc(heavy)}</div>
        ${offlineState.downloading ? `<div class="bar"><i style="width:${Math.round(offlineState.heavyProgress * 100)}%"></i></div>` : ''}</div>
        ${offlineState.heavyReady || offlineState.downloading ? '' : `<button class="mini" data-action="heavy">今すぐ保存</button>`}</div>
    </section>
    <section class="set-group">
      <h2>${esc(W.installHint)}</h2>
      <div class="set-row" style="display:block">${standalone ? '<div class="t">もうホーム画面から開いてるで</div>' : installSteps}
        ${S.installEvt && !standalone ? '<button class="mini" data-action="install" style="margin-bottom:8px">ホームに置く</button>' : ''}</div>
    </section>
    <section class="set-group">
      <h2>リセット</h2>
      <div class="set-row"><div><div class="t">アプリを初期化</div><div class="d">保存した部品と設定を消して、最初からやり直す</div></div><button class="mini" data-action="reset">初期化</button></div>
    </section>
    <p class="about">${esc(W.app)} v${esc(VERSION)}<br>${esc(W.privacy)}<br>使っている部品のライセンスは <a href="vendor/LICENSES.txt" target="_blank" rel="noopener">こちら</a></p>
  </main>`;
}

function overlayHTML() {
  const r = S.run;
  if (!r) return '';
  if (r.phase === 'running') {
    return `<div class="overlay cat-${r.route}" role="dialog" aria-modal="true" aria-label="変換中">
      <div class="run-wrap">
        ${brainSVG({ juice: true, cls: 'gauge', id: 'gauge' })}
        <div class="gauge-label">${esc(pun(W.gauge))}</div>
        <div class="pct" id="run-pct">0<small>%</small></div>
        <div class="remain" id="run-remain">${esc(W.remainUnknown)}</div>
        <div class="remain-sub" id="run-remain-sub"></div>
        <div class="current" id="run-current"></div>
        <div class="status-line" id="run-status"></div>
        ${r.long ? `<p class="hint">${esc(W.keepScreen)}</p>` : ''}
        <button class="btn-outline" data-action="cancel">${L(W.cancel)}</button>
      </div></div>`;
  }
  const ok = r.results;
  const total = ok.reduce((s, x) => s + x.blob.size, 0);
  const summary = [`${ok.length}個できた（合計${fmtBytes(total)}）`];
  if (r.failures.length) summary.push(`${r.failures.length}個 ${W.fail}`);
  if (r.skipped.length) summary.push(`${r.skipped.length}個 そのまま`);
  const shareOK = !isIOS && ok.length && canShareFiles(ok.slice(0, 1).map(x => toFile(x)));
  const list = ok.map((x, i) => `<li class="result">
      <div class="file-main"><div class="file-name">${esc(x.name).replace(/_/g, '_<wbr>')}</div><div class="file-meta">${esc(fmtBytes(x.blob.size))}</div></div>
      <div class="result-actions"><button class="mini" data-action="save-one" data-i="${i}">${esc(pun(W.save))}</button>${shareOK ? `<button class="mini" data-action="share-one" data-i="${i}">${esc(pun(W.share))}</button>` : ''}</div>
      ${(x.notes || []).map(n => `<div class="note ${/知らんけど|やん|かも|取れんかった|ずれやすい/.test(n) ? 'warn' : 'info'}">${esc(n)}</div>`).join('')}
    </li>`).join('');
  const fails = r.failures.map(f => `<li class="result fail"><div class="file-main"><div class="file-name">${esc(W.fail)} ${esc(f.name)}</div><div class="file-meta">${esc(f.reason)}</div></div></li>`).join('');
  const skips = r.skipped.map(f => `<li class="result"><div class="file-main"><div class="file-name">${esc(f.name)}</div><div class="file-meta">${esc(f.reason)}</div></div></li>`).join('');
  const saveRow = ok.length > 1
    ? `<div class="save-row"><button class="btn-fill" data-action="save-zip">${L(W.zip)}</button><button class="btn-line" data-action="save-bara">${L(W.bara)}</button></div>`
    : ok.length === 1 ? `<div class="save-row single"><button class="btn-fill" data-action="save-one" data-i="0">${L(W.save)}</button></div>` : '';
  return `<div class="overlay cat-${r.route}" role="dialog" aria-modal="true" aria-label="変換完了">
    <div class="done-wrap">
      <h2 class="done-title">${ok.length ? esc(W.done) : esc(W.fail)}</h2>
      <p class="done-sub">${esc(W.more)}</p>
      <p class="done-summary">${esc(summary.join('、'))}</p>
      ${saveRow}
      ${ok.length ? `<ul class="results">${list}</ul>` : ''}
      ${fails ? `<div class="section-label">${esc(W.fail)}</div><ul class="results">${fails}</ul>` : ''}
      ${skips ? `<div class="section-label">そのままにしたやつ</div><ul class="results">${skips}</ul>` : ''}
      <div class="done-actions"><button class="btn-fill" data-action="again">${L(W.moreBtn)}</button><button class="btn-line" data-action="finish">${L(W.back)}</button></div>
    </div></div>`;
}

function modalHTML() {
  const m = S.modal;
  if (!m) return '';
  return `<div class="modal-backdrop cat-${m.route || 'gacha'}" role="presentation"><div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title">
    <h2 id="modal-title">${esc(m.title)}</h2>${m.body}
    <div class="modal-actions"><button class="btn-fill" data-action="modal-ok">${L(m.ok)}</button><button class="btn-line" data-action="modal-cancel">${L(m.cancel)}</button></div>
  </div></div>`;
}

function toastHTML() {
  let html = '';
  if (offlineState.updateWaiting) html += `<button class="toast update" data-action="update">${esc(W.updateReady)}</button>`;
  if (S.toast) html += `<div class="toast" role="status">${esc(S.toast)}</div>`;
  return html;
}

let toastTimer = null;
function toast(msg, ms = 3200) {
  S.toast = msg;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { S.toast = null; render(); }, ms);
}

// 再描画せずに一部だけ更新
function refreshEstimate() {
  if (!ROUTES.includes(S.route)) return;
  const est = document.getElementById('estimate');
  if (est) est.innerHTML = estimateHTML(S.route);
  const cta = document.getElementById('cta');
  if (cta) cta.disabled = !buildJobs(S.route).some(j => j.run);
}

// ───────── PDFのサムネ（見えたものから順に描く） ─────────
let thumbObserver = null;
const thumbQueue = [];
let thumbBusy = false;
async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  try {
    while (thumbQueue.length) {
      const { id, n } = thumbQueue.shift();
      const e = findEntry(id);
      if (!e || !e.info || !e.info.doc || e.info.thumbs.has(n)) continue;
      try {
        const { pdfThumb } = await import('./conv/pdf.js');
        const url = await pdfThumb(e.info.doc, n, 110);
        e.info.thumbs.set(n, url);
        const img = document.querySelector(`img[data-thumb="${n}"][data-id="${id}"]`);
        if (img) { img.src = url; img.removeAttribute('data-thumb'); }
      } catch { /* サムネが無くても選べる */ }
    }
  } finally { thumbBusy = false; }
}
function afterRender() {
  const imgs = $app.querySelectorAll('img[data-thumb]');
  if (thumbObserver) thumbObserver.disconnect();
  if (!imgs.length) return;
  thumbObserver = new IntersectionObserver(entries => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      const img = en.target;
      thumbObserver.unobserve(img);
      thumbQueue.push({ id: Number(img.dataset.id), n: Number(img.dataset.thumb) });
    }
    pumpThumbs();
  }, { rootMargin: '200px' });
  imgs.forEach(img => thumbObserver.observe(img));
}

// ───────── ファイルの受け付け ─────────
function findEntry(id) {
  for (const r of ROUTES) { const e = S.files[r].find(f => f.id === id); if (e) return e; }
  return null;
}

function kindOf(file) {
  const ext = extOf(file.name);
  return KIND_BY_EXT[ext] || KIND_BY_MIME[file.type] || null;
}

function addFiles(route, fileList) {
  const list = [...fileList];
  if (!list.length) return;
  for (const file of list) {
    const kind = kindOf(file);
    const group = kind ? GROUP_OF[kind] : null;
    const e = { id: ++idSeq, file, name: file.name || 'ファイル', size: file.size, ext: extOf(file.name), kind, group, status: 'checking', error: '', warn: [], info: null, targets: new Set(), own: null };
    if (!kind) { e.status = 'error'; e.error = W.unsupported; }
    else if (route === 'gacha' && group === 'lab') { e.status = 'error'; e.error = W.wrongPlace('ラボドパ'); }
    else if (route === 'lab' && group !== 'lab') { e.status = 'error'; e.error = W.wrongPlace('ドパガチャ'); }
    S.files[route].push(e);
    if (e.status === 'checking') inspect(e).then(() => { if (S.route === route && !S.run) render(); });
  }
  render();
}

async function inspect(e) {
  try {
    if (e.group === 'image') {
      const { sniffImage, imageSize } = await import('./conv/image.js');
      const head = new Uint8Array(await e.file.slice(0, 256 * 1024).arrayBuffer());
      const k = sniffImage(head, e.ext);
      if (!k) throw new Error(W.unsupported);
      e.kind = k;
      e.info = imageSize(head, k) || {};
    } else if (e.group === 'doc') {
      const head = new Uint8Array(await e.file.slice(0, 8).arrayBuffer());
      const isZip = head[0] === 0x50 && head[1] === 0x4B;
      const isOle = head[0] === 0xD0 && head[1] === 0xCF;
      if (e.kind === 'doc' || (e.kind === 'docx' && isOle)) throw new Error(W.docOld);
      if (e.kind === 'docx' && !isZip) throw new Error('Wordファイルとして読めん…');
      if (e.kind === 'xlsx' || e.kind === 'xls') {
        const { openWorkbook } = await import('./conv/excel.js');
        const wb = await openWorkbook(e.file);
        if (!wb.sheets.length) throw new Error('シートが1枚もない');
        const visible = wb.sheets.filter(s => !s.hidden);
        e.info = { key: wb.key, sheets: wb.sheets, selected: new Set((visible.length ? visible : wb.sheets).map(s => s.name)) };
      }
      if (e.kind === 'pdf') {
        const { openPdf } = await import('./conv/pdf.js');
        const doc = await openPdf(e.file);
        const all = new Set();
        for (let n = 1; n <= doc.numPages; n++) all.add(n);
        e.info = { doc, pages: doc.numPages, selected: all, thumbs: new Map() };
      }
      if (!e.info) e.info = {};
    } else if (e.group === 'video') {
      const { probeMedia, MAX_SECONDS } = await import('./conv/media.js');
      const p = await probeMedia(e.file);
      if (p.error) throw new Error('動画が読めんかった（MOVかMP4で撮ったものか確認してな）');
      if (p.duration > MAX_SECONDS) throw new Error(W.tooLong(Math.round(p.duration / 60)));
      if (!p.video && !p.audio) throw new Error('映像も音声も入ってない…');
      e.info = p;
    } else if (e.group === 'audio') {
      const { probeAudio, MAX_SECONDS } = await import('./conv/media.js');
      const p = await probeAudio(e.file);
      if (p.duration > MAX_SECONDS) throw new Error(W.tooLong(Math.round(p.duration / 60)));
      e.info = p;
    } else if (e.group === 'text') {
      e.info = {};
    } else if (e.group === 'lab') {
      const { sniffLab, parseSSF, parseSPA } = await import('./conv/lab.js');
      const buf = await e.file.arrayBuffer();
      const k = sniffLab(new Uint8Array(buf, 0, Math.min(64, buf.byteLength)));
      if (k !== e.kind) throw new Error(e.kind === 'ssf' ? W.labNotSsf : W.labNotSpa);
      try {
        if (k === 'ssf') e.info = { kind: 'xps', ...parseSSF(buf) };
        else e.info = { kind: 'ftir', ...parseSPA(buf) };
      } catch (err) {
        throw new Error(`${k === 'ssf' ? W.labNotSsf : W.labNotSpa}（${err.message}）`);
      }
      e.outs = new Set(k === 'ssf' ? ['all', 'elem', 'xlsx'] : ['csv', 'xlsx']);
      if (k === 'ssf') e.elems = new Set(e.info.regions.map((_, n) => n));
    }
    if (e.group !== 'lab') {
      const r = recommend(e);
      e.targets = new Set(r ? [r] : []);
    }
    e.status = 'ready';
  } catch (err) {
    e.status = 'error';
    e.error = err.message || '読めんかった';
  }
}

function disposeEntry(e) {
  const i = e.info;
  if (!i) return;
  if (i.doc) { try { i.doc.destroy(); } catch { /* */ } }
  if (i.thumbs) for (const u of i.thumbs.values()) URL.revokeObjectURL(u);
  if (i.key) import('./conv/excel.js').then(m => m.closeWorkbook(i.key));
}

function clearRoute(route) {
  S.files[route].forEach(disposeEntry);
  S.files[route] = [];
}

// ───────── 仕事の組み立て（1ファイル×1変換先＝1つの仕事） ─────────
const TEXT_MIME = { csv: 'text/csv', txt: 'text/plain', json: 'application/json' };
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
let ffmpegReady = false;

function buildJobs(route) {
  const jobs = [];
  const ready = S.files[route].filter(e => e.status === 'ready');
  if (route === 'lab') {
    for (const e of ready) labJobs(e, jobs);
    return jobs;
  }
  let bootCounted = ffmpegReady; // エンジン起動の時間は最初の1回だけ数える
  const pdfMerge = [];
  for (const e of ready) {
    const o = optsOf(e);
    const base = safeName(baseName(e.name));
    for (const t of targetsFor(e)) {
      if (!e.targets.has(t)) continue;
      const tl = pun(targetLabel(e, t));
      const label = `${e.name} → ${tl}`;
      if (e.group === 'image') {
        if (t === 'pdf') {
          if (S.gopts.image.pdfMode === 'one') { pdfMerge.push(e); continue; }
          jobs.push({ label, estimate: estimateImage(e, { ...o, target: 'jpeg', sizeMode: o.sizeMode === 'giga' ? 'keep' : o.sizeMode }) + 0.3,
            run: async ({ signal, onProgress }) => {
              const { imagesToPdf } = await import('./conv/image.js');
              const blob = await imagesToPdf([{ file: e.file, kind: e.kind, opts: o }], { signal, onProgress });
              return [{ name: `${base}.pdf`, blob, notes: [] }];
            } });
          continue;
        }
        const opts = { ...o, target: t, gigaBytes: Number(o.gigaValue) * (o.gigaUnit === 'MB' ? 1024 * 1024 : 1024) };
        jobs.push({ label, estimate: estimateImage(e, opts) * (t === 'avif' ? 4 : t === 'gif' ? 1.5 : 1),
          run: async ({ signal, onProgress }) => {
            const { convertImage } = await import('./conv/image.js');
            const r = await convertImage(e.file, e.kind, opts, { signal, onProgress });
            return [{ name: `${base}.${IMG_EXT[t]}`, blob: r.blob, notes: r.notes }];
          } });
      }
      if (e.group === 'doc') docJob(e, t, o, base, label, jobs);
      if (e.group === 'video' || e.group === 'audio') {
        const mode = e.group === 'video' && t === 'mp4' ? videoMode(e) : 'kigae';
        if (t === 'mp4' && mode === 'kigae' && e.kind === 'mp4') { jobs.push({ label, estimate: 0, skip: W.already('MP4') }); continue; }
        const p = e.info || {};
        const long = t !== 'mp4' || mode === 'tensei' || (p.audio && !AAC_LIKE.has(p.audio.codec));
        let estimate = estimateMedia(e, { target: t === 'mp4' ? 'mp4' : 'mp3', mode, speed: o.speed }, bootCounted);
        if (t === 'gif') estimate = estimateMedia(e, { target: 'mp4', mode: 'tensei', speed: 'fast' }, bootCounted) * 0.6;
        if (t === 'wav' || t === 'm4a') estimate *= 0.6;
        if (long) bootCounted = true;
        const hdr = !!(p.hdr && ((t === 'mp4' && mode === 'tensei') || t === 'gif'));
        jobs.push({
          label, long, ffmpeg: long, estimate, size: e.size, tensei: t === 'mp4' && mode === 'tensei', gif: t === 'gif',
          run: async ({ signal, onProgress, onStatus }) => {
            const { convertMedia } = await import('./conv/media.js');
            const r = await convertMedia({ file: e.file, probe: e.info, target: t, mode, speed: o.speed }, { signal, onProgress, onStatus });
            return [{ name: `${base}.${r.ext}`, blob: r.blob, notes: hdr ? [W.hdr, ...r.notes] : r.notes }];
          },
        });
      }
      if (e.group === 'text') {
        jobs.push({ label, estimate: estimateText(e) * (t === 'xlsx' ? 2 : 1),
          run: async () => {
            const { text } = decodeText(await e.file.arrayBuffer());
            if (t === 'xlsx') {
              const { textToRows } = await import('./conv/text.js');
              const { rowsToXlsx } = await import('./conv/more.js');
              const { rows, warnings } = textToRows(text, e.kind);
              return [{ name: `${base}.xlsx`, blob: await rowsToXlsx(rows, base), notes: warnings }];
            }
            const { convertText } = await import('./conv/text.js');
            const { encodeOut, ENC_LABEL } = await import('./conv/more.js');
            const r = convertText(text, e.kind, t, { bom: false });
            const enc = t === 'json' ? 'utf8' : o.enc;
            const notes = [...r.warnings];
            if (t !== 'json') notes.push(`文字コード：${ENC_LABEL[enc]}`);
            return [{ name: `${base}.${t}`, blob: new Blob([encodeOut(r.content, enc)], { type: TEXT_MIME[t] }), notes }];
          } });
      }
    }
  }
  if (pdfMerge.length) {
    const first = safeName(baseName(pdfMerge[0].name));
    const name = pdfMerge.length === 1 ? `${first}.pdf` : `${first}_ほか${pdfMerge.length - 1}枚.pdf`;
    jobs.push({ label: `画像${pdfMerge.length}枚 → PDF（まとめて1つ）`,
      estimate: pdfMerge.reduce((s, e) => s + estimateImage(e, { ...optsOf(e), target: 'jpeg', sizeMode: 'keep' }) + 0.3, 0),
      run: async ({ signal, onProgress }) => {
        const { imagesToPdf } = await import('./conv/image.js');
        const blob = await imagesToPdf(pdfMerge.map(e => ({ file: e.file, kind: e.kind, opts: optsOf(e) })), { signal, onProgress });
        return [{ name, blob, notes: pdfMerge.length > 1 ? [`${pdfMerge.length}ページのPDFにまとめたで`] : [] }];
      } });
  }
  return jobs;
}

function docJob(e, t, o, base, label, jobs) {
  const est = estimateDoc(e, o);
  if (e.kind === 'docx') {
    if (t === 'pdf') {
      jobs.push({ label, estimate: est, long: true,
        run: async ({ signal, onProgress }) => {
          const { docxToPdf } = await import('./conv/word.js');
          const r = await docxToPdf(e.file, { speed: o.speed, signal, onProgress });
          return [{ name: `${base}.pdf`, blob: r.blob, notes: [`${r.pages}ページのPDFにしたで`] }];
        } });
    } else {
      jobs.push({ label, estimate: 0.5,
        run: async () => {
          const { docxToText, encodeOut } = await import('./conv/more.js');
          const text = await docxToText(e.file);
          return [{ name: `${base}.txt`, blob: new Blob([encodeOut(text, o.enc)], { type: 'text/plain' }), notes: [W.looksOff] }];
        } });
    }
    return;
  }
  if (e.kind === 'xlsx' || e.kind === 'xls') {
    const names = e.info.sheets.map(s => s.name).filter(n => e.info.selected.has(n));
    if (!names.length) return;
    if (t === 'csv') {
      jobs.push({ label, estimate: est,
        run: async ({ onProgress }) => {
          const { sheetToCSV } = await import('./conv/excel.js');
          const { encodeOut } = await import('./conv/more.js');
          const outs = [];
          for (const [i, n] of names.entries()) {
            const csv = await sheetToCSV(e.info.key, n, false);
            const name = e.info.sheets.length === 1 ? `${base}.csv` : `${base}_${safeName(n)}.csv`;
            outs.push({ name, blob: new Blob([encodeOut(csv, o.enc)], { type: 'text/csv' }), notes: [] });
            onProgress((i + 1) / names.length);
          }
          return outs;
        } });
    } else {
      jobs.push({ label, estimate: est * 4 + names.length * 1.5, long: true,
        run: async ({ signal, onProgress }) => {
          const { sheetToHTML } = await import('./conv/excel.js');
          const { excelToPdf } = await import('./conv/more.js');
          const r = await excelToPdf(sheetToHTML, e.info.key, names, { speed: o.speed, signal, onProgress });
          return [{ name: `${base}.pdf`, blob: r.blob, notes: [`${names.length}シート・${r.pages}ページのPDFにしたで`, W.looksOff] }];
        } });
    }
    return;
  }
  if (e.kind === 'pdf') {
    const pages = [...e.info.selected].sort((a, b) => a - b);
    if (!pages.length) return;
    if (t === 'txt') {
      jobs.push({ label, estimate: 0.3 + pages.length * 0.1,
        run: async ({ signal, onProgress }) => {
          const { pdfToText, encodeOut } = await import('./conv/more.js');
          const r = await pdfToText(e.info.doc, pages, { signal, onProgress });
          if (r.empty) throw new Error(W.scanPdf);
          return [{ name: `${base}.txt`, blob: new Blob([encodeOut(r.text, o.enc)], { type: 'text/plain' }), notes: [] }];
        } });
      return;
    }
    jobs.push({ label, estimate: est,
      run: async ({ signal, onProgress }) => {
        const { renderPdfPage } = await import('./conv/pdf.js');
        const { encodeRendered, releaseCanvas } = await import('./conv/image.js');
        const ext = t === 'png' ? 'png' : 'jpg';
        const pad = String(e.info.pages).length;
        const outs = [];
        for (const [i, n] of pages.entries()) {
          if (signal.aborted) throw new Cancelled();
          const r = await renderPdfPage(e.info.doc, n, o.speed === 'quality' ? 300 / 72 : 2);
          const blob = await encodeRendered(r, t, o.speed === 'quality' ? 92 : 85, o.speed);
          releaseCanvas(r.canvas);
          outs.push({ name: `${base}_p${String(n).padStart(Math.max(2, pad), '0')}.${ext}`, blob, notes: [] });
          onProgress((i + 1) / pages.length);
        }
        return outs;
      } });
  }
}

function labJobs(e, jobs) {
  const base = safeName(baseName(e.name));
  if (!e.outs.size) return;
  const x = e.info;
  if (x.kind === 'xps' && !e.outs.has('all') && !e.elems.size) return;
  jobs.push({
    label: e.name, estimate: x.kind === 'xps' ? 0.6 : 0.3,
    run: async () => {
      const lab = await import('./conv/lab.js');
      const outs = [];
      if (x.kind === 'ftir') {
        if (e.outs.has('csv')) outs.push({ name: `${base}.CSV`, blob: new Blob([lab.spaCSV(x).text], { type: 'text/csv' }), notes: [] });
        if (e.outs.has('xlsx')) outs.push({ name: `${base}.xlsx`, blob: await lab.spaXlsx(x, base, base), notes: ['グラフつき（横軸は左が4000側）'] });
        return outs;
      }
      const pick = [...e.elems].sort((a, b) => a - b);
      const all = `${base}.csv`;
      if (e.outs.has('all')) outs.push({ name: all, blob: new Blob([lab.xpsCSV(x, all)], { type: 'text/csv' }), notes: [`全部入り（${x.regions.length}領域）`] });
      if (e.outs.has('elem')) {
        for (const i of pick) {
          const nm = `${base}_${x.regions[i].tag}.csv`;
          outs.push({ name: nm, blob: new Blob([lab.xpsCSV(x, nm, [i])], { type: 'text/csv' }), notes: [] });
        }
      }
      if (e.outs.has('xlsx') && pick.length) {
        outs.push({ name: `${base}.xlsx`, blob: await lab.xpsXlsx(x, all, base, pick), notes: [`グラフ${pick.length}個つき（${pick.map(i => x.regions[i].tag).join(' ')}・横軸は左が大きい）`] });
      }
      return outs;
    },
  });
}

// ───────── 変換の実行 ─────────
function confirmModal({ route, title, body, ok, cancel }) {
  return new Promise(resolve => {
    S.modal = { route, title, body, ok, cancel, resolve };
    render();
    setTimeout(() => { const b = document.querySelector('[data-action="modal-ok"]'); if (b) b.focus(); }, 30);
  });
}

async function startRun(route) {
  if (S.run) return;
  const jobs = buildJobs(route);
  const work = jobs.filter(j => j.run);
  if (!work.length) return;
  const totalEst = Math.max(0.5, work.reduce((s, j) => s + j.estimate, 0));

  // スマホで重そうなら先に警告（PCのほうが速い）
  if (isMobile) {
    const reasons = [];
    if (totalEst > 180) reasons.push(`予想：約${fmtDuration(totalEst)}かかる`);
    if (work.some(j => j.tensei)) reasons.push('「転生」は動画を1コマずつ作り直すから、スマホだとかなり時間がかかる');
    if (work.some(j => j.gif)) reasons.push('動画→GIFは1コマずつ作るから、スマホだと時間がかかる');
    if (work.some(j => j.ffmpeg && j.size > 400 * 1024 * 1024)) reasons.push('動画がでかいから、途中でメモリが足りなくなるかも');
    if (reasons.length) {
      const go = await confirmModal({
        route, title: W.heavy,
        body: `<ul>${reasons.map(r => `<li>${esc(r)}</li>`).join('')}</ul><p><strong>${esc(W.pcBetter)}</strong>。${esc(W.keepScreen)}</p>`,
        ok: W.heavyGo, cancel: W.heavyStop,
      });
      if (!go) return;
    }
  }

  const abort = new AbortController();
  S.run = { route, phase: 'running', abort, long: totalEst > 20 || work.some(j => j.long), startedAt: performance.now() };
  render();
  keepAwake(true);

  const namer = uniqueNamer();
  const results = [], failures = [], skipped = [];
  for (const j of jobs) if (j.skip) skipped.push({ name: j.label, reason: j.skip });
  let doneEst = 0;
  let progress = 0;
  const t0 = performance.now();
  const tick = setInterval(() => updateRunUI(progress, t0, totalEst), 500);
  updateRunUI(0, t0, totalEst);

  for (const [i, job] of work.entries()) {
    if (abort.signal.aborted) break;
    setRunText('run-current', `${i + 1}/${work.length}　${job.label}`);
    setRunText('run-status', '');
    try {
      const outs = await job.run({
        signal: abort.signal,
        onProgress: p => {
          progress = Math.min(0.999, (doneEst + job.estimate * Math.max(0, Math.min(1, p))) / totalEst);
        },
        onStatus: (phase, p) => {
          if (phase === 'download') setRunText('run-status', W.ffmpegDownloading(Math.round(p * 100)));
          else if (phase === 'boot') setRunText('run-status', W.ffmpegLoading);
          else setRunText('run-status', '');
          if (phase === 'run') ffmpegReady = true;
        },
      });
      for (const o of outs) results.push({ ...o, name: namer(o.name) });
    } catch (err) {
      if (err instanceof Cancelled || abort.signal.aborted) break;
      console.error(err);
      failures.push({ name: job.label, reason: err.message || '原因不明' });
    }
    doneEst += job.estimate;
    progress = Math.min(0.999, doneEst / totalEst);
  }
  clearInterval(tick);
  keepAwake(false);

  if (abort.signal.aborted) {
    S.run = null;
    toast('スマホ置いた（キャンセルした）');
    return;
  }
  S.run = { route, phase: 'done', results, failures, skipped };
  render();
  const top = document.querySelector('.overlay');
  if (top) top.scrollTop = 0;
}

function setRunText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function updateRunUI(p, t0, totalEst) {
  const elapsed = (performance.now() - t0) / 1000;
  const pctEl = document.getElementById('run-pct');
  if (!pctEl) return;
  pctEl.innerHTML = `${Math.floor(p * 100)}<small>%</small>`;
  const juice = document.getElementById('gauge-juice');
  if (juice) juice.style.transform = `translateY(${(88 - 78 * p).toFixed(2)}px)`;
  // 実際の速さで残り時間を補正
  let remaining;
  if (p > 0.03 && elapsed > 1.5) {
    const projected = elapsed / p;
    const w = Math.min(1, p * 3);
    remaining = Math.max(0, (projected * w + totalEst * (1 - w)) - elapsed);
  } else remaining = Math.max(0, totalEst - elapsed);
  const r = document.getElementById('run-remain');
  const rs = document.getElementById('run-remain-sub');
  if (r) r.textContent = remaining < 30 ? W.remainTiny : W.remain(Math.ceil(remaining / 30));
  if (rs) rs.textContent = remaining < 3 ? 'もうすぐ' : `約${fmtDuration(remaining)}`;
}

function toFile(x) {
  return new File([x.blob], x.name, { type: x.blob.type || 'application/octet-stream' });
}

// iPhoneのホーム画面アプリはダウンロードが苦手なので、共有シート（写真・ファイルに保存）を使う
async function saveOne(x) {
  if (isIOS) {
    const f = toFile(x);
    if (canShareFiles([f])) {
      try { await shareFiles([f]); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
  }
  downloadBlob(x.blob, x.name);
}

async function saveZip() {
  const r = S.run;
  const total = r.results.reduce((s, x) => s + x.blob.size, 0);
  if (isMobile && total > 500 * 1024 * 1024) toast(W.zipBig, 4000);
  else toast('ZIPを作ってる…', 60000);
  try {
    await loadScript(new URL('../vendor/jszip/jszip.min.js', import.meta.url).href);
    const zip = new window.JSZip();
    for (const x of r.results) zip.file(x.name, x.blob, { binary: true });
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
    const z = { blob, name: `dopahen_${stamp()}.zip` };
    if (isIOS) {
      // 共有シートはタップの直後しか開けないので、もう一回タップしてもらう
      S.toast = null;
      const ok = await confirmModal({ route: r.route, title: 'ZIPできたで', body: `<p>${esc(z.name)}（${esc(fmtBytes(blob.size))}）</p>`, ok: ['保存する', '「ファイル」に保存'], cancel: ['やめとく', '閉じる'] });
      if (ok) await saveOne(z);
      return;
    }
    downloadBlob(z.blob, z.name);
    toast('ZIPを保存したで');
  } catch (e) {
    toast('ZIPが作れんかった：' + (e.message || ''));
  }
}

async function saveBara() {
  const r = S.run;
  const files = r.results.map(toFile);
  if (isMobile && canShareFiles(files)) {
    try { await shareFiles(files); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  for (const x of r.results) {
    downloadBlob(x.blob, x.name);
    await sleep(450);
  }
}

// ───────── 操作 ─────────
// scope: "g:image"（その種類の全体設定） / "f:12"（そのファイルだけの設定）
function setOpt(scope, key, val) {
  if (scope && scope.startsWith('f:')) {
    const e = findEntry(Number(scope.slice(2)));
    if (e && e.own) e.own[key] = val;
    return;
  }
  const g = scope ? scope.slice(2) : '';
  if (!S.gopts[g]) return;
  S.gopts[g][key] = val;
  store.set('gopts.' + g, S.gopts[g]);
}

function toggle(set, v) { set.has(v) ? set.delete(v) : set.add(v); }

$app.addEventListener('click', async ev => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const a = el.dataset.action;
  const route = S.route;
  const e = el.dataset.id ? findEntry(Number(el.dataset.id)) : null;
  switch (a) {
    case 'go': location.hash = el.dataset.to === 'home' ? '#/' : '#/' + el.dataset.to; break;
    case 'pick':
      // 装置のファイルや音声はスマホが種類を知らないことがあるので、絞らずに選ばせる
      $picker.accept = '';
      $picker.value = '';
      $picker.click();
      break;
    case 'remove': {
      const list = S.files[route];
      const i = list.findIndex(f => f.id === Number(el.dataset.id));
      if (i >= 0) { disposeEntry(list[i]); list.splice(i, 1); }
      render();
      break;
    }
    case 'clear': clearRoute(route); render(); break;
    case 'tgt': if (e) { toggle(e.targets, el.dataset.t); render(); } break;
    case 'matome': {
      const g = el.dataset.g, t = el.dataset.t;
      const sup = S.files.gacha.filter(f => f.group === g && f.status === 'ready' && targetsFor(f).includes(t));
      const on = sup.every(f => f.targets.has(t));
      for (const f of sup) { if (on) f.targets.delete(t); else f.targets.add(t); }
      render();
      break;
    }
    case 'mine': if (e) { e.own = e.own ? null : { ...S.gopts[e.group] }; render(); } break;
    case 'lout': if (e) { toggle(e.outs, el.dataset.o); render(); } break;
    case 'elem': if (e) { toggle(e.elems, Number(el.dataset.n)); render(); } break;
    case 'elem-all': if (e) { e.elems = new Set(e.info.regions.map((_, n) => n)); render(); } break;
    case 'elem-none': if (e) { e.elems = new Set(); render(); } break;
    case 'opt': {
      const key = el.dataset.key, val = el.dataset.val;
      if (key === 'theme') { S.theme = val; store.set('theme', val); render(); break; }
      setOpt(el.dataset.scope, key, val);
      render();
      break;
    }
    case 'sheet': {
      const n = el.dataset.sheet;
      toggle(e.info.selected, n);
      el.setAttribute('aria-pressed', String(e.info.selected.has(n)));
      updateOshiCount(el, e);
      refreshEstimate();
      break;
    }
    case 'page': {
      const n = Number(el.dataset.page);
      toggle(e.info.selected, n);
      el.setAttribute('aria-pressed', String(e.info.selected.has(n)));
      updateOshiCount(el, e);
      refreshEstimate();
      break;
    }
    case 'oshi-all':
    case 'oshi-none': {
      if (e.kind === 'pdf') { e.info.selected = new Set(); if (a === 'oshi-all') for (let n = 1; n <= e.info.pages; n++) e.info.selected.add(n); }
      else e.info.selected = new Set(a === 'oshi-all' ? e.info.sheets.map(s => s.name) : []);
      render();
      break;
    }
    case 'start': startRun(route); break;
    case 'cancel': if (S.run && S.run.abort) { S.run.abort.abort(); setRunText('run-status', '止めてる…'); } break;
    case 'save-one': saveOne(S.run.results[Number(el.dataset.i)]); break;
    case 'share-one': {
      const x = S.run.results[Number(el.dataset.i)];
      try { await shareFiles([toFile(x)]); } catch (err) { if (!err || err.name !== 'AbortError') downloadBlob(x.blob, x.name); }
      break;
    }
    case 'save-zip': saveZip(); break;
    case 'save-bara': saveBara(); break;
    case 'again': { const r = S.run.route; S.run = null; clearRoute(r); render(); window.scrollTo(0, 0); break; }
    case 'finish': { const r = S.run.route; S.run = null; clearRoute(r); location.hash = '#/'; render(); break; }
    case 'modal-ok':
    case 'modal-cancel': {
      const m = S.modal;
      S.modal = null;
      if (m) m.resolve(a === 'modal-ok');
      render();
      break;
    }
    case 'heavy': downloadHeavy(); break;
    case 'install': if (S.installEvt) { S.installEvt.prompt(); S.installEvt = null; render(); } break;
    case 'update': applyUpdate(); break;
    case 'reset': {
      const ok = await confirmModal({ route: 'gacha', title: 'アプリを初期化する？', body: '<p>保存した部品と設定が消える。ファイルには何もせえへん。</p>', ok: ['初期化する', 'リセット'], cancel: ['やめとく', 'キャンセル'] });
      if (!ok) break;
      await clearAllCaches();
      try { Object.keys(localStorage).filter(k => k.startsWith('dopahen.')).forEach(k => localStorage.removeItem(k)); } catch { /* */ }
      location.reload();
      break;
    }
    default: break;
  }
});

// 全体設定の開け閉めを覚えておく（再描画で閉じないように）
$app.addEventListener('toggle', ev => {
  const d = ev.target;
  if (d && d.matches && d.matches('details.grp-opts')) {
    S.openOpts = S.openOpts || {};
    S.openOpts[d.dataset.g] = d.open;
  }
}, true);

function updateOshiCount(el, e) {
  const box = el.closest('.oshi');
  if (!box) return;
  const small = box.querySelector('.oshi-title small');
  const total = e.kind === 'pdf' ? e.info.pages : e.info.sheets.length;
  const r = e.kind === 'pdf' ? real(W.oshiPage) : real(W.oshiSheet);
  if (small) small.textContent = `${r}（${e.info.selected.size}/${total}）`;
}

$app.addEventListener('input', ev => {
  const el = ev.target;
  if (el.dataset.input) {
    let v = el.value;
    if (el.type === 'range' || el.type === 'number') v = Number(v);
    if (el.dataset.input === 'quality') { const out = document.querySelector(`output[data-out="${el.dataset.scope}"]`); if (out) out.textContent = v; }
    if (el.type === 'number' && !(v > 0)) return;
    setOpt(el.dataset.scope, el.dataset.input, v);
    refreshEstimate();
  }
});
$app.addEventListener('change', ev => {
  const el = ev.target;
  if (el.dataset.setting) {
    S[el.dataset.setting] = el.checked;
    store.set(el.dataset.setting, el.checked);
    render();
  }
});

$picker.addEventListener('change', () => {
  if (ROUTES.includes(S.route) && $picker.files && $picker.files.length) addFiles(S.route, $picker.files);
});

// ドラッグ＆ドロップ（PC）
let dragDepth = 0;
window.addEventListener('dragenter', e => { if (!ROUTES.includes(S.route)) return; e.preventDefault(); dragDepth++; const d = document.getElementById('drop'); if (d) d.classList.add('dragging'); });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) { const d = document.getElementById('drop'); if (d) d.classList.remove('dragging'); } });
window.addEventListener('dragover', e => { if (ROUTES.includes(S.route)) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!ROUTES.includes(S.route)) return;
  e.preventDefault();
  dragDepth = 0;
  if (e.dataTransfer && e.dataTransfer.files.length) addFiles(S.route, e.dataTransfer.files);
});

// ───────── 画面の切り替え ─────────
const OLD_ROUTES = ['image', 'doc', 'media', 'text']; // 前の版の画面はドパガチャへ
function route() {
  const h = (location.hash || '#/').replace(/^#\/?/, '');
  if (OLD_ROUTES.includes(h)) { location.replace('#/gacha'); return; }
  S.route = ROUTES.includes(h) || h === 'settings' ? h : 'home';
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
window.addEventListener('online', () => { S.online = true; render(); maybeDownloadHeavy(); });
window.addEventListener('offline', () => { S.online = false; render(); });
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.installEvt = e; if (S.route === 'settings') render(); });

let lastHeavyRender = 0;
onOfflineChange(() => {
  const now = performance.now();
  if (offlineState.downloading && now - lastHeavyRender < 700) return;
  lastHeavyRender = now;
  if (!S.run && !S.modal) render();
});

async function maybeDownloadHeavy() {
  const ready = await checkHeavy();
  if (!ready && navigator.onLine) setTimeout(() => downloadHeavy(), 1500);
}

route();
registerSW().then(maybeDownloadHeavy);
