const { createBackend } = require('./capture-native.cjs');
const fs = require('node:fs');
const path = require('node:path');
const journalPath = process.argv[2];
const journal = new Map();
if (journalPath && fs.existsSync(journalPath)) {
  for (const target of JSON.parse(fs.readFileSync(journalPath, 'utf8'))) journal.set(target.hwnd, target);
}
function notify(event) {
  // This helper is the only writer during capture; read again after an explicit stale-process acknowledgement.
  if (journalPath && fs.existsSync(journalPath)) {
    journal.clear();
    for (const target of JSON.parse(fs.readFileSync(journalPath, 'utf8'))) journal.set(target.hwnd, target);
  }
  if (event.type === 'journal') journal.set(event.target.hwnd, event.target);
  if (event.type === 'restored') journal.delete(event.hwnd);
  if (journalPath) {
    fs.mkdirSync(path.dirname(journalPath), { recursive: true });
    fs.writeFileSync(journalPath + '.tmp', JSON.stringify([...journal.values()]));
    fs.renameSync(journalPath + '.tmp', journalPath);
  }
  send({ event });
}
let backend, busy = false, disconnected = false;
const send = message => { if (process.connected) process.send(message); };
process.on('message', async message => {
  if (!message || !Number.isInteger(message.id)) return;
  if (busy) return send({ id: message.id, error: '截图采集器正在处理其他请求' });
  busy = true;
  try {
    backend ??= createBackend({ notify });
    let value;
    if (message.action === 'list') value = backend.list(message.payload.excludePids);
    else if (message.action === 'capture') value = await backend.capture(message.payload);
    else if (message.action === 'restore') value = backend.restore(message.payload.target);
    else throw Error('未知的截图采集操作');
    send({ id: message.id, value });
  } catch (error) {
    send({ id: message.id, error: error.message || '原生截图失败', code: error.code });
  } finally {
    busy = false;
    if (disconnected) { try { backend?.restoreAll(); } finally { process.exit(0); } }
  }
});
process.on('disconnect', () => {
  disconnected = true;
  if (busy) return;
  try { backend?.restoreAll(); } finally { process.exit(0); }
});
