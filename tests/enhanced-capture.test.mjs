import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { intersection, visiblePieces, compositeBgra, usableRgba } from '../electron/capture-geometry.cjs';
import { createBackend } from '../electron/capture-native.cjs';
import { createEnhancedCapture, createNativeClient } from '../electron/enhanced-capture.cjs';
import { loadConfig } from '../server/config.mjs';
import { mergeSettings, viewSettings } from '../server/settings.mjs';

const rect = { x: -4, y: 0, width: 4, height: 4 };
const display = { id: 1 };
const record = { hwnd: '0x42', pid: 100, executablePath: 'C:\\fixture.exe', title: 'Fixture', affinity: 17 };
const solid = (r = 120, g = 20, b = 4, a = 255) => Buffer.from(Array.from({ length: 16 }, () => [r, g, b, a]).flat());
const black = () => solid(0, 0, 0);
function fixture({ failCapture = false, failRestore = false, recycled = false } = {}) {
  let affinityValue = 17;
  const events = [];
  const affinity = {
    listProtectedWindows: () => affinityValue ? [record] : [],
    isWindowValid: () => true,
    getWindowIdentity: () => ({ ...record, pid: recycled ? 101 : record.pid }),
    getWindowAffinity: () => affinityValue,
    async removeWindowsDetailed(ids, injection) { events.push(['remove', ids, injection]); affinityValue = 0; },
    patchAffinityDebug(pid, revert) { events.push(['unpatch', pid, revert]); },
    restoreWindowsWithValues(values) { events.push(['restore', values]); if (!failRestore) affinityValue = values[0].originalAffinity; },
    captureWindowRgba() { return { ...rect, rgba: solid() }; }
  };
  const win = { id: () => 0x42, pid: () => 100, x: () => rect.x, y: () => rect.y, width: () => 4, height: () => 4, isMinimized: () => false };
  const monitor = { x: () => rect.x, y: () => rect.y, width: () => 4, height: () => 4,
    async captureImage() { if (failCapture) throw Error('fixture capture error'); return { width: 4, height: 4, toPng: async () => Buffer.from('PNG') }; } };
  const screenshots = { Monitor: { all: () => [monitor] }, Window: { all: () => [win] } };
  const backend = createBackend({ affinity, screenshots, notify: event => events.push(event) });
  return { backend, events, affinity, screenshots, get affinityValue() { return affinityValue; } };
}

test('负坐标屏幕叠加保持 RGBA/BGRA 通道正确，并裁掉屏外像素', () => {
  const pixels = compositeBgra(black(), rect, [{ x: -5, y: 1, width: 2, height: 1, rgba: Buffer.from([250, 10, 4, 255, 240, 20, 8, 255]) }]);
  assert.deepEqual([...pixels.subarray(16, 20)], [8, 20, 240, 255]);
  assert.deepEqual([...pixels.subarray(20, 24)], [0, 0, 0, 255]);
  assert.throws(() => compositeBgra(black(), rect, [{ ...rect, rgba: Buffer.alloc(3) }]), /不完整/);
});
test('重叠窗口只补目标真正可见的部分，不覆盖上方普通窗口', () => {
  const pieces = visiblePieces(rect, rect, [{ x: -4, y: 0, width: 2, height: 4 }]);
  assert.deepEqual(pieces, [{ x: -2, y: 0, width: 2, height: 4 }]);
  assert.equal(intersection(rect, { x: 100, y: 0, width: 4, height: 4 }), null);
  assert.equal(visiblePieces(rect, rect, [rect]).length, 0);
});
test('透明帧、纯黑帧、错误大小均不可作为有效受保护窗口画面', () => {
  assert.equal(usableRgba(black(), 4, 4), false);
  assert.equal(usableRgba(solid(255, 255, 255, 0), 4, 4), false);
  assert.equal(usableRgba(Buffer.alloc(8), 4, 4), false);
  assert.equal(usableRgba(solid(), 4, 4), true);
});
test('只读采集仅补图；答桥自身 PID 被排除', async () => {
  const f = fixture();
  const packet = await f.backend.capture({ rect });
  assert.equal(packet.layers.length, 1);
  assert.equal(f.events.length, 0);
  assert.equal((await f.backend.capture({ rect, excludePids: [100] })).layers.length, 0);
  assert.deepEqual(f.backend.list([100]), []);
});
test('选错屏幕拒绝采集，不回退其他显示器', async () => {
  const f = fixture();
  await assert.rejects(f.backend.capture({ rect: { ...rect, x: 100 } }), /匹配选定屏幕/);
  assert.equal(f.events.length, 0);
});
test('显式选择目标后才允许处理；截后撤回补丁并恢复原值', async () => {
  const f = fixture();
  await f.backend.capture({ rect, target: record });
  assert.equal(f.affinityValue, 17);
  assert.equal(f.events[0].type, 'journal');
  assert.deepEqual(f.events[1], ['remove', ['0x42'], true]);
  assert.deepEqual(f.events[2], ['unpatch', 100, true]);
  assert.equal(f.events.at(-1).type, 'restored');
});
test('截图中途异常仍恢复；恢复失败不返回图片成功', async () => {
  const f = fixture({ failCapture: true });
  await assert.rejects(f.backend.capture({ rect, target: record }), /fixture capture error/);
  assert.equal(f.affinityValue, 17);
  const failed = fixture({ failRestore: true });
  await assert.rejects(failed.backend.capture({ rect, target: record }), /未能恢复/);
  assert.equal(failed.events.some(e => e.type === 'restored'), false);
});
test('句柄/PID 已变化的窗口不能被修改；不能处理答桥自身进程', async () => {
  const f = fixture({ recycled: true });
  await assert.rejects(f.backend.capture({ rect, target: record }), /变化或关闭/);
  assert.equal(f.events.length, 0);
  await assert.rejects(fixture().backend.capture({ rect, target: record, excludePids: [100] }), /自身窗口/);
});
test('补图失败不悄悄返回缺失受保护窗口的基础截图', async () => {
  const f = fixture(); f.affinity.captureWindowRgba = () => ({ ...rect, rgba: black() });
  await assert.rejects(f.backend.capture({ rect }), error => error.code === 'PROTECTED_WINDOW_UNAVAILABLE');
});

function image(buffer) {
  return { getSize: () => ({ width: 4, height: 4 }), toBitmap: () => buffer, isEmpty: () => false,
    resize: () => ({ toBitmap: () => buffer }) };
}
function engine(client) {
  let fallbacks = 0;
  const fallbackImage = image(solid());
  const capture = createEnhancedCapture({ nativeImage: { createFromBuffer: () => image(black()), createFromBitmap: pixels => image(pixels) }, client,
    platform: 'win32', arch: 'x64', getDisplays: () => [display], wait: async () => {}, fallback: async () => { fallbacks++; return fallbackImage; } });
  return { capture, fallbackImage, get fallbacks() { return fallbacks; } };
}
test('增强采集能由黑色底图加窗口补图恢复有效内容', async () => {
  const f = engine({ request: async () => ({ png: Buffer.from('png'), layers: [{ ...rect, rgba: solid() }] }) });
  const result = await f.capture.capture(display, rect, [], true);
  assert.deepEqual([...result.toBitmap().subarray(0, 4)], [4, 20, 120, 255]);
  assert.equal(f.fallbacks, 0);
});
test('扩展缺失时回退原采集；受保护窗口失败和超时不回退掩盖', async () => {
  const f = engine({ request: async () => { throw Error('missing'); } });
  assert.equal(await f.capture.capture(display, rect, [], true), f.fallbackImage);
  for (const code of ['PROTECTED_WINDOW_UNAVAILABLE', 'CAPTURE_TIMEOUT', 'CAPTURE_RECOVERY_REQUIRED']) {
    const e = engine({ request: async () => { throw Object.assign(Error(code), { code }); } });
    await assert.rejects(e.capture.capture(display, rect, [], true)); assert.equal(e.fallbacks, 0);
  }
});
test('增强采集连续黑帧最多重试三次，保持选定屏幕且不提交黑图', async () => {
  let attempts = 0;
  const f = engine({ request: async (_action, payload) => {
    assert.deepEqual(payload.rect, rect); attempts++;
    return { png: Buffer.from('png'), layers: [] };
  } });
  await assert.rejects(f.capture.capture(display, rect, [], true), /黑图/);
  assert.equal(attempts, 3); assert.equal(f.fallbacks, 0);
});
test('截图自动启用兼容处理，无需设置或选择窗口', async () => {
  let calls = 0;
  const f = engine({ request: async (action, payload) => {
    calls++; assert.equal(action, 'capture'); assert.equal(payload.autoTarget, true);
    assert.equal(Object.hasOwn(payload, 'target'), false);
    return { png: Buffer.from('png'), layers: [{ ...rect, rgba: solid() }] };
  } });
  await f.capture.capture(display, rect, []); assert.equal(calls, 1);
  assert.equal(Object.hasOwn(f.capture, 'selectTarget'), false);
});
test('强力截图设置兼容旧配置，保存时拒绝无效值', () => {
  const c = loadConfig({}); assert.equal(c.strongCapture, true);
  const draft = viewSettings(c); draft.strongCapture = false;
  assert.equal(mergeSettings(c, draft).strongCapture, true);
  delete c.strongCapture; assert.equal(viewSettings(c).strongCapture, true);
  draft.strongCapture = 'true'; assert.throws(() => mergeSettings(c, draft), /强力截图设置无效/);
});
test('采集进程超时被终止，错误返回而不挂住主进程', async () => {
  const child = new EventEmitter(); child.send = () => {}; let killed = false;
  child.kill = () => { killed = true; child.emit('exit', 1); };
  const client = createNativeClient({ spawn: (_worker, _args, opts) => { assert.equal(opts.windowsHide, true); assert.equal(opts.env.ELECTRON_RUN_AS_NODE, '1'); return child; }, timeoutMs: 10 });
  await assert.rejects(client.request('capture', {}), /超时/); assert.equal(killed, true);
});
test('未恢复记录会阻止新的进程修改，不能静默清除', async () => {
  const dir = await fs.mkdtemp(path.resolve('test-results/recovery-'));
  try {
    const journalPath = path.join(dir, 'journal.json');
    await fs.writeFile(journalPath, JSON.stringify([{ ...record, pid: process.pid, originalAffinity: 17 }]));
    const client = createNativeClient({ journalPath });
    await assert.rejects(client.request('capture', {}), /未正常恢复/);
  } finally { await fs.rm(dir, { recursive: true }); }
});
test('普通采集成功时自动模式也不修改目标；失败时才处理并恢复', async () => {
  const f = fixture();
  await f.backend.capture({ rect, autoTarget: true }); assert.equal(f.events.length, 0);
  f.affinity.captureWindowRgba = () => ({ ...rect, rgba: f.affinityValue === 17 ? black() : solid() });
  await f.backend.capture({ rect, autoTarget: true });
  assert.deepEqual(f.events.filter(e => Array.isArray(e) && e[0] === 'remove'), [['remove', ['0x42'], true]]);
  assert.equal(f.affinityValue, 17); assert.equal(f.events.at(-1).type, 'restored');
});
test('自动模式跳过自身和被完全遮住的受保护窗口', async () => {
  const f = fixture();
  f.affinity.captureWindowRgba = () => { throw Error('must not capture'); };
  await f.backend.capture({ rect, autoTarget: true, excludePids: [100] }); assert.equal(f.events.length, 0);
  const original = f.screenshots.Window.all()[0];
  f.screenshots.Window.all = () => [{ ...original, id: () => 0x99, pid: () => 999 }, original];
  await f.backend.capture({ rect, autoTarget: true }); assert.equal(f.events.length, 0);
});
