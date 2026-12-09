const { app, nativeImage, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const archive = path.resolve(process.argv[2]);
const results = path.resolve(process.argv[3]);
fs.mkdirSync(results, { recursive: true });
app.setPath('userData', path.join(results, 'profile'));
if (!fs.existsSync(archive)) { console.error('Build output is incomplete.'); process.exit(1); }
const { createNativeClient, createEnhancedCapture } = require(path.join(archive, 'electron/enhanced-capture.cjs'));

let client;
const watchdog = setTimeout(() => app.exit(2), 30000);
app.whenReady().then(async () => {
  client = createNativeClient({ journalPath: path.join(results, 'recovery.json'), executable: path.join(archive, '../../AnswerBridge.exe') });
  const records = await client.request('list', { excludePids: [process.pid] });
  assert.ok(Array.isArray(records));
  const display = screen.getPrimaryDisplay();
  const rect = screen.dipToScreenRect(null, display.bounds);
  // Native screen capture is exercised, but no user desktop image is saved or submitted.
  const packet = await client.request('capture', { rect, excludePids: [process.pid, ...records.map(record => record.pid)], target: null });
  assert.equal(packet.engine, 'native');
  const size = nativeImage.createFromBuffer(packet.png).getSize();
  assert.deepEqual(size, { width: rect.width, height: rect.height });
  assert.equal(packet.layers.length, 0);
  const engine = createEnhancedCapture({ nativeImage, client, getDisplays: () => screen.getAllDisplays(), fallback: () => { throw Error('unexpected fallback'); } });
  const image = await engine.capture(display, rect, [process.pid, ...records.map(record => record.pid)], true);
  assert.deepEqual(image.getSize(), size);
  const failure = await client.request('capture', { rect: { ...rect, x: 50000 }, excludePids: [], target: null }).then(() => null, error => error.message);
  assert.match(failure, /匹配选定屏幕/);
  fs.writeFileSync(path.join(results, 'result.json'), JSON.stringify({ passed: true, packagedWorkerStarted: true, nativeCaptureSize: size, enhancedCompositionPassed: true, wrongDisplayRejected: true, desktopImagesSaved: false }, null, 2));
  await client.close(); clearTimeout(watchdog); app.quit();
}).catch(async error => {
  fs.writeFileSync(path.join(results, 'error.txt'), error.stack || String(error));
  await client?.close(); clearTimeout(watchdog); app.exit(1);
});
