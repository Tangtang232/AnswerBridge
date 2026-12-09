import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AnswerRecordStore, dateKey } from '../electron/answer-record-store.cjs';
import { AnswerHistory, VoiceTurns } from '../electron/answer-history.cjs';
import { createService } from '../server/app.mjs';
import { loadConfig } from '../server/config.mjs';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const first = Date.parse('2026-12-08T15:59:59Z'), second = first + 2000;
async function withStore(run) {
  const parent = path.resolve('test-results'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'records-'));
  const errors = [], store = new AnswerRecordStore(directory, { flushDelayMs: 100000, onError: error => errors.push(error.message) });
  await store.initialize();
  try { await run(store, directory, errors); }
  finally {
    clearTimeout(store.timer);
    const resolved = await fs.realpath(directory);
    assert.ok(resolved.startsWith((await fs.realpath(parent)) + path.sep));
    await fs.rm(resolved, { recursive: true, force: true });
  }
}
function record(id, createdAt = first, answer = '回答') {
  return { id, createdAt, updatedAt: createdAt, completedAt: createdAt, question: '题目 ' + id, answer, source: '文字', status: 'done' };
}

test('北京时间午夜按创建时间归档，后续更新不移动日期且精确到毫秒', async () => withStore(async (store, directory) => {
  assert.equal(dateKey(first), '2026-12-08'); assert.equal(dateKey(second), '2026-12-09');
  store.upsert(record('before')); store.upsert(record('after', second)); await store.flush();
  store.upsert({ ...record('before'), updatedAt: second, answer: '更新答案' }); await store.flush();
  assert.deepEqual((await store.listDays()).days.map(x => [x.date, x.count]), [['2026-12-09', 1], ['2026-12-08', 1]]);
  const saved = JSON.parse(await fs.readFile(path.join(directory, '2026-12-08.json'), 'utf8'));
  assert.equal(saved.timeZone, 'Asia/Shanghai'); assert.equal(saved.records[0].createdAt, first);
  assert.equal(saved.records[0].updatedAt, second); assert.equal(saved.records[0].answer, '更新答案');
}));
test('重启恢复文字、截图和语音记录，原图逐字节保存且不落盘密钥', async () => withStore(async (store, directory) => {
  let clock = first;
  const history = new AnswerHistory(() => {}, { now: () => clock }); await history.attachStore(store);
  history.addDesktop({ id: 'screen', source: 'screenshot', status: 'queued', question: '图片题', hasImage: true, imageCount: 1, createdAt: first, key: 'DO_NOT_WRITE_KEY' }, [PNG]);
  clock++; history.addDesktop({ id: 'screen', source: 'screenshot', status: 'done', question: '图片题', answer: '截图答案', imageCount: 1, createdAt: first });
  const voice = new VoiceTurns(history);
  voice.handle({ type: 'conversation.item.input_audio_transcription.completed', transcript: '语音题' });
  clock++; voice.handle({ type: 'response.output_text.delta', response_id: 'r', delta: '语音答案' });
  voice.handle({ type: 'response.done', response_id: 'r' });
  await store.flush();
  const restarted = new AnswerRecordStore(directory), restored = new AnswerHistory(() => {});
  await restored.attachStore(restarted);
  assert.equal(restored.snapshot().length, 2);
  const rows = await restarted.list({ date: '2026-12-08' });
  assert.equal(rows.total, 2); assert.ok(rows.entries.some(entry => entry.source === '实时语音' && entry.answer === '语音答案'));
  const screenshot = rows.entries.find(entry => entry.source === '截图');
  assert.equal(screenshot.images.length, 1);
  const image = await restarted.image({ date: '2026-12-08', id: screenshot.id, index: 0 }); assert.equal(image.dataUrl, PNG);
  const text = await fs.readFile(path.join(directory, '2026-12-08.json'), 'utf8');
  assert.ok(!text.includes('DO_NOT_WRITE_KEY')); assert.ok(!text.includes('base64,'));
}));
test('流式更新保持一题一条，运行中中断状态在重启后可见', async () => withStore(async (store, directory) => {
  let clock = first;
  const history = new AnswerHistory(() => {}, { now: () => clock }); await history.attachStore(store);
  for (const answer of ['', '第一段', '第一段第二段']) {
    history.addDesktop({ id: 'same', status: 'generating', question: '同一题', answer, createdAt: first }); clock++;
  }
  await store.flush();
  assert.equal((await store.list({ date: '2026-12-08' })).total, 1);
  const secondStore = new AnswerRecordStore(directory), reloaded = new AnswerHistory(() => {}, { now: () => clock });
  await reloaded.attachStore(secondStore);
  assert.equal(reloaded.snapshot()[0].status, 'interrupted'); assert.equal(reloaded.snapshot()[0].answer, '第一段第二段');
  assert.equal(reloaded.snapshot()[0].createdAt, first);
}));
test('内存只保留100条时，本地历史仍保留全部，按日期搜索与分页', async () => withStore(async store => {
  let clock = first;
  const history = new AnswerHistory(() => {}, { now: () => clock }); await history.attachStore(store);
  for (let i = 0; i < 125; i++) { history.addDesktop({ id: String(i), status: 'done', question: `编号${i}`, answer: i === 73 ? '特殊关键词' : '普通回答', createdAt: first + i }); clock++; }
  await store.flush();
  assert.equal(history.snapshot().length, 100); assert.equal((await store.list({ date: '2026-12-08' })).total, 125);
  assert.equal((await store.list({ date: '2026-12-08', offset: 100, limit: 50 })).entries.length, 25);
  assert.equal((await store.list({ date: '2026-12-08', query: '特殊关键词' })).entries[0].question, '编号73');
}));
test('主文件损坏时从有效备份恢复并另存损坏文件，不覆盖损坏证据', async () => withStore(async (store, directory) => {
  store.upsert(record('one')); await store.flush(); store.upsert(record('two')); await store.flush();
  const file = path.join(directory, '2026-12-08.json'); await fs.writeFile(file, 'BROKEN');
  const recovered = new AnswerRecordStore(directory, { flushDelayMs: 100000 });
  assert.equal((await recovered.list({ date: '2026-12-08' })).total, 1);
  recovered.upsert(record('three')); await recovered.flush();
  const corrupt = (await fs.readdir(directory)).find(name => name.includes('.corrupt-'));
  assert.equal(await fs.readFile(path.join(directory, corrupt), 'utf8'), 'BROKEN');
  assert.equal((await recovered.list({ date: '2026-12-08' })).total, 2);
}));
test('写盘失败不删除待保存记录，故障解除后可重试', async () => withStore(async (store, directory, errors) => {
  const blocker = path.join(directory, '2026-12-08.json.tmp'); await fs.mkdir(blocker);
  store.upsert(record('one')); await assert.rejects(store.flush()); assert.equal(store.pending.size, 1); assert.equal(errors.length, 1);
  assert.ok((await fs.realpath(blocker)).startsWith((await fs.realpath(directory)) + path.sep));
  await fs.rmdir(blocker); await store.flush(); assert.equal((await store.list({ date: '2026-12-08' })).total, 1);
}));
test('记录读取拒绝日期越界和伪造截图索引', async () => withStore(async store => {
  await assert.rejects(store.list({ date: '../outside' }), /日期无效/);
  await assert.rejects(store.list({ date: '2026-02-30' }), /日期无效/);
  await assert.rejects(store.image({ date: '2026-12-08', id: 'missing', index: -1 }), /参数无效/);
  await assert.rejects(store.image({ date: '2026-12-08', id: 'missing', index: 0 }), /不存在/);
}));
test('滚轮分页跨日期读取，同一毫秒与新记录插入都不会使旧记录重复或漏掉', async () => withStore(async store => {
  for (let i = 0; i < 125; i++) store.upsert(record('page-' + i, i < 60 ? first : second));
  await store.flush();
  const firstPage = await store.page({ limit: 50 }); assert.equal(firstPage.entries.length, 50); assert.equal(firstPage.total, 125);
  const seen = new Set(firstPage.entries.map(row => row.id)); let cursor = firstPage.next, more = firstPage.hasMore;
  store.upsert(record('new-after-first-page', second + 1000)); await store.flush();
  while (more) {
    const page = await store.page({ before: cursor, limit: 50 });
    for (const row of page.entries) { assert.ok(!seen.has(row.id)); seen.add(row.id); }
    cursor = page.next; more = page.hasMore;
  }
  assert.equal(seen.size, 125); assert.ok(!seen.has('new-after-first-page'));
  assert.equal((await store.page({ limit: 50 })).entries[0].id, 'new-after-first-page');
  await assert.rejects(store.page({ before: { createdAt: 0, id: 'bad' } }), /分页参数无效/);
}));
test('并发流式更新遇到写盘失败，重试不会用旧答案覆盖新答案或丢失原图', async () => withStore(async store => {
  const original = store.writeDay.bind(store);
  let entered, release;
  const writing = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let firstWrite = true;
  store.writeDay = async (...args) => {
    if (firstWrite) { firstWrite = false; entered(); await gate; throw Error('fixture transient disk error'); }
    return original(...args);
  };
  store.upsert(record('stream', first, '旧答案'), [PNG]);
  const failed = store.flush(); await writing;
  store.upsert({ ...record('stream', first, '最新完整答案'), updatedAt: first + 1000 });
  const newest = store.flush(); release();
  await assert.rejects(failed, /transient/); await newest; await store.flush();
  const saved = (await store.list({ date: '2026-12-08' })).entries[0];
  assert.equal(saved.answer, '最新完整答案'); assert.equal(saved.images.length, 1);
  assert.equal((await store.image({ date: '2026-12-08', id: 'stream', index: 0 })).dataUrl, PNG);
}));
test('没有桌面渲染器时，服务端也能完整归档答案及截图', async () => withStore(async (store, directory) => {
  const history = new AnswerHistory(() => {}); await history.attachStore(store);
  const config = loadConfig({ PORT: '0', DOUBAO_API_KEY: 'fixture-key', DOUBAO_MODEL: 'fixture-model' });
  async function* answer() { yield '第一段'; yield '第二段'; }
  const service = await createService({ config, host: '127.0.0.1', modelAnswer: answer, onTask: (task, images) => history.addDesktop(task, images) });
  const request = async (route, body) => (await fetch(service.baseUrl + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + service.desktopToken }, body: JSON.stringify(body) })).json();
  try {
    const session = await request('/api/sessions', {});
    await request(`/api/sessions/${session.sessionId}/tasks`, { question: '真实服务记录题', image: PNG });
    for (let i = 0; i < 100 && service.sessions.get(session.sessionId).tasks[0].status !== 'done'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    await store.flush();
    const current = service.sessions.get(session.sessionId).tasks[0];
    const rows = await store.list({ date: dateKey(current.createdAt) });
    assert.equal(rows.entries[0].answer, '第一段第二段'); assert.equal(rows.entries[0].images.length, 1);
    assert.equal(current.image, null);
    const restarted = new AnswerRecordStore(directory); await restarted.initialize();
    assert.equal((await restarted.recent())[0].status, 'done');
  } finally { await service.close(); await store.close(); }
}));
test('退出时归档正在回答和排队的问题，保留片段且不启动新的模型请求', async () => withStore(async store => {
  const history = new AnswerHistory(() => {}); await history.attachStore(store);
  const config = loadConfig({ PORT: '0', DOUBAO_API_KEY: 'fixture-key', DOUBAO_MODEL: 'fixture-model' });
  let calls = 0;
  async function* answer(_config, _task, _history, signal) {
    calls++; yield '退出前已生成的片段';
    await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(Object.assign(Error('aborted'), { name: 'AbortError' })), { once: true }));
  }
  const service = await createService({ config, host: '127.0.0.1', modelAnswer: answer, onTask: (task, images) => history.addDesktop(task, images) });
  const request = async (route, body) => (await fetch(service.baseUrl + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + service.desktopToken }, body: JSON.stringify(body) })).json();
  const session = await request('/api/sessions', {});
  await request(`/api/sessions/${session.sessionId}/tasks`, { question: '正在回答的题' });
  await request(`/api/sessions/${session.sessionId}/tasks`, { question: '排队的题' });
  await service.close(); await store.close();
  assert.equal(calls, 1);
  const rows = await store.list({ date: dateKey(service.sessions.get(session.sessionId).tasks[0].createdAt) });
  assert.equal(rows.total, 2); assert.ok(rows.entries.every(entry => entry.status === 'interrupted'));
  assert.equal(rows.entries.find(entry => entry.question === '正在回答的题').answer, '退出前已生成的片段');
}));
