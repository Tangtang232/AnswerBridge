import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { installWindowPrivacy, installCloseToTray } from '../electron/window-privacy.cjs';

class FakeWindow extends EventEmitter {
  protected = false; hidden = false; destroyed = false; calls = 0;
  isDestroyed() { return this.destroyed; }
  setContentProtection(value) { this.protected = value; this.calls++; }
  isContentProtected() { return this.protected; }
  hide() { this.hidden = true; }
}
test('新窗口在显示前即受保护，显示与恢复时重申保护', () => {
  const app = new EventEmitter(); const stop = installWindowPrivacy(app, { nativeProtection() {} });
  try {
    const win = new FakeWindow(); app.emit('browser-window-created', {}, win);
    assert.equal(win.protected, true); assert.equal(win.calls, 1);
    win.protected = false; win.emit('show'); assert.equal(win.protected, true);
    win.protected = false; win.emit('restore'); assert.equal(win.protected, true);
  } finally { stop(); }
});
test('定时重申保护，关闭窗口后不再访问该窗口', async () => {
  const app = new EventEmitter(); const stop = installWindowPrivacy(app, { intervalMs: 10, nativeProtection() {} });
  try {
    const win = new FakeWindow(); app.emit('browser-window-created', {}, win);
    win.protected = false;
    await new Promise(resolve => setTimeout(resolve, 35)); assert.equal(win.protected, true);
    win.emit('closed'); const calls = win.calls;
    await new Promise(resolve => setTimeout(resolve, 25)); assert.equal(win.calls, calls);
  } finally { stop(); }
});
test('确认共享保护失败时收起窗口，错误通过应用内通道反馈', () => {
  const app = new EventEmitter(); const errors = [];
  const stop = installWindowPrivacy(app, { onError: error => errors.push(error.message), nativeProtection() {} });
  try {
    const win = new FakeWindow(); win.setContentProtection = () => {};
    app.emit('browser-window-created', {}, win);
    assert.equal(win.hidden, true); assert.deepEqual(errors, ['窗口共享保护未能启用']);
  } finally { stop(); }
});
test('关闭主窗直接收回托盘，明确退出不拦截，托盘不可用时退出', () => {
  const win = new FakeWindow(); let quitting = false, tray = true, quits = 0;
  installCloseToTray(win, { canQuit: () => quitting, hasTray: () => tray, quit: () => { quits++; } });
  let prevented = false;
  win.emit('close', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(win.hidden, true); assert.equal(quits, 0);
  quitting = true; prevented = false;
  win.emit('close', { preventDefault() { prevented = true; } }); assert.equal(prevented, false);
  quitting = false; tray = false;
  win.emit('close', { preventDefault() {} }); assert.equal(quits, 1);
});
