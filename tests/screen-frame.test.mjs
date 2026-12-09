import test from 'node:test';
import assert from 'node:assert/strict';
import { readScreenFrame, targetDisplay } from '../electron/screen-frame.cjs';

const left = { id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1 };
const right = { id: 2, size: { width: 1600, height: 900 }, scaleFactor: 1.25 };
const both = () => [left, right];
const noWait = async () => {};
const frame = color => ({ isEmpty: () => false, resize: () => ({ toBitmap: () => Buffer.from([color, color, color, 255]) }) });

test('固定截图屏幕优先于鼠标位置，断开后提示手动重选', () => {
  assert.equal(targetDisplay(both(), right.id, () => left), right);
  assert.equal(targetDisplay(both(), null, () => left), left);
  assert.throws(() => targetDisplay([left], right.id, () => left), /已断开/);
});

test('多屏列表里只有另一屏的截图时也不退回错误屏幕', async () => {
  await assert.rejects(readScreenFrame(right, both, async () => [
    { display_id: String(left.id), thumbnail: frame(255) }
  ], noWait), /未找到选定屏幕/);
});

test('同一显示器先返回黑帧，重试后只接受该显示器的有效画面', async () => {
  const expected = frame(22);
  let attempts = 0;
  const result = await readScreenFrame(right, both, async options => {
    ++attempts;
    assert.deepEqual(options.thumbnailSize, { width: 2000, height: 1125 });
    return [{ display_id: '1', thumbnail: frame(255) }, { display_id: '2', thumbnail: attempts === 1 ? frame(0) : expected }];
  }, noWait);
  assert.equal(result, expected);
  assert.equal(attempts, 2);
});

test('黑帧始终存在时停止重试，返回可读错误', async () => {
  let attempts = 0;
  await assert.rejects(readScreenFrame(left, () => [left], async () => {
    ++attempts;
    return [{ display_id: '1', thumbnail: frame(0) }];
  }, noWait), /黑图或空画面/);
  assert.equal(attempts, 3);
});
