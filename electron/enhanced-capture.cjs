const path = require('node:path');
const fs = require('node:fs');
const { fork } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { compositeBgra } = require('./capture-geometry.cjs');
const { usableFrame } = require('./screen-frame.cjs');

function createNativeClient({ worker = path.join(__dirname, 'capture-worker.cjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'), timeoutMs = 15000, journalPath, spawn = fork, executable = process.execPath } = {}) {
  let child, sequence = 0;
  const pending = new Map(), journal = new Map();
  if (journalPath && fs.existsSync(journalPath)) {
    try { for (const item of JSON.parse(fs.readFileSync(journalPath, 'utf8'))) journal.set(item.hwnd, item); } catch { throw Error('截图恢复记录损坏，请先重新打开上次处理的目标软件。'); }
  }
  function persist() {
    if (!journalPath) return;
    fs.mkdirSync(path.dirname(journalPath), { recursive: true });
    fs.writeFileSync(journalPath + '.tmp', JSON.stringify([...journal.values()]));
    fs.renameSync(journalPath + '.tmp', journalPath);
  }
  function ensureChild() {
    if (child) return child;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|TEMP|TMP|LOCALAPPDATA|APPDATA)$/i.test(key)));
    child = spawn(worker, journalPath ? [journalPath] : [], { execPath: executable, windowsHide: true, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const current = child;
    const failed = message => {
      if (child === current) child = null;
      if (journalPath && fs.existsSync(journalPath)) {
        try { for (const item of JSON.parse(fs.readFileSync(journalPath, 'utf8'))) journal.set(item.hwnd, item); } catch {}
      }
      for (const [id, request] of pending) {
        if (request.child !== current) continue;
        clearTimeout(request.timer);
        request.reject(Object.assign(Error(message), { code: journal.size ? 'CAPTURE_RECOVERY_REQUIRED' : 'CAPTURE_WORKER_EXIT' })); pending.delete(id);
      }
    };
    current.on('error', () => failed('截图采集器无法启动，请检查本地安装。'));
    current.on('exit', () => failed(journal.size ? '截图采集器异常退出，请重新打开兼容处理的目标软件后重试。' : '截图采集器异常退出，请重试。'));
    current.on('message', message => {
      if (message.event) {
        if (message.event.type === 'journal') journal.set(message.event.target.hwnd, message.event.target);
        if (message.event.type === 'restored') journal.delete(message.event.hwnd);
        return;
      }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(Object.assign(Error(message.error), { code: message.code })); else request.resolve(message.value);
    });
    return current;
  }
  function request(action, payload) {
    if (action === 'capture' && journal.size) {
      try { clearExitedTargets(); } catch (error) { return Promise.reject(error); }
    }
    return new Promise((resolve, reject) => {
      const current = ensureChild(), id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        const error = Error(journal.size ? '兼容处理超时，请重新打开目标软件。截图未发送。' : '窗口采集超时，请重试或关闭强力截图。');
        error.code = 'CAPTURE_TIMEOUT'; reject(error);
        if (child === current) child = null;
        current.kill();
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, child: current });
      current.send({ id, action, payload }, error => { if (error && pending.has(id)) { clearTimeout(timer); pending.delete(id); reject(error); } });
    });
  }
  function clearExitedTargets() {
    // A previous modification may be forgotten only after that target process has exited.
    for (const [hwnd, old] of journal) {
      let alive = true;
      try { process.kill(old.pid, 0); } catch (error) { if (error.code === 'ESRCH') alive = false; }
      if (!alive) journal.delete(hwnd);
    }
    persist();
    if (journal.size) throw Object.assign(Error('上次截图未正常恢复，请先退出并重新打开目标软件，再直接截图。'), { code: 'CAPTURE_RECOVERY_REQUIRED' });
  }
  async function close() {
    if (!child) return;
    const current = child;
    await new Promise(resolve => {
      const timer = setTimeout(() => { current.kill(); resolve(); }, 2000);
      current.once('exit', () => { clearTimeout(timer); resolve(); });
      current.disconnect();
    });
  }
  return { request, close };
}

function createEnhancedCapture({ nativeImage, client, platform = process.platform, arch = process.arch, wait = delay, fallback, getDisplays }) {
  const supported = platform === 'win32' && arch === 'x64';
  async function capture(display, rect, excludePids) {
    if (!supported) return fallback(display);
    function checkDisplay() {
      const current = getDisplays().find(d => d.id === display.id);
      if (!current) throw Error('截图屏幕已断开，请重新选择。');
      if (current.scaleFactor !== display.scaleFactor || JSON.stringify(current.bounds) !== JSON.stringify(display.bounds)) throw Error('截图屏幕的分辨率或缩放发生变化，请重试。');
    }
    for (const ms of [180, 220, 440]) {
      await wait(ms); checkDisplay();
      let packet;
      try { packet = await client.request('capture', { rect, excludePids, autoTarget: true }); }
      catch (error) {
        if (['PROTECTED_WINDOW_UNAVAILABLE', 'CAPTURE_TIMEOUT', 'CAPTURE_RECOVERY_REQUIRED', 'CAPTURE_TARGET_FAILED'].includes(error.code)) throw error;
        return fallback(display);
      }
      checkDisplay();
      const base = nativeImage.createFromBuffer(packet.png);
      const size = base.getSize();
      if (size.width !== rect.width || size.height !== rect.height) throw Error('采集器返回了错误屏幕尺寸，截图未发送。');
      const pixels = compositeBgra(base.toBitmap(), rect, packet.layers);
      const image = nativeImage.createFromBitmap(pixels, { width: rect.width, height: rect.height });
      if (usableFrame(image)) return image;
    }
    throw Error('当前屏幕返回了黑图或空画面，截图未发送。');
  }
  return { capture, close: () => client.close() };
}
module.exports = { createNativeClient, createEnhancedCapture };
