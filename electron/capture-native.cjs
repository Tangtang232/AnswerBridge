// Loaded only in the capture helper process. Do not load native add-ons in the Electron main process.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { validRect, intersection, visiblePieces, usableRgba } = require('./capture-geometry.cjs');
const AFFINITY_HASH = '52591ba2a3ea3a3dc31e14dd4da6030099ccd4934eb6f807373c06622272c967';
function loadAffinity() {
  const file = path.join(__dirname, 'native', 'affinity-native.win32-x64-msvc.node');
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== AFFINITY_HASH) throw Error('截图扩展校验失败，请重新安装本地更新。');
  return require(file);
}
const normalize = value => String(value).replace(/\//g, '\\').toLowerCase();
function sameIdentity(a, b) {
  return a && b && Number.isInteger(a.pid) && a.pid === b.pid && normalize(a.executablePath) === normalize(b.executablePath);
}
function createBackend({ affinity = loadAffinity(), screenshots = require('node-screenshots'), notify = () => {} } = {}) {
  const active = new Map();
  function list(excludePids = []) {
    const excluded = new Set([process.pid, ...excludePids]);
    return affinity.listProtectedWindows().filter(w => w && /^0x[0-9a-f]+$/i.test(w.hwnd) &&
      !excluded.has(w.pid) && Number.isInteger(w.pid) && typeof w.executablePath === 'string' && w.executablePath &&
      typeof w.title === 'string' && w.title.trim() && Number(w.affinity) > 0);
  }
  function identity(target) {
    if (!target || !/^0x[0-9a-f]+$/i.test(target.hwnd) || !affinity.isWindowValid(target.hwnd) ||
        !sameIdentity(affinity.getWindowIdentity(target.hwnd), target)) throw Error('选定的兼容处理窗口已变化或关闭，请重新选择。');
  }
  function restore(target) {
    identity(target);
    // Undo the in-process patch before asking the target to reapply its original affinity.
    affinity.patchAffinityDebug(target.pid, true);
    affinity.restoreWindowsWithValues([{ hwnd: target.hwnd, originalAffinity: target.originalAffinity }]);
    if (affinity.getWindowAffinity(target.hwnd) !== target.originalAffinity) throw Error('未能恢复目标窗口的防截图设置，请退出并重新打开目标软件。');
    active.delete(target.hwnd);
    notify({ type: 'restored', hwnd: target.hwnd });
  }
  async function capture({ rect, excludePids = [], target = null, autoTarget = false }) {
    if (!validRect(rect)) throw Error('截图屏幕的物理坐标无效');
    const monitor = screenshots.Monitor.all().find(m => m.x() === rect.x && m.y() === rect.y && m.width() === rect.width && m.height() === rect.height);
    if (!monitor) throw Error('原生采集器无法匹配选定屏幕，不会改用其他屏幕。');
    const windows = screenshots.Window.all().map(w => ({ hwnd: '0x' + w.id().toString(16), pid: w.pid(), x: w.x(), y: w.y(), width: w.width(), height: w.height(), minimized: w.isMinimized() }));
    let changed = null;
    try {
      if (target) {
        identity(target);
        if (excludePids.includes(target.pid) || target.pid === process.pid) throw Error('不能处理答桥自身窗口');
        const bounds = windows.find(w => normalize(w.hwnd) === normalize(target.hwnd) && w.pid === target.pid && !w.minimized);
        if (!bounds || !intersection(bounds, rect)) throw Error('兼容处理窗口不在选定屏幕上，请重新选择截图屏幕。');
        const originalAffinity = affinity.getWindowAffinity(target.hwnd);
        if (originalAffinity > 0) {
          changed = { ...target, originalAffinity };
          active.set(target.hwnd, changed);
          notify({ type: 'journal', target: changed });
          await affinity.removeWindowsDetailed([target.hwnd], true);
        }
      }
      const image = await monitor.captureImage();
      if (image.width !== rect.width || image.height !== rect.height) throw Error('截图过程中屏幕尺寸发生变化，请重试。');
      const protectedWindows = new Map(list(excludePids).map(w => [normalize(w.hwnd), w]));
      const layers = [], occluders = [];
      for (const win of windows) {
        if (win.minimized || !validRect(win) || !intersection(win, rect)) continue;
        const pieces = visiblePieces(win, rect, occluders);
        if (protectedWindows.has(normalize(win.hwnd)) && pieces.length) {
          let cap;
          try { cap = affinity.captureWindowRgba(win.hwnd); } catch { cap = null; }
          if (!cap || !validRect(cap) || !usableRgba(cap.rgba, cap.width, cap.height)) {
            if (autoTarget && !target) {
              // Only the first visible window that actually failed capture is eligible.
              // Re-enumerate and verify its identity in the next pass; never patch every window.
              return await capture({ rect, excludePids, target: protectedWindows.get(normalize(win.hwnd)), autoTarget: false });
            }
            const error = Error('当前窗口仍无法采集，截图未发送。请确认权限或退出独占全屏后重试。');
            error.code = 'PROTECTED_WINDOW_UNAVAILABLE'; throw error;
          }
          for (const piece of pieces) {
            const clipped = intersection(piece, cap);
            if (!clipped) continue;
            const rgba = Buffer.alloc(clipped.width * clipped.height * 4);
            for (let y = 0; y < clipped.height; y++) {
              const start = ((clipped.y - cap.y + y) * cap.width + clipped.x - cap.x) * 4;
              cap.rgba.copy(rgba, y * clipped.width * 4, start, start + clipped.width * 4);
            }
            layers.push({ ...clipped, rgba });
          }
        }
        occluders.push(win);
      }
      return { png: await image.toPng(), layers, engine: 'native', overlayCount: layers.length };
    } catch (error) {
      if (target && !error.code) error.code = 'CAPTURE_TARGET_FAILED';
      throw error;
    } finally {
      if (changed) {
        try { restore(changed); } catch (error) { error.code = 'CAPTURE_RECOVERY_REQUIRED'; throw error; }
      }
    }
  }
  function restoreAll() {
    for (const target of [...active.values()]) restore(target);
  }
  return { list, capture, restoreAll, restore };
}
module.exports = { createBackend, sameIdentity };
