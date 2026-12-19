// 予想時間（秒）。ざっくり見積もって、変換中は実際の速さで補正する
import { isMobile } from './util.js';

const SLOW = isMobile ? 2.5 : 1;

export function estimateImage(entry, o) {
  const mp = entry.info && entry.info.width ? (entry.info.width * entry.info.height) / 1e6 : Math.max(0.3, entry.size / 350_000);
  let t = o.speed === 'quality' ? 0.4 + mp * 0.9 : 0.15 + mp * 0.06;
  if (entry.kind === 'heic') t += mp * 0.25;
  if (o.sizeMode === 'giga') t *= o.target === 'png' ? 3 : (o.speed === 'quality' ? 7 : 5);
  return t * SLOW;
}

export function estimateDoc(entry, o) {
  if (entry.kind === 'docx') {
    const pages = Math.max(1, Math.round(entry.size / 40_000));
    return (1.5 + pages * (o.speed === 'quality' ? 1.8 : 0.7)) * SLOW;
  }
  if (entry.kind === 'xlsx' || entry.kind === 'xls') {
    const n = entry.info && entry.info.selected ? entry.info.selected.size : 1;
    return (0.2 + n * 0.1 + entry.size / 1_500_000) * SLOW;
  }
  if (entry.kind === 'pdf') {
    const n = entry.info && entry.info.selected ? entry.info.selected.size : 1;
    return (0.4 + n * (o.speed === 'quality' ? 1.1 : 0.35)) * SLOW;
  }
  return 0;
}

export function estimateMedia(entry, o, ffmpegReady) {
  const p = entry.info || {};
  const dur = p.duration || entry.size / 2_000_000;
  const boot = ffmpegReady ? 0 : 4 * SLOW;
  if (o.target === 'mp3') return boot + dur / (o.speed === 'quality' ? 12 : 22) * SLOW + 0.5;
  if (o.mode === 'kigae') {
    const jsOk = p.video && p.audio ? ['mp4a', 'ac-3', 'ec-3', 'alac', 'Opus', 'fLaC'].includes(p.audio.codec) : !!p.video;
    if (entry.kind === 'mp4') return 0;
    return jsOk ? 0.5 : boot + entry.size / 60_000_000 * SLOW + 1;
  }
  // 転生
  const v = p.video || {};
  const fps = v.fps && v.fps < 240 ? v.fps : 30;
  const frames = dur * fps;
  const px = (v.width || 1920) * (v.height || 1080);
  if (o.speed === 'quality') return boot + frames / (3.5 * (2_073_600 / Math.max(px, 1)) ) * SLOW;
  const px720 = Math.min(px, 1280 * 720);
  return boot + frames / (30 * (921_600 / Math.max(px720, 1))) * SLOW;
}

export function estimateText(entry) {
  return (0.05 + entry.size / 5_000_000) * SLOW;
}
