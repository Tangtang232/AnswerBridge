function createOwnWindowProtection(platform = process.platform) {
  let api;
  return win => {
    if (platform !== 'win32') return;
    if (!api) {
      const koffi = require('koffi');
      const user32 = koffi.load('user32.dll');
      api = {
        get: user32.func('int32 GetWindowDisplayAffinity(uintptr_t hwnd, _Out_ uint32* affinity)'),
        set: user32.func('int32 SetWindowDisplayAffinity(uintptr_t hwnd, uint32 affinity)')
      };
    }
    // Handles come exclusively from our BrowserWindow objects; this API also enforces same-process ownership.
    const handle = win.getNativeWindowHandle();
    const hwnd = handle.length >= 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
    const value = [0];
    if (api.get(hwnd, value) && value[0] === 17) return;
    if (!api.set(hwnd, 17)) throw Error('Windows 未能启用窗口共享保护');
    const verified = [0];
    if (win.isVisible() && (!api.get(hwnd, verified) || verified[0] !== 17)) throw Error('Windows 窗口共享保护校验失败');
  };
}

function protectWindow(win, nativeProtection = () => {}) {
  if (win.isDestroyed()) return;
  win.setContentProtection(true);
  nativeProtection(win);
  if (!win.isContentProtected()) throw Error('窗口共享保护未能启用');
}

function installWindowPrivacy(app, { onError = error => console.error(error.message), intervalMs = 2000, nativeProtection = createOwnWindowProtection() } = {}) {
  const windows = new Set();
  function enforce(win) {
    try { protectWindow(win, nativeProtection); }
    catch (error) {
      // Do not leave a window visible after a confirmed protection failure.
      if (!win.isDestroyed()) win.hide();
      onError(error);
    }
  }
  const created = (_event, win) => {
    windows.add(win);
    enforce(win); // Before loading content or showing the new window.
    for (const event of ['show', 'restore', 'focus']) win.on(event, () => enforce(win));
    win.once('closed', () => windows.delete(win));
  };
  app.on('browser-window-created', created);
  const timer = setInterval(() => { for (const win of windows) enforce(win); }, intervalMs);
  timer.unref?.();
  return () => { clearInterval(timer); app.removeListener('browser-window-created', created); };
}

function installCloseToTray(target, { canQuit, hasTray, quit }) {
  target.on('close', event => {
    if (canQuit()) return;
    event.preventDefault();
    if (hasTray()) target.hide();
    else quit(); // No invisible background instance if the system tray is unavailable.
  });
}
module.exports = { protectWindow, installWindowPrivacy, installCloseToTray, createOwnWindowProtection };
