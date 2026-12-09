const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.join(__dirname, '../test-results/strong-capture'));
fs.mkdirSync(root, { recursive: true });
const state = path.join(root, 'fixture-state.json'), stop = path.join(root, 'fixture-stop');
if (fs.existsSync(stop)) fs.unlinkSync(stop);
if (fs.existsSync(state)) fs.unlinkSync(state);
const fixture = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'protected-window-fixture.ps1'), '-StatePath', state, '-StopPath', stop], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
let fixtureError = '';
fixture.stderr.on('data', data => { fixtureError += data; });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  for (let i = 0; i < 200 && !fs.existsSync(state); i++) {
    if (fixture.exitCode !== null) throw Error('Fixture exited: ' + fixtureError);
    await delay(50);
  }
  assert.ok(fs.existsSync(state), 'Fixture did not start: ' + fixtureError);
  const record = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.equal(record.setSucceeded, true); assert.equal(record.affinity, 0);
  const probe = spawn(process.execPath, [path.join(__dirname, 'native-fixture-probe.cjs'), state], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  probe.stdout.on('data', data => { output += data; }); probe.stderr.on('data', data => { output += data; });
  const watchdog = setTimeout(() => probe.kill(), 20000);
  const [code] = await once(probe, 'exit'); clearTimeout(watchdog);
  fs.writeFileSync(path.join(root, 'native-result.txt'), output);
  assert.equal(code, 0, output);
  console.log(output.trim());
})().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
  fs.writeFileSync(stop, 'stop');
  if (fixture.exitCode === null) {
    const watchdog = setTimeout(() => fixture.kill(), 3000);
    await once(fixture, 'exit'); clearTimeout(watchdog);
  }
});
