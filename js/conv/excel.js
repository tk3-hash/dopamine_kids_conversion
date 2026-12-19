// レポドパ：Excel → CSV
import { WorkerClient } from '../util.js';

const xlsx = new WorkerClient(new URL('../workers/xlsx-worker.js', import.meta.url));
let keySeq = 0;

export async function openWorkbook(file) {
  const buffer = await file.arrayBuffer();
  const key = `wb${++keySeq}`;
  const { sheets } = await xlsx.call('open', { key, buffer }, [buffer]);
  return { key, sheets };
}

export async function sheetToCSV(key, name, bom) {
  const csv = await xlsx.call('csv', { key, name });
  return (bom ? '\uFEFF' : '') + csv;
}

export async function sheetToHTML(key, name) {
  return xlsx.call('html', { key, name });
}

export async function closeWorkbook(key) {
  try { await xlsx.call('close', { key }); } catch { /* */ }
}

export function resetExcelEngine() {
  xlsx.terminate();
}
