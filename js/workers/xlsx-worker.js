// Excel → CSV（SheetJS）を裏で動かすWorker。
// 読み込みをWorkerに閉じ込めて、もし変なファイルでも画面側に影響が出ないようにしている。
importScripts('../../vendor/xlsx/xlsx.full.min.js');

const books = new Map();

self.onmessage = e => {
  const { id, type } = e.data;
  try {
    if (type === 'open') {
      const wb = XLSX.read(new Uint8Array(e.data.buffer), { type: 'array', cellDates: true, cellNF: true, cellText: true });
      books.set(e.data.key, wb);
      const meta = (wb.Workbook && wb.Workbook.Sheets) || [];
      const sheets = wb.SheetNames.map((name, i) => {
        const ws = wb.Sheets[name];
        let rows = 0, cols = 0;
        if (ws && ws['!ref']) {
          const r = XLSX.utils.decode_range(ws['!ref']);
          rows = r.e.r - r.s.r + 1;
          cols = r.e.c - r.s.c + 1;
        }
        return { name, rows, cols, hidden: !!(meta[i] && meta[i].Hidden) };
      });
      self.postMessage({ id, ok: true, result: { sheets } });
    } else if (type === 'csv') {
      const wb = books.get(e.data.key);
      if (!wb) throw new Error('Excelをもう一度投下してな');
      const ws = wb.Sheets[e.data.name];
      if (!ws) throw new Error('シートが見つからん');
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '', blankrows: true, dateNF: 'yyyy/mm/dd' });
      while (rows.length && rows[rows.length - 1].every(c => c === '')) rows.pop();
      const cell = v => {
        const s = v == null ? '' : String(v);
        return /[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      const csv = rows.map(r => r.map(cell).join(',')).join('\r\n') + (rows.length ? '\r\n' : '');
      self.postMessage({ id, ok: true, result: csv });
    } else if (type === 'html') {
      const wb = books.get(e.data.key);
      if (!wb) throw new Error('Excelをもう一度投下してな');
      const ws = wb.Sheets[e.data.name];
      if (!ws) throw new Error('シートが見つからん');
      const html = ws['!ref'] ? XLSX.utils.sheet_to_html(ws, { header: '', footer: '', editable: false }) : '<table></table>';
      self.postMessage({ id, ok: true, result: html });
    } else if (type === 'close') {
      books.delete(e.data.key);
      self.postMessage({ id, ok: true, result: true });
    } else {
      throw new Error('知らない命令');
    }
  } catch (err) {
    const msg = (err && err.message) || String(err);
    self.postMessage({ id, ok: false, error: /password|encrypt/i.test(msg) ? 'パスワード付きのExcelは開けん…' : msg });
  }
};
