// Verify the installed privacy policy on two isolated windows, without loading the formal app or shortcuts.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const results = path.resolve(process.argv[2]);
const archive = path.resolve(process.argv[3]);
fs.mkdirSync(results, { recursive: true });
app.setPath('userData', path.join(results, 'profile'));
const { installWindowPrivacy } = require(path.join(archive, 'electron/window-privacy.cjs'));
const native = require(path.join(archive, 'electron/native/affinity-native.win32-x64-msvc.node'));
const windows = [], errors = [], checks = [];
const hwnd = win => '0x' + win.getNativeWindowHandle().readBigUInt64LE().toString(16);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let stop;
const watchdog = setTimeout(() => { console.error('Privacy parity test timed out'); app.exit(2); }, 15000);
app.whenReady().then(async () => {
  stop = installWindowPrivacy(app, { onError: error => errors.push(error.message) });
  for (const [index, role] of ['main-window', 'answer-window'].entries()) {
    const win = new BrowserWindow({ show: false, x: -26000 + index * 500, y: -26000, width: 350, height: 250, skipTaskbar: true, focusable: false });
    windows.push(win);
    await win.loadURL('data:text/html,' + encodeURIComponent(`<title>Privacy test ${role}</title><body>test fixture only</body>`));
    win.showInactive();
    assert.equal(win.isContentProtected(), true);
    assert.equal(native.getWindowAffinity(hwnd(win)), 17);
    checks.push({ role, phase: 'shown', affinity: 17 });
    win.hide(); win.showInactive();
    assert.equal(native.getWindowAffinity(hwnd(win)), 17);
    checks.push({ role, phase: 'reshown', affinity: 17 });
  }
  const targets = windows.map((win, index) => ({ role: index === 0 ? 'main-window' : 'answer-window', hwnd: hwnd(win) }));
  const observerResults = await new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|TEMP|TMP)$/i.test(key)));
    const observer = spawn(process.execPath, [path.join(__dirname, 'window-capture-observer.cjs'), archive, JSON.stringify(targets)], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '';
    observer.stdout.on('data', data => { stdout += data; }); observer.stderr.on('data', data => { stderr += data; });
    const timer = setTimeout(() => { observer.kill(); reject(Error('External capture observer timed out')); }, 7000);
    observer.once('error', error => { clearTimeout(timer); reject(error); });
    observer.once('exit', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(Error(stderr || 'External capture observer failed'));
      try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
  assert.equal(observerResults.length, 2);
  assert.ok(observerResults.every(check => !check.returnedContent), JSON.stringify(observerResults));
  // Only clear our two test windows, never any window in the running AnswerBridge process.
  for (const win of windows) {
    await native.removeWindowsDetailed([hwnd(win)], false);
    assert.equal(native.getWindowAffinity(hwnd(win)), 0);
  }
  for (let i = 0; i < 150 && windows.some(win => native.getWindowAffinity(hwnd(win)) !== 17); i++) await delay(20);
  for (const [index, win] of windows.entries()) {
    assert.equal(native.getWindowAffinity(hwnd(win)), 17);
    checks.push({ role: index === 0 ? 'main-window' : 'answer-window', phase: 'recovered', affinity: 17 });
  }
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(results, 'result.json'), JSON.stringify({ passed: true, installedArchive: archive, formalAppLaunched: false, nativeFlagVerified: true, bothWindowsRecovered: true, externalPrintWindow: observerResults, checks }, null, 2));
  clearTimeout(watchdog); stop(); for (const win of windows) win.destroy(); app.quit();
}).catch(error => {
  fs.writeFileSync(path.join(results, 'error.txt'), error.stack || String(error));
  clearTimeout(watchdog); stop?.(); for (const win of windows) if (!win.isDestroyed()) win.destroy(); app.exit(1);
});
