import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSessionRecords, recordDate } from '../web/session-records.mjs';

const time = Date.parse('2026-12-09T13:00:00Z');
test('本次会话合并本地历史和实时问题，一题一条且保留截图引用', () => {
  const archived = [{ id: 'task:a', source: '截图', createdAt: time, status: 'generating', answer: '旧片段', images: [{ file: '2026-12-09/a.jpg' }] }];
  const live = [{ id: 'a', source: 'screenshot', createdAt: time, status: 'done', answer: '完整答案', canRetry: true }];
  const merged = mergeSessionRecords(archived, live);
  assert.equal(merged.length, 1); assert.equal(merged[0].answer, '完整答案');
  assert.equal(merged[0].recordId, 'task:a'); assert.equal(merged[0].recordDate, '2026-12-09');
  assert.equal(merged[0].imageRefs[0].file, '2026-12-09/a.jpg'); assert.equal(merged[0].source, 'screenshot');
});
test('新截图先直接显示，未等归档也能在本次会话取得图像', () => {
  const image = 'data:image/png;base64,fixture';
  const merged = mergeSessionRecords([], [{ id: 'new', createdAt: time, source: 'screenshot', hasImage: true }], { new: [image] });
  assert.deepEqual(merged[0].localImages, [image]);
});
test('语音、文字与跨日期记录按同一时间顺序合并，重连不重复', () => {
  const records = [{ id: 'voice:1', source: '实时语音', createdAt: time + 2, answer: '语音' }, { id: 'task:t', source: '文字', createdAt: time, answer: '文字' }];
  const tasks = [{ id: 't', source: 'text', createdAt: time, answer: '文字完成' }];
  const result = mergeSessionRecords(records, tasks);
  assert.equal(result.length, 2); assert.equal(result[0].id, 't'); assert.equal(result[1].source, 'voice');
  assert.equal(recordDate(Date.parse('2026-12-08T16:00:00Z')), '2026-12-09');
  assert.equal(mergeSessionRecords(records, tasks)[0].localImages, result[0].localImages);
});
