const fs = require('node:fs');
const { createBackend } = require('../electron/capture-native.cjs');
const native = require('../electron/native/affinity-native.win32-x64-msvc.node');
const fixture = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const assert = require('node:assert/strict');
const rect = { x: fixture.x, y: fixture.y, width: fixture.width, height: fixture.height };
const win = { id: () => parseInt(fixture.hwnd, 16), pid: () => fixture.pid, x: () => rect.x, y: () => rect.y, width: () => rect.width, height: () => rect.height, isMinimized: () => false };
const events = [];
let checkUnprotected = false, capturedWhileUnprotected = false;
const monitor = { x: () => rect.x, y: () => rect.y, width: () => rect.width, height: () => rect.height,
  captureImage: async () => {
    if (checkUnprotected && native.getWindowAffinity(fixture.hwnd) === 0) {
      const captured = native.captureWindowRgba(fixture.hwnd);
      const index = (50 * captured.width + 50) * 4;
      assert.deepEqual([...captured.rgba.subarray(index, index + 4)], [220, 40, 20, 255]);
      capturedWhileUnprotected = true;
    }
    return { width: rect.width, height: rect.height, toPng: async () => Buffer.from('fixture-base') };
  } };
const backend = createBackend({ affinity: native, screenshots: { Window: { all: () => [win] }, Monitor: { all: () => [monitor] } }, notify: event => events.push(event) });
(async () => {
  assert.equal(native.getWindowAffinity(fixture.hwnd), 0);
  const cap = native.captureWindowRgba(fixture.hwnd);
  assert.ok(cap && cap.rgba.length === cap.width * cap.height * 4);
  const pixel = (x, y) => [...cap.rgba.subarray((y * cap.width + x) * 4, (y * cap.width + x) * 4 + 4)];
  assert.deepEqual(pixel(50, 50), [220, 40, 20, 255]);
  assert.deepEqual(pixel(150, 150), [20, 180, 80, 255]);
  fs.writeFileSync(process.argv[2] + '.protect', '17');
  for (let i = 0; i < 100 && native.getWindowAffinity(fixture.hwnd) !== 17; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(native.getWindowAffinity(fixture.hwnd), 17);
  let defaultError = null, layers = 0;
  try { layers = (await backend.capture({ rect })).layers.length; } catch (error) { defaultError = { code: error.code, message: error.message }; }
  if (defaultError) assert.equal(defaultError.code, 'PROTECTED_WINDOW_UNAVAILABLE');
  const before = Date.now();
  checkUnprotected = true;
  let patchError;
  try { await backend.capture({ rect, autoTarget: true }); } catch (error) { patchError = error.message; }
  const restored = native.getWindowAffinity(fixture.hwnd) === 17;
  const targetHandlingMs = Date.now() - before;
  fs.writeFileSync(process.argv[2] + '.unprotect', '0');
  for (let i = 0; i < 100 && native.getWindowAffinity(fixture.hwnd) !== 0; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(native.getWindowAffinity(fixture.hwnd), 0);
  fs.writeFileSync(process.argv[2] + '.protect', '17');
  for (let i = 0; i < 100 && native.getWindowAffinity(fixture.hwnd) !== 17; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(native.getWindowAffinity(fixture.hwnd), 17, 'target can no longer reapply its own protection');
  console.log(JSON.stringify({ printWindowColors: true, automaticTarget: true, capturedWhileUnprotected, targetCanReapplyProtection: true, overlayLayers: layers, protectedDefaultResult: defaultError || 'captured', targetHandlingMs, patchError, restored, events: events.map(e => e.type) }));
  assert.equal(capturedWhileUnprotected, true);
  assert.equal(restored, true, 'real Windows target affinity was not restored');
  if (patchError) throw Error(patchError);
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
