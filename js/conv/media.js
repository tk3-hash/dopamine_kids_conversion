// 動画・音声：MOV → MP4（着せ替え／転生）、動画・音声 → MP3 / M4A / WAV、動画 → GIF
import { probeMovie, remuxMovToMp4, RemuxError } from './mp4remux.js';
import { getHeavyBlob } from '../offline.js';
import { Cancelled, checkCancel } from '../util.js';
import { W } from '../words.js';

const FF = new URL('../../vendor/ffmpeg/', import.meta.url).href;
export const MAX_SECONDS = 30 * 60 + 1;

let ffmpeg = null;
let loading = null;
let wasmURL = null;

export function ffmpegLoaded() { return !!ffmpeg; }

export async function getFFmpeg(onStatus) {
  if (ffmpeg) return ffmpeg;
  if (!loading) {
    loading = (async () => {
      if (!wasmURL) {
        const [a, b] = await Promise.all([
          getHeavyBlob('vendor/ffmpeg/core/ffmpeg-core.wasm.part1', p => onStatus && onStatus('download', p * 0.5)),
          getHeavyBlob('vendor/ffmpeg/core/ffmpeg-core.wasm.part2', p => onStatus && onStatus('download', 0.5 + p * 0.5)),
        ]);
        wasmURL = URL.createObjectURL(new Blob([a, b], { type: 'application/wasm' }));
      }
      onStatus && onStatus('boot', 0);
      const { FFmpeg } = await import(FF + 'index.js');
      const ff = new FFmpeg();
      await ff.load({ coreURL: FF + 'core/ffmpeg-core.js', wasmURL });
      try { await ff.createDir('/in'); } catch { /* もうある */ }
      ffmpeg = ff;
      return ff;
    })().finally(() => { loading = null; });
  }
  return loading;
}

export function killFFmpeg() {
  if (ffmpeg) {
    try { ffmpeg.terminate(); } catch { /* */ }
    ffmpeg = null;
  }
}

export const HEVC = new Set(['hvc1', 'hev1', 'dvh1', 'dvhe']);
export const GIF_MAX = 30;

// 音声ファイルは長さだけ分かればいい（ブラウザに聞く）
export function probeAudio(file) {
  return new Promise(resolve => {
    const a = document.createElement('audio');
    const url = URL.createObjectURL(file);
    let done = false;
    const finish = d => { if (done) return; done = true; URL.revokeObjectURL(url); a.removeAttribute('src'); resolve({ duration: Number.isFinite(d) ? d : 0, audio: { codec: 'audio' }, video: null }); };
    a.preload = 'metadata';
    a.onloadedmetadata = () => finish(a.duration);
    a.onerror = () => finish(0);
    setTimeout(() => finish(0), 4000);
    a.src = url;
  });
}

export async function probeMedia(file) {
  try {
    return await probeMovie(file);
  } catch (e) {
    return { error: e.message || '動画が読めんかった', duration: 0, tracks: [], video: null, audio: null };
  }
}

function parseTime(msg) {
  const m = /time=\s*(-?)(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(msg);
  if (!m || m[1]) return null;
  return Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

async function runFFmpeg(file, args, outName, mime, { duration, onProgress, signal, onStatus }) {
  const ff = await getFFmpeg(onStatus);
  checkCancel(signal);
  onStatus && onStatus('run', 0);
  const logs = [];
  const onLog = ({ message }) => {
    logs.push(message);
    if (logs.length > 60) logs.shift();
    const t = parseTime(message);
    if (t != null && duration > 0 && onProgress) onProgress(Math.min(0.99, t / duration));
  };
  const abort = () => killFFmpeg();
  ff.on('log', onLog);
  signal && signal.addEventListener('abort', abort);
  let mounted = false;
  try {
    await ff.mount('WORKERFS', { blobs: [{ name: 'input', data: file }] }, '/in');
    mounted = true;
    const ret = await ff.exec(['-hide_banner', '-nostdin', '-y', '-i', '/in/input', ...args, '/' + outName]);
    checkCancel(signal);
    if (ret !== 0) {
      const tail = logs.filter(l => /error|invalid|not supported|could not|unsupported/i.test(l)).slice(-2).join(' / ');
      const err = new Error('ffmpegが失敗した' + (tail ? `：${tail.slice(0, 160)}` : ''));
      err.ffmpegLog = logs.join('\n');
      throw err;
    }
    const data = await ff.readFile('/' + outName);
    try { await ff.deleteFile('/' + outName); } catch { /* */ }
    return new Blob([data], { type: mime });
  } catch (e) {
    if (signal && signal.aborted) throw new Cancelled();
    if (e && /terminate/i.test(e.message || '')) throw new Error('エンジンが止まった（メモリ不足かも）');
    throw e;
  } finally {
    if (ffmpeg === ff) {
      ff.off('log', onLog);
      if (mounted) { try { await ff.unmount('/in'); } catch { /* */ } }
    }
    signal && signal.removeEventListener('abort', abort);
  }
}

const AAC_LIKE = new Set(['mp4a', 'ac-3', 'ec-3', 'alac', 'Opus', 'fLaC']);

/**
 * job: { file, probe, target: 'mp4'|'mp3', mode: 'kigae'|'tensei', speed: 'fast'|'quality' }
 */
export async function convertMedia(job, { signal, onProgress, onStatus }) {
  const { file, probe, target, mode, speed } = job;
  const duration = probe && probe.duration ? probe.duration : 0;
  const notes = [];
  if (duration > MAX_SECONDS) throw new Error(W.tooLong(Math.round(duration / 60)));

  if (target === 'gif') {
    if (probe && !probe.error && !probe.video) throw new Error('映像が入ってない…');
    const fast = speed !== 'quality';
    const w = fast ? 480 : 720;
    const fps = fast ? 10 : 15;
    const cut = duration > GIF_MAX;
    const vf = `fps=${fps},scale='min(${w},iw)':-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`;
    const args = ['-map', '0:v:0', '-t', String(GIF_MAX), '-vf', vf, '-loop', '0', '-f', 'gif'];
    const blob = await runFFmpeg(file, args, 'out.gif', 'image/gif', { duration: Math.min(duration, GIF_MAX), onProgress, signal, onStatus });
    if (cut) notes.push(`最初の${GIF_MAX}秒だけGIFにしたで`);
    notes.push(`横幅最大${w}px・1秒${fps}コマにしたで`);
    return { blob, ext: 'gif', notes };
  }

  if (target === 'm4a' || target === 'wav') {
    if (probe && !probe.error && !probe.audio) throw new Error(W.noAudio);
    let args;
    if (target === 'wav') args = ['-map', '0:a:0', '-vn', '-c:a', 'pcm_s16le', '-f', 'wav'];
    else if (probe && probe.audio && probe.audio.codec === 'mp4a') args = ['-map', '0:a:0', '-vn', '-c:a', 'copy', '-f', 'mp4']; // 中身がもうAACなら取り出すだけ
    else args = ['-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', speed === 'quality' ? '256k' : '160k', '-f', 'mp4'];
    const blob = await runFFmpeg(file, args, 'out.' + target, target === 'wav' ? 'audio/wav' : 'audio/mp4', { duration, onProgress, signal, onStatus });
    return { blob, ext: target, notes };
  }

  if (target === 'mp3') {
    if (probe && !probe.error && !probe.audio) throw new Error(W.noAudio);
    const args = ['-map', '0:a:0', '-vn', '-c:a', 'libmp3lame', '-b:a', speed === 'quality' ? '256k' : '128k', '-compression_level', speed === 'quality' ? '2' : '7', '-f', 'mp3'];
    const blob = await runFFmpeg(file, args, 'out.mp3', 'audio/mpeg', { duration, onProgress, signal, onStatus });
    return { blob, ext: 'mp3', notes };
  }

  // MP4
  if (mode === 'kigae') {
    if (probe && !probe.error) {
      try {
        onProgress && onProgress(0.2);
        const blob = await remuxMovToMp4(file, probe);
        onProgress && onProgress(1);
        return { blob, ext: 'mp4', notes };
      } catch (e) {
        if (e instanceof RemuxError && e.code === 'video-codec') throw new Error(W.needTensei);
        // 音声がPCMなど → ffmpegで着せ替え（映像はそのまま、音声だけAACに）
      }
    }
    const audioCopy = probe && probe.audio && AAC_LIKE.has(probe.audio.codec);
    const args = ['-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', ...(audioCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']), '-f', 'mp4'];
    try {
      const blob = await runFFmpeg(file, args, 'out.mp4', 'video/mp4', { duration, onProgress, signal, onStatus });
      notes.push(W.kigaeFallback);
      return { blob, ext: 'mp4', notes };
    } catch (e) {
      if (e instanceof Cancelled) throw e;
      if (/not supported|codec|tag/i.test(e.message || '')) throw new Error(W.needTensei);
      throw e;
    }
  }

  // 転生：H.264 + AAC に作り直す（どこでも再生できる）
  const fast = speed !== 'quality';
  const vf = fast
    ? "scale='if(gte(iw,ih),trunc(min(1280,iw)/2)*2,-2)':'if(gte(iw,ih),-2,trunc(min(1280,ih)/2)*2)'"
    : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const args = ['-map', '0:v:0', '-map', '0:a:0?', '-vf', vf, '-c:v', 'libx264', '-preset', fast ? 'ultrafast' : 'medium', '-crf', fast ? '26' : '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', fast ? '128k' : '192k', '-f', 'mp4'];
  if (fast) notes.push('ショートスリーパーなので最大720p（長い辺1280px）にしたで');
  const blob = await runFFmpeg(file, args, 'out.mp4', 'video/mp4', { duration, onProgress, signal, onStatus });
  return { blob, ext: 'mp4', notes };
}
