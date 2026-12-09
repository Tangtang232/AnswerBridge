const path = require('node:path');
const archive = path.resolve(process.argv[2]);
const native = require(path.join(archive.replace(/app\.asar$/, 'app.asar.unpacked'), 'electron/native/affinity-native.win32-x64-msvc.node'));
const targets = JSON.parse(process.argv[3]);
const checks = targets.map(target => {
  try {
    const cap = native.captureWindowRgba(target.hwnd);
    const hasContent = Boolean(cap?.rgba?.some((value, index) => index % 4 !== 3 && value > 7));
    cap?.rgba?.fill(0); // Do not retain or write captured pixels.
    return { role: target.role, returnedContent: hasContent };
  } catch (error) {
    return { role: target.role, returnedContent: false, error: error.message };
  }
});
process.stdout.write(JSON.stringify(checks));
