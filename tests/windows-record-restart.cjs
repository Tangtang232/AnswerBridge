const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const archive = path.resolve(process.argv[2]);
const receipt = JSON.parse(fs.readFileSync(path.resolve(process.argv[3]), 'utf8'));
app.setPath('userData', receipt.profile + '-restart-check');
const { AnswerRecordStore, dateKey } = require(path.join(archive, 'electron/answer-record-store.cjs'));
const { AnswerHistory } = require(path.join(archive, 'electron/answer-history.cjs'));
app.whenReady().then(async () => {
  const store = new AnswerRecordStore(receipt.recordDirectory), history = new AnswerHistory(() => {});
  await history.attachStore(store);
  const entries = history.snapshot();
  assert.equal(entries.length, receipt.expectedTotal || 8);
  assert.ok(entries.some(entry => entry.question === '历史题目验收'));
  assert.ok(entries.some(entry => entry.question === '第一条文字问题'));
  assert.ok(entries.some(entry => entry.source === '实时语音' && entry.answer.includes('第三轮回答')));
  const current = await store.list({ date: receipt.currentDate, limit: 100 });
  assert.equal(current.total, 7);
  for (const entry of entries.filter(entry => entry.source === '截图')) {
    const image = await store.image({ date: dateKey(entry.createdAt), id: entry.id, index: 0 });
    assert.match(image.dataUrl, /^data:image\/jpeg;base64,/); assert.ok(image.byteLength > 100);
  }
  await store.close();
  fs.writeFileSync(path.join(path.dirname(path.resolve(process.argv[3])), 'records-restart-result.json'), JSON.stringify({passed:true,recordsRestored:entries.length,screenshotOriginalsRestored:entries.filter(entry => entry.source === '截图').length,voiceTextRestored:true},null,2));
  app.quit();
}).catch(error => { console.error(error.stack); app.exit(1); });
